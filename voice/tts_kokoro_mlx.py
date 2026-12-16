"""Local text-to-speech: Kokoro-82M on the Apple GPU through mlx-audio.

Pipecat ships Kokoro through kokoro-onnx on the CPU (about 0.3x real time on an M1 Max);
MLX runs at about 0.06x, so the first audio of a sentence arrives about 4x sooner.
"""

import asyncio
from collections.abc import AsyncGenerator
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from mlx_audio.tts.utils import load_model

from pipecat.frames.frames import ErrorFrame, Frame, TTSAudioRawFrame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService
from pipecat.transcriptions.language import Language
from pipecat.utils.text.base_text_aggregator import Aggregation, TextType
from pipecat.utils.text.simple_text_aggregator import SimpleTextAggregator

MODEL = "mlx-community/Kokoro-82M-bf16"
SAMPLE_RATE = 24000


class FirstClauseAggregator(SimpleTextAggregator):
    """Sentences, except that a reply's first clause goes to the voice as soon as it is complete.
    The voice then starts while the brain is still writing the rest of the first sentence."""

    CLAUSE_END = ",;:"
    MIN_WORDS = 4  # shorter openings ("Yes, ...") wait for the sentence, so speech does not sound choppy

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._first = True

    async def aggregate(self, text):
        for ch in text:
            async for a in super().aggregate(ch):
                self._first = False
                yield a
            if (self._first and ch in self.CLAUSE_END and len(self._text.split()) >= self.MIN_WORDS
                    and not self._text[-2:-1].isdigit()):  # "$12,500" or "3:30" is not a clause end
                clause = self._text.strip(" ")
                self._first = False
                await super().reset()
                yield Aggregation(text=clause, type=TextType.SENTENCE)

    async def flush(self):
        self._first = True
        return await super().flush()

    async def handle_interruption(self):
        self._first = True
        await super().handle_interruption()

    async def reset(self):
        self._first = True
        await super().reset()


# MLX streams are per thread, so the model loads and runs on one thread. Loaded once per process and
# shared by every call, so a new call does not wait for the load (preload() runs at start).
_EXECUTOR = ThreadPoolExecutor(max_workers=1)
_MODEL = None


def shared():
    global _MODEL
    if _MODEL is None:
        def load():
            # Misaki tries to install its phonemizer if the spaCy package is missing.
            # It must come from the lockfile, not a subprocess during a call.
            import spacy.util
            if not spacy.util.is_package("en_core_web_sm"):
                raise RuntimeError("Missing English phonemizer. Repair voice in Settings.")
            model = load_model(MODEL)
            chunks = list(model.generate("Ready.", voice="af_heart", speed=1.0, lang_code="a"))
            if not any(np.asarray(chunk.audio).size for chunk in chunks):
                raise RuntimeError("Kokoro produced no audio. Repair voice in Settings.")
            return model

        _MODEL = _EXECUTOR.submit(load).result()
    return _EXECUTOR, _MODEL


class KokoroMLXTTSService(TTSService):
    def __init__(self, voice: str = "af_heart", first_clause: bool = True, **kwargs):
        super().__init__(
            push_start_frame=True,
            push_stop_frames=True,
            sample_rate=SAMPLE_RATE,
            settings=TTSSettings(model=MODEL, voice=voice, language=Language.EN),
            **kwargs,
        )
        self._voice = voice
        if first_clause:
            self._text_aggregator = FirstClauseAggregator(language=self._text_aggregator.language)
        self._executor, self._model = shared()

    def can_generate_metrics(self) -> bool:
        return True

    def _synth(self, text: str) -> list[np.ndarray]:
        chunks = [np.array(r.audio) for r in self._model.generate(text, voice=self._voice, speed=1.0, lang_code="a")]
        # Kokoro starts each utterance with about 0.25 s of silence; keep 30 ms of it.
        if chunks:
            loud = np.nonzero(np.abs(chunks[0]) > 0.01)[0]
            if len(loud):
                chunks[0] = chunks[0][max(0, loud[0] - int(0.03 * SAMPLE_RATE)) :]
        return chunks

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        try:
            await self.start_tts_usage_metrics(text)
            chunks = await asyncio.get_running_loop().run_in_executor(self._executor, self._synth, text)
            await self.stop_ttfb_metrics()
            for samples in chunks:
                yield TTSAudioRawFrame(
                    audio=(samples.clip(-1, 1) * 32767).astype(np.int16).tobytes(),
                    sample_rate=SAMPLE_RATE,
                    num_channels=1,
                    context_id=context_id,
                )
        except Exception as e:
            yield ErrorFrame(error=f"Kokoro MLX error: {e}")
