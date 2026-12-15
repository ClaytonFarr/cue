"""Offline call checks with Pipecat's real audio idle timer. Run in the voice environment."""

import asyncio
import math
import struct
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pipecat.audio.speech_segment_buffer import SpeechSegmentBuffer
from pipecat.audio.turn.base_turn_analyzer import BaseTurnAnalyzer, EndOfTurnState
from pipecat.clocks.system_clock import SystemClock
from pipecat.frames.frames import InputAudioRawFrame
from pipecat.processors.frame_processor import FrameProcessor, FrameProcessorSetup
from pipecat.utils.asyncio.task_manager import TaskManager

with patch.dict(sys.modules, {"stt_parakeet": Mock()}):
    import pipeline


class SpeakerStart(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.stt = Mock(preview=AsyncMock(return_value='Please move it'))
        self.start = pipeline.TalkOverWords(self.stt, min_words=3, use_interim=False)
        tasks = TaskManager(loop=asyncio.get_running_loop())
        await self.start.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=tasks, pipeline_worker=None))
        self.addAsyncCleanup(self.start.cleanup)
        self.start.report_user_turn_started = AsyncMock()
        self.feed = self.start.process_frame

    async def speech(self, samples):
        await self.feed(InputAudioRawFrame(bytes(samples * 2), 16000, 1))
        await asyncio.sleep(0)

    async def test_one_check_only_during_playback_after_enough_audio(self):
        await self.feed(pipeline.VADUserStartedSpeakingFrame())
        await self.speech(16000)
        await self.feed(pipeline.VADUserStoppedSpeakingFrame())
        await self.feed(pipeline.BotStartedSpeakingFrame())
        await self.feed(pipeline.VADUserStartedSpeakingFrame())
        await self.speech(12799)
        self.stt.preview.assert_not_awaited()
        await self.speech(1)
        await self.speech(16000)
        self.stt.preview.assert_awaited_once()
        self.start.report_user_turn_started.assert_awaited_once()

    async def test_partial_and_final_words_do_not_add_up(self):
        self.stt.preview.return_value = 'No, stop.'
        await self.feed(pipeline.BotStartedSpeakingFrame())
        await self.feed(pipeline.VADUserStartedSpeakingFrame())
        await self.speech(12800)
        await self.feed(pipeline.VADUserStoppedSpeakingFrame())
        await self.feed(pipeline.TranscriptionFrame('No, stop.', 'user', 'now'))
        self.start.report_user_turn_started.assert_not_awaited()
        await self.feed(pipeline.TranscriptionFrame('Wait.', 'user', 'now'))
        self.start.report_user_turn_started.assert_awaited_once()

    async def test_late_words_cannot_interrupt_a_new_reply(self):
        async def late():
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                return 'Please move it'

        self.stt.preview.side_effect = late
        await self.feed(pipeline.BotStartedSpeakingFrame())
        await self.feed(pipeline.VADUserStartedSpeakingFrame())
        await self.speech(12800)
        self.stt.preview.assert_awaited_once()
        await self.feed(pipeline.BotStoppedSpeakingFrame())
        await self.feed(pipeline.BotStartedSpeakingFrame())
        await asyncio.sleep(0)
        self.start.report_user_turn_started.assert_not_awaited()


class ResumedTurn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.analyzer = Mock(spec=BaseTurnAnalyzer)
        self.analyzer.analyze_end_of_turn.return_value = (EndOfTurnState.COMPLETE, None)
        self.stop = pipeline.ShortPhraseTurnStop(turn_analyzer=self.analyzer)
        tasks = TaskManager(loop=asyncio.get_running_loop())
        await self.stop.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=tasks, pipeline_worker=None))
        self.addAsyncCleanup(self.stop.cleanup)
        self.stop.report_user_turn_stopped = AsyncMock()

    async def test_words_starting_a_turn_after_a_pause_keep_the_smart_turn_decision(self):
        stop = self.stop
        self.analyzer.analyze_end_of_turn.return_value = (EndOfTurnState.INCOMPLETE, None)
        await stop.process_frame(pipeline.VADUserStartedSpeakingFrame())
        await stop.process_frame(pipeline.VADUserStoppedSpeakingFrame(timestamp=1, stop_secs=.2))
        await stop._timeout_task
        # The first final transcript supplies the three words to interrupt.
        # Pipecat starts the turn before giving that frame to the stop rule.
        await stop.handle_user_turn_started()
        await stop.process_frame(pipeline.TranscriptionFrame('Please set it for', 'user', 'now', finalized=True))
        if stop._timeout_task:
            await stop._timeout_task
        stop.report_user_turn_stopped.assert_not_awaited()
        self.analyzer.analyze_end_of_turn.return_value = (EndOfTurnState.COMPLETE, None)
        await stop.process_frame(pipeline.VADUserStartedSpeakingFrame())
        await stop.process_frame(pipeline.VADUserStoppedSpeakingFrame(stop_secs=.2))
        await stop.process_frame(pipeline.TranscriptionFrame('Friday.', 'user', 'now', finalized=True))
        stop.report_user_turn_stopped.assert_awaited_once()

    async def test_earlier_segment_cannot_finish_resumed_turn(self):
        stop = self.stop
        await stop.process_frame(pipeline.VADUserStartedSpeakingFrame())
        await stop.process_frame(pipeline.VADUserStoppedSpeakingFrame(stop_secs=.2))
        await stop.process_frame(pipeline.VADUserStartedSpeakingFrame())
        await stop.process_frame(pipeline.TranscriptionFrame('Schedule it for Friday.', 'user', 'now', finalized=False))
        await stop.process_frame(pipeline.VADUserStoppedSpeakingFrame(timestamp=1, stop_secs=.2))
        await stop._timeout_task
        stop.report_user_turn_stopped.assert_not_awaited()
        await stop.process_frame(pipeline.TranscriptionFrame('Morning.', 'user', 'now', finalized=True))
        stop.report_user_turn_stopped.assert_awaited_once()


