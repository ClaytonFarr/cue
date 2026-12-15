"""The voice pipeline for one call (server.py builds one per connection).

transport in -> Parakeet (local STT) -> user turn aggregator (Silero VAD + Smart Turn v3.2)
  -> FrontBrain (same-chat speech adapter, puck.py) -> Kokoro (local voice) -> transport out
Turn detection follows the voice spike; routing follows docs/voice-input-design.md.
"""

import asyncio
import re
from dataclasses import dataclass

from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState
from pipecat.pipeline.pipeline import Pipeline
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.turns.user_start import MinWordsUserTurnStartStrategy, VADUserTurnStartStrategy
from pipecat.turns.user_stop import TurnAnalyzerUserTurnStopStrategy
from pipecat.utils.text.word_count import count_spoken_words
from pipecat.turns.user_turn_strategies import UserTurnStrategies

import time

import numpy as np
from loguru import logger
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    InputAudioRawFrame,
    InterruptionFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSStartedFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from stt_parakeet import ParakeetMLXSTTService

KOKORO_VOICE = "af_heart"
LOW_GATE = 0.4  # VAD loudness gate with headphones (Round 3: 0.6 hears him 1-3 s late)
# On speakers the mic stays shut this long after Puck's voice stops: its last words still play and echo then. The
# output reports a stop 0.35 s after its last audio (Pipecat's BOT_VAD_STOP_SECS), so this adds to that.
ECHO_TAIL_SECS = 0.4
TALK_OVER_GAP_SECS = 2.0  # words further apart than this start a new count
TALK_OVER_WORDS = 3  # words that stop Puck on speakers; fewer lets a stray echo or a cough cut him off
# Silence before each of Puck's lines: the first syllables of a line were cut off on Clayton's Mac (O, 2026-12-09),
# as the page's audio output wakes from silence.
LEAD_IN_SECS = 0.3


@dataclass
class Config:
    smart_stop_secs: float = 3.0  # Smart Turn fallback: when it says "not done", end the turn after this much silence
    smart_threshold: float = 0.8  # Smart Turn: probability of "done" needed to end the turn (Pipecat: 0.5; round 2)
    vad_stop_secs: float = 0.2  # silence before Smart Turn judges the turn: the shortest "beat" it waits
    stt_pre_speech_secs: float = 1.0  # audio Parakeet keeps from before the VAD reports speech (Pipecat: 1.0)
    # Audio route. "headphones": no echo, so the low loudness gate (LOW_GATE) hears him at once.
    # "speakers": gate vad_min_volume, and echo.py cancels the bot's echo (EchoGate shuts the mic if it cannot load).
    route: str = "speakers"
    vad_min_volume: float = 0.6  # Silero VAD loudness gate, 0-1 over -110..-10 LUFS (Pipecat: 0.6, about -50 LUFS)
    first_clause: bool = True  # Kokoro: speak a reply's first clause without waiting for the full sentence (round 5)


def make_tts(cfg: Config):
    from tts_kokoro_mlx import KokoroMLXTTSService

    return KokoroMLXTTSService(voice=KOKORO_VOICE, first_clause=cfg.first_clause)


class SmartTurn(LocalSmartTurnAnalyzerV3):
    """Smart Turn v3.2 with its done/not-done threshold exposed (Pipecat fixes it at 0.5)."""

    def __init__(self, threshold: float = 0.5, **kwargs):
        super().__init__(**kwargs)
        self._threshold = threshold

    def _predict_endpoint(self, audio_array):
        r = super()._predict_endpoint(audio_array)
        r["prediction"] = 1 if r["probability"] > self._threshold else 0
        return r


class Tap(FrameProcessor):
    """Passes every frame on. Logs what the turn logic saw (voice start and stop, each transcript,
    interruptions, bot speech), or records one side of the session audio."""

    LOGGED = {VADUserStartedSpeakingFrame: "vad_started", VADUserStoppedSpeakingFrame: "vad_stopped",
              InterruptionFrame: "interruption", BotStartedSpeakingFrame: "bot_started",
              BotStoppedSpeakingFrame: "bot_stopped", TranscriptionFrame: "transcript"}

    def __init__(self, on_event=None, log=(), record=None, **kwargs):
        super().__init__(**kwargs)
        self._on_event = on_event
        self._log = set(log)
        self._record = record  # a Recorder method: Recorder.mic or Recorder.bot

    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if self._record and isinstance(frame, (InputAudioRawFrame, TTSAudioRawFrame, InterruptionFrame)):
            self._record(frame)
        name = next((n for t, n in self.LOGGED.items() if isinstance(frame, t)), None)
        if name in self._log and self._on_event:
            self._on_event(name, {"text": frame.text} if name == "transcript" else {})
        await self.push_frame(frame, direction)


