"""Signal checks with the voice environment's actual LiveKit AEC3. No models or network."""

import unittest

import numpy as np

from echo import Canceller


class SpeakerAudio(unittest.TestCase):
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
