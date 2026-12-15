"""Local speech-to-text: NVIDIA Parakeet TDT 0.6B v3 on Apple Silicon through parakeet-mlx.

Pipecat's SegmentedSTTService does the segmenting (one segment per VAD speech
segment); this class only turns a 16 kHz PCM segment into text.
"""

import asyncio
import struct
import threading
from concurrent.futures import ThreadPoolExecutor
from collections.abc import AsyncGenerator

import mlx.core as mx
import numpy as np
from loguru import logger
from parakeet_mlx import from_pretrained
from parakeet_mlx.audio import get_logmel
from parakeet_mlx.alignment import merge_longest_contiguous, merge_longest_common_subsequence

from pipecat.frames.frames import ErrorFrame, Frame, TranscriptionFrame
from pipecat.services.settings import STTSettings
from pipecat.services.stt_service import SegmentedSTTService
from pipecat.audio.speech_segment_buffer import SpeechSegmentBuffer
from pipecat.transcriptions.language import Language
from pipecat.utils.time import time_now_iso8601

MODEL = "mlx-community/parakeet-tdt-0.6b-v3"
MAX_PCM_BYTES = 16000 * 2 * 600
MAX_WAV_BYTES = MAX_PCM_BYTES + 65536
CHUNK_BYTES = 20 * 16000 * 2
OVERLAP_BYTES = 2 * 16000 * 2


def validate_wav(data: bytes) -> bytes:
    """Return PCM from a complete little-endian, 16-bit mono 16 kHz RIFF WAV.

    Bound both the body and samples; reject truncated/ambiguous chunks rather than
    trusting a declared duration or letting a decoder allocate from hostile sizes.
    """
    if len(data) > MAX_WAV_BYTES:
        raise ValueError("WAV exceeds the 10-minute upload limit")
    if (len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE"
            or struct.unpack_from("<I", data, 4)[0] != len(data) - 8):
        raise ValueError("Invalid or truncated RIFF WAV")
    pos, fmt, pcm = 12, None, None
    while pos < len(data):
        if pos + 8 > len(data):
            raise ValueError("Truncated WAV chunk")
        kind, size = struct.unpack_from("<4sI", data, pos)
        pos += 8
        end = pos + size
        if end + (size & 1) > len(data):
            raise ValueError("Truncated WAV chunk")
        if kind == b"fmt ":
            if fmt is not None or size < 16:
                raise ValueError("Invalid WAV format chunk")
            fmt = struct.unpack_from("<HHIIHH", data, pos)
            if fmt != (1, 1, 16000, 32000, 2, 16):
                raise ValueError("Expected 16 kHz mono 16-bit PCM WAV")
        elif kind == b"data":
            if pcm is not None or fmt is None or not size or size % 2:
                raise ValueError("Invalid WAV audio chunk")
            if size > MAX_PCM_BYTES:
                raise ValueError("Audio exceeds 10 minutes")
            pcm = data[pos:end]
        pos = end + (size & 1)
    if fmt is None or pcm is None:
        raise ValueError("WAV must contain format and audio chunks")
    return pcm


# MLX streams are per thread, so the model loads and runs on one thread. Loaded once per process and
# shared by every call (preload() runs at start).
_EXECUTOR = ThreadPoolExecutor(max_workers=1)
_MODELS: dict = {}
_MODEL_LOCK = threading.Lock()


def shared(model: str = MODEL):
    with _MODEL_LOCK:
        if model not in _MODELS:
            def load():
                mx.set_cache_limit(0)
                m = from_pretrained(model)
                m.generate(get_logmel(mx.zeros(16000), m.preprocessor_config))
                return m

            _MODELS[model] = _EXECUTOR.submit(load).result()
    return _EXECUTOR, _MODELS[model]


def generate_pcm(pcm: bytes, model):
    """One bounded inference; tensors go out of scope before the next window."""
    audio = mx.array(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0)
    mel = get_logmel(audio, model.preprocessor_config)
    return model.generate(mel)[0]


def transcribe_pcm(pcm: bytes, model) -> str:
    """Shared executor only. At most 20 s per inference, with 2 s overlap.

    Mirrors parakeet-mlx 0.8.0 BaseParakeet.transcribe's timestamp-aware
    contiguous/LCS token merging, without its ffmpeg file decoding. Keep short
    input behavior exactly; retain only aligned tokens between long windows.
    """
    if len(pcm) <= CHUNK_BYTES:
        return generate_pcm(pcm, model).text.strip()
    tokens = []
    for start in range(0, len(pcm), CHUNK_BYTES - OVERLAP_BYTES):
        end = min(start + CHUNK_BYTES, len(pcm))
        result = generate_pcm(pcm[start:end], model)
        current = result.tokens
        for token in current:
            token.start += start / 32000
            token.end = token.start + token.duration
        if tokens:
            try:
                tokens = merge_longest_contiguous(tokens, current, overlap_duration=2.0)
            except RuntimeError:
                tokens = merge_longest_common_subsequence(tokens, current, overlap_duration=2.0)
        else:
            tokens = current
        if end == len(pcm):
            break  # no redundant tail-only inference (and no sub-hop tail)
    return "".join(token.text for token in tokens).strip()


async def transcribe(pcm: bytes) -> str:
    executor, model = shared()
    return await asyncio.get_running_loop().run_in_executor(executor, transcribe_pcm, pcm, model)


class ParakeetMLXSTTService(SegmentedSTTService):
    def __init__(self, model: str = MODEL, pre_speech_secs: float = 1.0, **kwargs):
        super().__init__(settings=STTSettings(model=model, language=Language.EN), **kwargs)
        # Audio kept from before the VAD reports speech (Pipecat: 1.0 s). Round 3 tried 3 s to keep the
        # first words of a late-detected barge-in; on speakers it also took in bot echo and was worse.
        self._speech_buffer = SpeechSegmentBuffer(pre_speech_secs=pre_speech_secs)
        self._executor, self._model = shared(model)

    @property
    def wants_wav_segments(self) -> bool:
        return False

    @property
    def segment_sample_rate(self) -> int:
        return 16000

    def can_generate_metrics(self) -> bool:
        return True

    def _transcribe(self, pcm: bytes) -> str:
        return transcribe_pcm(pcm, self._model)

    async def preview(self) -> str:
        """Read a snapshot without consuming any of the final segment."""
        pcm = bytes(self._speech_buffer._buffer)
        return await asyncio.get_running_loop().run_in_executor(self._executor, self._transcribe, pcm)

    async def run_stt(self, audio: bytes) -> AsyncGenerator[Frame, None]:
        try:
            await self.start_processing_metrics()
            text = await asyncio.get_running_loop().run_in_executor(self._executor, self._transcribe, audio)
            await self.stop_processing_metrics()
            if text:
                logger.debug(f"Transcription: [{text}]")
                yield TranscriptionFrame(text, self._user_id, time_now_iso8601(), Language.EN)
        except Exception as e:
            yield ErrorFrame(error=f"Parakeet error: {e}")