class LeadIn(FrameProcessor):
    """Puts LEAD_IN_SECS of silence before the first audio of each spoken line, at that audio's own rate."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._pending = False

    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TTSStartedFrame):
            self._pending = True
        elif isinstance(frame, InterruptionFrame):
            self._pending = False
        elif isinstance(frame, TTSAudioRawFrame) and self._pending:
            self._pending = False
            silence = bytes(int(frame.sample_rate * LEAD_IN_SECS) * 2 * frame.num_channels)
            await self.push_frame(TTSAudioRawFrame(silence, frame.sample_rate, frame.num_channels, context_id=frame.context_id), direction)
        await self.push_frame(frame, direction)


class EchoGate(FrameProcessor):
    """On speakers, Puck never hears himself: while his voice plays, and ECHO_TAIL_SECS after, the mic's audio is
    replaced with silence. The browser's echo cancellation missed it on Clayton's Mac Studio (external mic and
    speakers, 2026-12-09): Puck heard "One moment." and answered his own voice. Silence, not dropped frames, keeps
    the audio's timing for the VAD and Parakeet. Now only the fallback when echo.py cannot load (echo_processors)."""

    def __init__(self, on_event=None, **kwargs):
        super().__init__(**kwargs)
        self._on_event = on_event or (lambda name, data: None)
        self._speaking = False
        self._until = 0.0
        self._held = False

    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, BotStartedSpeakingFrame):
            self._speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._speaking = False
            self._until = time.monotonic() + ECHO_TAIL_SECS
        elif isinstance(frame, InputAudioRawFrame):
            held = self._speaking or time.monotonic() < self._until
            if held != self._held:
                self._held = held
                self._on_event("mic_held" if held else "mic_open", {})
            if held:
                frame.audio = bytes(len(frame.audio))
        await self.push_frame(frame, direction)


