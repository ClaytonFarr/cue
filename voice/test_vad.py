"""Offline call checks with Pipecat's real audio idle timer. Run in the voice environment."""

import asyncio
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pipecat.audio.speech_segment_buffer import SpeechSegmentBuffer
from pipecat.clocks.system_clock import SystemClock
from pipecat.frames.frames import InputAudioRawFrame
from pipecat.processors.frame_processor import FrameProcessor, FrameProcessorSetup
from pipecat.utils.asyncio.task_manager import TaskManager

with patch.dict(sys.modules, {"stt_parakeet": Mock()}):
    import pipeline


class CallIdle(unittest.IsolatedAsyncioTestCase):
    async def test_idle_stop_requires_fresh_speech_and_preserves_its_opening(self):
        transport = Mock(input=FrameProcessor, output=FrameProcessor)
        with patch.object(pipeline, 'ParakeetMLXSTTService', return_value=FrameProcessor()), \
             patch.object(pipeline, 'make_tts', return_value=FrameProcessor()):
            _, user = pipeline.build(transport, pipeline.Config(route='headphones'), FrameProcessor())
        # Capture recognition input instead of running MLX. Keep the aggregator's
        # controller, frame boundaries, speech state machine and real idle stop.
        user.queue_frame = user.push_frame = AsyncMock()
        controller = user._vad_controller
        buffer = SpeechSegmentBuffer()
        buffer.set_sample_rate(16000)
        segments = []
        stopped = asyncio.Event()

        @controller.event_handler('on_speech_started')
        def start(_):
            buffer.start()

        @controller.event_handler('on_speech_stopped')
        def stop(_):
            segments.append(buffer.stop())
            stopped.set()

        async def feed(audio):
            buffer.append(audio)
            await controller.process_frame(InputAudioRawFrame(audio=audio, sample_rate=16000, num_channels=1))

        tasks = TaskManager(loop=asyncio.get_running_loop())
        await controller.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=tasks, pipeline_worker=None))
        self.addAsyncCleanup(controller.cleanup)
        await controller.start()
        # Deterministic speech scores, with 368 voiced samples left in the
        # 512-sample analysis window when capture stops mid-word.
        voiced = b'\x00\x20\x00\xe0' * 160
        with patch.object(pipeline.SileroVADAnalyzer, 'voice_confidence', lambda _, b: float(any(b))):
            await feed(voiced[:608])
            for _ in range(37):
                await feed(voiced)
            await asyncio.wait_for(stopped.wait(), timeout=2)
            for _ in range(20):
                await feed(bytes(640))
            self.assertEqual(len(segments), 1, 'resumed silence became a second segment')

            # Stop mid-word again, this time with no silence before the new word.
            stopped.clear()
            for _ in range(25):
                await feed(voiced)
            await asyncio.wait_for(stopped.wait(), timeout=2)
            opening = voiced[::-1]
            await feed(opening)
            for _ in range(24):
                await feed(voiced)
            for _ in range(20):
                await feed(bytes(640))
            self.assertEqual(len(segments), 3)
            self.assertTrue(segments[2].startswith(opening + voiced * 24))


if __name__ == '__main__':
    unittest.main()
