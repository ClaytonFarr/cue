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

# A turn the agent has not started answering this long after it was sent gets a short spoken acknowledgement, so the
# call never sits silent while Amp's agent thinks (2026-12-09: Clayton found Talk slow; the agent's wait is most of it).
ACK_SECS = 0.8
# A remark or a go-ahead ("Yeah, let's look at that.") waits longer: a quick answer needs no "Okay." before it, but
# 25 s of silence made Clayton ask "Are you still there?" (O, his call of 2026-12-09).
ACK_LATE_SECS = 4.0
ACK_GAP_SECS = 8.0  # at most one acknowledgement in this long, so steering a working agent does not chatter
ACK_LINES = ("One moment.", "Okay.", "Sure, one sec.")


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
        self._acks = 0
        self._acked_at = -ACK_GAP_SECS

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
            if re.fullmatch(r"\s*(stop|cancel|cancel that|stop working)[.!?]?\s*", text, re.I):
                await self.puck.cancel()
            answered = self._answered  # before submit: its first-turn connect can take a moment
            await self.puck.submit(text)
            self._on_event("puck_sent", {"text": text})
            if not self._closed:
                question = text.rstrip().endswith("?")
                self.create_task(self._ack(answered, ACK_SECS if question else ACK_LATE_SECS))
        except Exception as error:
            self._closed = True
            self._on_event("puck_error", {"error": str(error)})

    async def _ack(self, answered, wait):
        """Says a short line when no answer has begun `wait` seconds after the turn was sent. It is local speech only:
        the chat never sees it, and an answer that arrives meanwhile is spoken after it."""
        await asyncio.sleep(wait)
        now = asyncio.get_running_loop().time()
        if (self._closed or self._answered != answered or not self._quiet.is_set()
                or now - self._acked_at < ACK_GAP_SECS):
            return
        self._acked_at = now
        line = ACK_LINES[self._acks % len(ACK_LINES)]
        self._acks += 1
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

    async def stop_speaking(self):
        """The Stop button: Puck stops talking and drops the rest of this answer; the agent's work goes on."""
        self._generation += 1
        await self.broadcast_interruption()

    async def close(self):
        self._closed = True
        # Finish delivering accepted transcripts before closing the bridge.
        await asyncio.gather(*self._submissions, return_exceptions=True)
        if self._reader:
            self._reader.cancel()
            await asyncio.gather(self._reader, return_exceptions=True)
        await self.puck.close()