class EchoCancel(FrameProcessor):
    """On speakers: removes Puck's echo from the mic (echo.py, WebRTC's AEC3), so he can be talked over. The same
    processor sits after the output, where it takes Puck's audio as it is sent, and before Parakeet, where it cleans
    the mic."""

    def __init__(self, canceller, side: str, on_event=None, **kwargs):
        super().__init__(**kwargs)
        self._c, self._side = canceller, side
        self.talk = canceller.talk
        self._on_event = on_event

    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if self._side == "far" and isinstance(frame, TTSAudioRawFrame):
            self._c.far(frame.audio, frame.sample_rate)
        elif self._side == "near" and isinstance(frame, InputAudioRawFrame):
            frame.audio = self._c.near(frame.audio, frame.sample_rate)
        elif self._side == "near" and self._on_event and isinstance(frame, (VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            self._on_event("echo_path", {"independent": self.talk.independent, "matched": self.talk.echo,
                                         "capture_gap": self.talk.gap,
                                         "quiet_ms": self.talk.quiet * 10, "restored_ms": self.talk.restored * 10})
        await self.push_frame(frame, direction)


def echo_processors(on_event=None):
    """The canceller's two sides, or EchoGate alone when the AEC binding cannot load (the mic shuts while he talks)."""
    try:
        from echo import Canceller
        c = Canceller()
        (on_event or (lambda n, d: None))("echo", {"mode": "aec3"})
        return EchoCancel(c, "near", on_event), EchoCancel(c, "far")
    except Exception as e:
        logger.warning(f"echo cancellation unavailable, shutting the mic while Puck talks: {e}")
        (on_event or (lambda n, d: None))("echo", {"mode": "gate", "error": str(e)})
        return EchoGate(on_event), None


class Recorder:
    """A session recording: left = mic audio as the pipeline received it (after the browser's echo
    cancellation), right = bot audio when it was sent to the browser. 16 kHz stereo WAV."""

    SR = 16000

    def __init__(self):
        self.t0 = None
        self._mic: list[np.ndarray] = []
        self._bot: list[tuple[int, np.ndarray]] = []  # (start sample, audio)
        self._end = 0  # sample where the queued bot audio ends

    def mic(self, f):
        if not isinstance(f, InputAudioRawFrame):
            return
        if self.t0 is None:
            self.t0 = time.monotonic()
        a = np.frombuffer(f.audio, dtype=np.int16)
        if f.sample_rate != self.SR:
            a = np.interp(np.arange(0, len(a), f.sample_rate / self.SR), np.arange(len(a)), a).astype(np.int16)
        self._mic.append(a)

    def bot(self, f):
        if self.t0 is None:
            return
        now = int((time.monotonic() - self.t0) * self.SR)
        if isinstance(f, InterruptionFrame):
            # The transport drops audio it has not played yet; drop it here too.
            self._bot = [(i, a[: max(0, now - i)]) for i, a in self._bot if i < now]
            self._end = min(self._end, now)
            return
        if not isinstance(f, TTSAudioRawFrame):
            return
        a = np.frombuffer(f.audio, dtype=np.int16)
        a = np.interp(np.arange(0, len(a), f.sample_rate / self.SR), np.arange(len(a)), a).astype(np.int16)
        i = max(now, self._end)  # bot audio plays back to back: from arrival, or when the last frame ends
        self._bot.append((i, a))
        self._end = i + len(a)

    def write(self, path):
        import soundfile as sf

        mic = np.concatenate(self._mic) if self._mic else np.zeros(0, dtype=np.int16)
        bot = np.zeros(len(mic) + self.SR * 30, dtype=np.int16)
        for i, a in self._bot:
            bot[i : i + len(a)] = a[: max(0, len(bot) - i)]
        n = max(len(mic), min(self._end, len(bot)))
        out = np.zeros((n, 2), dtype=np.int16)
        out[: len(mic), 0] = mic
        out[:, 1] = bot[:n]
        sf.write(str(path), out, self.SR)


# A short utterance that is complete by its words, whatever its sound: greetings, acknowledgements,
# answers, "never mind", and short punctuated sentences and questions. Checked on the whole turn's transcript.
SHORT_COMPLETE = re.compile(
    r"^(?:(?:uh|um|oh|ah|hey|so|okay|ok|well|yeah)[,.!]?\s+)?"
    r"(?:hi|hello|hey there|yes|yeah|yep|no|nope|okay|ok|okay okay|sure|right|got it|cool|great|perfect"
    r"|thanks|thank you|thanks a lot|that makes sense|makes sense|sounds good|good|fine|never ?mind|forget it"
    r"|cancel that|stop|go ahead|go on|bye|goodbye|good morning|good night|mm-?hm|uh-huh"
    r"|are you there|are you still there|can you hear me|you there|still there)[.!?]*$",
    re.I,
)
# Words a sentence does not end on: a short question ending on one of these is not complete.
CONTINUES = set("the a an to and or but so of for with in on at by from about if whether that than my your our "
                "their his her its this these those is are was were be been can could would should will i we you "
                "they he she um uh like then because what which who how when where".split())

# Last words of a pause in the middle of a thought.
HOLDS = set("think thinking see wait on wondering hmm".split())


def short_complete(text: str, max_words: int = 6) -> bool:
    t = " ".join(text.split()).strip()
    words = re.sub(r"[^a-z' ]+", " ", t.lower()).split()
    if not words or len(words) > max_words:
        return False
    if SHORT_COMPLETE.match(t):
        return True
    # A short sentence or question that does not end on a joining word ("Okay, go ahead and send it.");
    # statements too since 2026-12-09: they waited the 3 s fallback whenever Smart Turn was unsure.
    if t.endswith("...") or t.endswith("…") or (not t.endswith("?") and words[-1] in HOLDS):
        return False  # "Let me think." or "Hold on.": he is still going
    return t[-1:] in "?.!" and words[-1] not in CONTINUES and len(words) >= 2


class ShortPhraseTurnStop(TurnAnalyzerUserTurnStopStrategy):
    """Smart Turn, plus one rule: when Smart Turn says "not done" but the turn's transcript is a short
    complete phrase (short_complete), end the turn after `short_secs` of silence instead of the
    `stop_secs` fallback. Any new speech cancels it, as with the fallback."""

    def __init__(self, *, short_secs: float = 0.8, **kwargs):
        super().__init__(**kwargs)
        self._short_secs = short_secs
        self._turn_text: list[str] = []
        self._short_task = None
        self._silent_since = None

    async def _reset(self):
        self._turn_text = []
        await self._cancel_short()
        await super()._reset()

    async def handle_user_turn_started(self):
        # On speakers the final transcript can supply the three words
        # after VAD stopped. Keep Smart Turn's verdict for that pause or
        # Pipecat treats it as a transcript without any audio and ends it.
        stopped, complete = self._vad_stopped, self._turn_complete
        await super().handle_user_turn_started()
        if stopped:
            self._vad_stopped = True
            self._turn_complete = complete

    async def _cancel_short(self):
        if self._short_task:
            await self.task_manager.cancel_task(self._short_task)
            self._short_task = None

    async def cleanup(self):
        await self._cancel_short()
        await super().cleanup()

    async def _handle_vad_user_started_speaking(self, frame):
        self._text = ""  # Pipecat's timeout must wait for this segment, too.
        await self._cancel_short()
        await super()._handle_vad_user_started_speaking(frame)

    async def _handle_vad_user_stopped_speaking(self, frame):
        self._silent_since = frame.timestamp - frame.stop_secs
        await super()._handle_vad_user_stopped_speaking(frame)
        await self._maybe_short()

    async def _handle_transcription(self, frame):
        self._turn_text.append(frame.text)
        # SegmentedSTT marks an earlier segment nonfinal if speech resumed
        # during recognition. Keep its words, but don't end on that segment.
        if not frame.finalized:
            return
        await super()._handle_transcription(frame)
        await self._maybe_short()

    async def _maybe_short(self):
        if (self._turn_complete or self._vad_user_speaking or not self._vad_stopped or self._short_task
                or not self._text):
            return
        if not short_complete(" ".join(self._turn_text)):
            return
        wait = max(0.0, self._silent_since + self._short_secs - time.time())
        self._short_task = self.task_manager.create_task(self._short_end(wait), f"{self}::_short_end")

    async def _short_end(self, wait: float):
        try:
            await asyncio.sleep(wait)
        except asyncio.CancelledError:
            return
        self._short_task = None
        if self._vad_user_speaking or self._turn_complete or not self._text:
            return
        if not short_complete(" ".join(self._turn_text)):
            return
        logger.debug(f"short complete phrase: {' '.join(self._turn_text)!r}")
        self._turn_complete = True
        self._transcript_finalized = True  # its transcript is in hand
        await self._maybe_report_user_turn_stopped()


class QuietVADStart(VADUserTurnStartStrategy):
    """During playback even an apparently independent sound needs words."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._bot_speaking = False

    async def process_frame(self, frame):
        if isinstance(frame, BotStartedSpeakingFrame):
            self._bot_speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._bot_speaking = False
        elif not self._bot_speaking:
            await super().process_frame(frame)


class TalkOverWords(MinWordsUserTurnStartStrategy):
    """While Puck speaks, his words count across Parakeet's segments: "No, stop." then "Wait." is three words, and
    the words stay in the turn. If Puck finishes first, the few words heard are dropped (they may be echo)."""

    def __init__(self, stt, **kwargs):
        super().__init__(**kwargs)
        self._stt = stt
        self._remaining = 0
        self._check = None
        self._words = 0
        self._last = 0.0

    def _cancel_check(self):
        self._remaining = 0
        if self._check:
            self._check.cancel()
            self._check = None

    async def cleanup(self):
        self._cancel_check()
        await super().cleanup()

    async def process_frame(self, frame):
        if isinstance(frame, (BotStoppedSpeakingFrame, VADUserStoppedSpeakingFrame, InterruptionFrame)):
            self._cancel_check()
        elif isinstance(frame, VADUserStartedSpeakingFrame) and self._bot_speaking:
            # Count captured audio, not wall time: a capture gap is not speech.
            self._remaining = 12800  # 800 ms at the call's 16 kHz input rate
        elif self._remaining and isinstance(frame, InputAudioRawFrame):
            self._remaining = max(0, self._remaining - frame.num_frames)
            if not self._remaining:
                self._check = self.task_manager.create_task(self._check_words(), f"{self}::check_words")
        await super().process_frame(frame)

    async def _check_words(self):
        # Only the final transcript enters the chat or the cross-segment count.
        # Never add a partial transcript to its own final words.
        try:
            text = await self._stt.preview()
        except Exception as error:
            logger.warning(f"Speaker preview failed, waiting for the final transcript: {error}")
            return
        if self._check is asyncio.current_task() and count_spoken_words(text) >= self._min_words:
            self._check = None
            await self.report_user_turn_started()

    async def handle_user_turn_started(self):
        self._cancel_check()
        self._words = 0
        await super().handle_user_turn_started()

    async def _handle_bot_stopped_speaking(self, frame):
        if self._words:
            self._words = 0
            await self.trigger_reset_aggregation()
        await super()._handle_bot_stopped_speaking(frame)

    async def _handle_transcription(self, frame):
        if not self._bot_speaking:
            return await super()._handle_transcription(frame)
        # Only words close together count: stray echo words seconds apart in a long answer never add up.
        now = time.monotonic()
        if self._words and now - self._last > TALK_OVER_GAP_SECS:
            self._words = 0
            await self.trigger_reset_aggregation()
        self._last = now
        self._words += count_spoken_words(frame.text)
        if self._words >= self._min_words:
            self._words = 0
            await self.report_user_turn_started()


def make_turn_strategies(cfg: Config, speaker_stt=None) -> UserTurnStrategies:
    # Smart Turn plus the short-phrase rule (round 7, "smart-short").
    stop = ShortPhraseTurnStop(
        turn_analyzer=SmartTurn(threshold=cfg.smart_threshold, params=SmartTurnParams(stop_secs=cfg.smart_stop_secs))
    )
    if speaker_stt is None:
        return UserTurnStrategies(stop=[stop])
    start = [QuietVADStart(), TalkOverWords(speaker_stt, min_words=TALK_OVER_WORDS, use_interim=False)]
    return UserTurnStrategies(start=start, stop=[stop])


def build(transport, cfg: Config, brain, on_event=None, recorder=None):
    """The pipeline for one call. `brain` is a FrontBrain (front.py)."""
    # Parakeet returns each segment's final text about 0.1 s after the speech ends; Pipecat would
    # otherwise assume 1 s as its worst case when it waits for a transcript.
    stt = ParakeetMLXSTTService(ttfs_p99_latency=0.3, pre_speech_secs=cfg.stt_pre_speech_secs)
    tts = make_tts(cfg)
    context = LLMContext()
    gate = LOW_GATE if cfg.route == "headphones" else cfg.vad_min_volume
    # The recording keeps the echo (mic is before the canceller), so a call's log still shows what the mic heard.
    near, far = echo_processors(on_event) if cfg.route == "speakers" else (None, None)
    vad = SileroVADAnalyzer(params=VADParams(stop_secs=cfg.vad_stop_secs, min_volume=gate))
    user_agg, assistant_agg = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            vad_analyzer=vad,
            user_turn_strategies=make_turn_strategies(cfg, stt if far is not None else None),
        ),
    )

    @user_agg._vad_controller.event_handler("on_speech_started")
    def start_capture(_):
        if far is not None:
            near._c.append_speech = stt._speech_buffer.append

    @user_agg._vad_controller.event_handler("on_speech_stopped")
    def reset_after_idle(_):
        if far is not None:
            near._c.append_speech = None
        # Pipecat 1.17 forces a stop after a second without audio but leaves
        # Silero mid-word. Reset its counters, partial window and recurrent
        # context together. Parakeet keeps its own pre-roll untouched.
        if vad._vad_state != VADState.QUIET:
            if far is not None:
                # The aggregator queued the upstream stop. Finish the old
                # segment synchronously, before STT consumes that frame.
                stt._speech_buffer.append(near._c.finish_capture())
            vad.set_params(vad.params)
            vad._vad_buffer = b""
            vad._model.reset_states()

    mic = Tap(record=recorder.mic if recorder else None)
    heard = Tap(on_event, log={"transcript"})  # each Parakeet segment, before the turn logic joins them
    turn = Tap(on_event, log={"vad_started", "vad_stopped", "interruption", "bot_started", "bot_stopped"})
    out = Tap(record=recorder.bot if recorder else None)
    pipeline = Pipeline([p for p in [
        transport.input(), mic, near, stt, heard, user_agg, turn, brain, tts, LeadIn(), out, transport.output(), far, assistant_agg,
    ] if p is not None])
    return pipeline, user_agg