class CallIdle(unittest.IsolatedAsyncioTestCase):
    async def test_idle_stop_requires_fresh_speech_and_preserves_its_opening(self):
        await self.check_resume('headphones')

    async def test_speaker_resume_does_not_replay_the_previous_word(self):
        await self.check_resume('speakers')

    async def test_short_playback_gap_keeps_the_word_in_the_open_segment(self):
        await self.check_resume('speakers', playback_gap=True)

    async def check_resume(self, route, playback_gap=False):
        transport = Mock(input=FrameProcessor, output=FrameProcessor)
        stt = FrameProcessor()
        buffer = stt._speech_buffer = SpeechSegmentBuffer()
        buffer.set_sample_rate(16000)
        with patch.object(pipeline, 'ParakeetMLXSTTService', return_value=stt), \
             patch.object(pipeline, 'make_tts', return_value=FrameProcessor()):
            call, user = pipeline.build(transport, pipeline.Config(route=route), FrameProcessor())
        canceller = None
        if route == 'speakers':
            near = next(p for p in call.processors if isinstance(p, pipeline.EchoCancel))
            canceller = near._c
        # Capture recognition input instead of running MLX. Keep the aggregator's
        # controller, frame boundaries, speech state machine and real idle stop.
        user.queue_frame = user.push_frame = AsyncMock()
        controller = user._vad_controller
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
            if canceller:
                audio = canceller.near(audio, 16000)
            buffer.append(audio)
            await controller.process_frame(InputAudioRawFrame(audio=audio, sample_rate=16000, num_channels=1))
            return audio

        tasks = TaskManager(loop=asyncio.get_running_loop())
        await controller.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=tasks, pipeline_worker=None))
        self.addAsyncCleanup(controller.cleanup)
        await controller.start()
        # Deterministic speech scores, with 368 voiced samples left in the
        # 512-sample analysis window when capture stops mid-word.
        voiced = struct.pack('<320h', *(int(8192 * math.sin(i * math.pi / 20)) for i in range(320)))
        with patch.object(pipeline.SileroVADAnalyzer, 'voice_confidence', lambda _, b: float(any(b))):
            await feed(voiced[:608])
            for _ in range(37):
                await feed(voiced)
            if playback_gap:
                # Playback advanced enough to save the word, but capture
                # resumes before the one-second forced stop.
                playback = struct.pack('<640h', *(int(4096 * math.sin(i * math.pi / 8)) for i in range(640)))
                for _ in range(18):
                    canceller.far(playback, 16000)
                saved = canceller._gap_tail
                self.assertTrue(any(saved))
                resumed = await feed(voiced)
                self.assertTrue(buffer._buffer.endswith(saved + resumed))
                for _ in range(36):
                    await feed(voiced)
                self.assertEqual(buffer._buffer.count(saved), 1)
                await asyncio.wait_for(stopped.wait(), timeout=2)
                self.assertEqual(len(segments), 1)
                self.assertEqual(segments[0].count(saved), 1)
                return
            await asyncio.wait_for(stopped.wait(), timeout=2)
            if canceller:
                # Retain the delayed end of the word in the original segment.
                tail = segments[0][608 + 37 * 640:]
                self.assertGreaterEqual(len(tail), 11 * 320)
                self.assertGreater(max(map(abs, memoryview(tail)[-640:].cast('h'))), 1000)
            silence = b''.join([await feed(bytes(640)) for _ in range(20)])
            # AEC3 can carry a partial 10 ms frame and a short filter tail.
            # It must not release a queued syllable into the next turn.
            self.assertLess(max(map(abs, memoryview(silence)[3200:].cast('h'))), 100)
            self.assertEqual(len(segments), 1, 'resumed silence became a second segment')

            # Stop mid-word again, this time with no silence before the new word.
            stopped.clear()
            for _ in range(25):
                await feed(voiced)
            await asyncio.wait_for(stopped.wait(), timeout=2)
            opening = voiced[::-1]
            resumed = await feed(opening)
            resumed += b''.join([await feed(voiced) for _ in range(24)])
            if not canceller:
                self.assertEqual(resumed, opening + voiced * 24)
            # The score counts even a single nonzero sample as speech. Allow
            # the filter to decay before the detector's 200 ms natural stop.
            for _ in range(40 if canceller else 20):
                await feed(bytes(640))
            self.assertEqual(len(segments), 3)
            self.assertTrue(segments[2].startswith(resumed))


if __name__ == '__main__':
    unittest.main()
