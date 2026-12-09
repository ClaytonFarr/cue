"""A speech adapter, not a front agent. Every complete user turn reaches the chat."""
import asyncio
import re

from pipecat.frames.frames import (
    Frame, InterruptionFrame, LLMContextFrame, LLMFullResponseStartFrame,
    LLMFullResponseEndFrame, LLMTextFrame,
    VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from brain import _text

# Every turn he finishes gets a short spoken acknowledgement before the agent thinks, unless an answer has already
# begun or he is talking again (Clayton, 2026-12-09: "always", not only after a question; never while he talks).
# 25 s of silence after a remark made him ask "Are you still there?" (O, his call of 2026-12-09).
# The line fits the turn (Clayton, 2026-12-09: "Got it" answered a question wrongly, and one line every time grows stale):
# a question gets a line that says he will look; anything else, that he is on it. Each kind takes its lines in turn, so
# the same words never come twice running. If the answer is still not under way STILL_SECS later, one more short line
# says he is still on it, for the newest turn only.
ACK_SECS = 0.3
STILL_SECS = 15.0
ACK_QUESTION = ("Let me check.", "Let me look.", "Good question, one moment.", "Let me see.")
ACK_OTHER = ("On it.", "Okay, one moment.", "Sure.", "Okay, on it.")
ACK_STILL = ("Still on it.", "Still working on that.", "Almost there.")
# "Do the export again." is an instruction: a helper verb counts only before a subject.
QUESTION = re.compile(r"^\s*((what|what's|how|why|when|where|who|which)\b|(is|are|can|could|would|do|does|did|should|will|have|has)\s+(you|we|i|it|they|this|that|he|she|there)\b)", re.I)


def ack_kind(text):
    """Returns question when the turn asks something; other for a remark, a go-ahead or an instruction."""
    return "question" if text.rstrip().endswith("?") or QUESTION.match(text) else "other"


class FrontBrain(FrameProcessor):
    def __init__(self, puck, *, on_event=None, **kwargs):
        super().__init__(**kwargs)
        self.puck = puck
        self._on_event = on_event or (lambda name, data: None)
        self._upto = -1
        self._reader = None
        self._submissions = set()
        self._quiet = asyncio.Event()
        self._quiet.set()
        self._generation = 0
        self._closed = False
        self._answered = 0  # answers that began speaking
        self._acks = {"question": 0, "other": 0, "still": 0}
        self._turns = 0  # turns sent, so only the newest turn's wait says "still on it"

    def warm(self):
        if self._reader is None:
            self._reader = self.create_task(self._listen())

    def greeted(self, line):
        pass

    async def _listen(self):
        try:
            async for text in self.puck.responses():
                if text is None:
                    self._on_event("puck_done", {})
                    continue
                generation = self._generation
                if isinstance(text, str):
                    await self._quiet.wait()
                    if generation != self._generation:
                        continue
                    self._answered += 1
                    await self.push_frame(LLMFullResponseStartFrame())
                    await self.push_frame(LLMTextFrame(text))
                    await self.push_frame(LLMFullResponseEndFrame())
                    self._on_event("brain_done", {"text": text})
                    continue
                # A condensed answer arrives in pieces: each goes to the voice as it comes, so speech starts with
                # the first clause. Speech from him drops the rest of it.
                spoken = []
                try:
                    async for piece in text:
                        if not spoken:
                            # Speech while the summary was being written must not drop it: only speech from here on.
                            generation = self._generation
                            await self._quiet.wait()
                        if generation != self._generation:
                            break
                        if not spoken:
                            self._answered += 1
                            await self.push_frame(LLMFullResponseStartFrame())
                            # Talk mode shows this first clause now, not an older line, until the whole answer is in.
                            self._on_event("brain_start", {"text": piece.strip()})
                        spoken.append(piece)
                        await self.push_frame(LLMTextFrame(piece))
                finally:
                    await text.aclose()
                if spoken:
                    await self.push_frame(LLMFullResponseEndFrame())
                    self._on_event("brain_done", {"text": "".join(spoken).strip()})
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self._closed = True
            self._on_event("puck_error", {"error": str(error)})

    async def _submit(self, text):
        try:
            # Even an explicit stop is recorded as the user's normal chat turn.
            stop = re.fullmatch(r"\s*(stop|cancel|cancel that|stop working)[.!?]?\s*", text, re.I)
            if stop:
                await self.puck.cancel()
            answered = self._answered  # before submit: its first-turn connect can take a moment
            await self.puck.submit(text)
            self._on_event("puck_sent", {"text": text})
            if not self._closed:
                self._turns += 1
                if not stop:  # a stop needs no "let me look"
                    self.create_task(self._ack(answered, ack_kind(text), self._turns))
        except Exception as error:
            self._closed = True
            self._on_event("puck_error", {"error": str(error)})

    async def _ack(self, answered, kind, turn):
        """Says a short line when no answer has begun ACK_SECS after the turn was sent, and one more STILL_SECS later.
        It is local speech only: the chat never sees it, and an answer that arrives meanwhile is spoken after it."""
        await asyncio.sleep(ACK_SECS)
        if not self._waiting(answered, turn, newest=False):
            return
        await self._say(ACK_QUESTION if kind == "question" else ACK_OTHER, kind)
        await asyncio.sleep(STILL_SECS)
        if self._waiting(answered, turn, newest=True):
            await self._say(ACK_STILL, "still")

    def _waiting(self, answered, turn, newest):
        return (not self._closed and self._answered == answered and self._quiet.is_set()
                and (not newest or turn == self._turns))

    async def _say(self, lines, kind):
        line = lines[self._acks[kind] % len(lines)]
        self._acks[kind] += 1
        await self.push_frame(LLMFullResponseStartFrame())
        await self.push_frame(LLMTextFrame(line))
        await self.push_frame(LLMFullResponseEndFrame())
        self._on_event("ack_spoken", {"line": line})

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame):
            self.warm()
            messages = frame.context.get_messages()
            for i, message in enumerate(messages):
                if i > self._upto and message.get("role") == "user":
                    text = _text(message.get("content", "")).strip()
                    if text and not self._closed:
                        task = self.create_task(self._submit(text))
                        self._submissions.add(task)
                        task.add_done_callback(self._submissions.discard)
            self._upto = len(messages) - 1
            return
        if isinstance(frame, InterruptionFrame):
            self._generation += 1  # downstream flushes audio, never cancel ordinary work
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            self._quiet.clear()
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._quiet.set()
        await self.push_frame(frame, direction)

    async def close(self):
        self._closed = True
        # Finish delivering accepted transcripts before closing the bridge.
        await asyncio.gather(*self._submissions, return_exceptions=True)
        if self._reader:
            self._reader.cancel()
            await asyncio.gather(self._reader, return_exceptions=True)
        await self.puck.close()
