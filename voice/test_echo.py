"""Signal checks with the voice environment's actual LiveKit AEC3. No models or network."""

import unittest

import numpy as np

from echo import Canceller


class SpeakerAudio(unittest.TestCase):
    def test_capture_pause_after_the_canceller_learns_the_echo_path(self):
        rng = np.random.default_rng(11)
        playback = rng.integers(-3000, 3000, (800, 160), dtype=np.int16)
        playback[510:600] = 0  # later reply, after the original gap flag clears
        speech = rng.integers(-1900, 1900, playback.shape, dtype=np.int16)
        echo = (.35 * np.roll(playback, 12, axis=0)).astype(np.int16)
        for mixed in (False, True):
            with self.subTest(mixed=mixed):
                c = Canceller()
                mic = echo.copy()
                if mixed:
                    mic[360:490] += speech[360:490]
                mic[730:] = 0  # the return path disappears during playback
                result = []
                for i, block in enumerate(playback):
                    c.far(block.tobytes(), 16000)
                    if 200 <= i < 360:
                        continue
                    audio = c.near(mic[i].tobytes(), 16000)
                    if i >= 360:
                        result.append(np.frombuffer(audio, np.int16))
                first = np.concatenate(result[11:111]).astype(float)
                aligned = np.stack(result[11:])
                later = aligned[620-360:730-360]
                self.assertLess(np.linalg.norm(later), .05 * np.linalg.norm(echo[620:730]),
                                'playback leaked into a later turn')
                self.assertLess(np.max(np.abs(aligned[750-360:].astype(float))), 32,
                                'a cached return path injected playback into silence')
                if not mixed:
                    self.assertLess(np.linalg.norm(first), .05 * np.linalg.norm(echo[360:460]))
                    continue
                # AEC3 shifts the signal, so compare across lags, not just at zero.
                def correlation(signal):
                    ref = signal[356:464].flatten().astype(float)
                    dot = np.correlate(ref, first, 'valid')
                    power = np.r_[0, np.cumsum(ref * ref)]
                    return np.max(abs(dot) / np.sqrt((power[len(first):] - power[:-len(first)]) * (first @ first)))

                self.assertGreater(correlation(speech), .7)
                self.assertLess(correlation(echo), .2)

    def test_resumed_speech_does_not_reintroduce_playback(self):
        rng = np.random.default_rng(67)
        playback = rng.integers(-3000, 3000, (400, 160), dtype=np.int16)
        speech = rng.integers(-1900, 1900, playback.shape, dtype=np.int16)
        for gain, near in ((0, True), (.35, True), (-.35, True), (.35, False)):
            with self.subTest(gain=gain, near=near):
                c = Canceller()
                mic = (gain * np.roll(playback, 12, axis=0)).astype(np.int16)
                if near:
                    mic += speech
                result = []
                for i, frame in enumerate(playback):
                    c.far(frame.tobytes(), 16000)
                    if i < 160:
                        continue  # capture resumes after 1.6 s of playback
                    result.append(np.frombuffer(c.near(mic[i].tobytes(), 16000), np.int16))
                # Compare the actual samples reaching recognition, including
                # the onset that can be overwritten by a later restoration.
                returned = np.stack(result)[11:211]
                original = mic[160:360]
                copied = np.all(returned == original, axis=1).sum()
                if not near:
                    self.assertLess(np.linalg.norm(returned), .01 * np.linalg.norm(original),
                                    'AEC lost synchronization during the capture gap')
                elif gain:
                    self.assertEqual(copied, 0, 'raw mixture bypassed echo cancellation')
                    self.assertGreater(np.linalg.norm(returned), 0, 'do not mute the mic')
                else:
                    self.assertGreater(copied, 100, 'lost independent input after the gap')


if __name__ == '__main__':
    unittest.main()
