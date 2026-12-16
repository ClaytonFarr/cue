"""Signal checks with the voice environment's actual LiveKit AEC3. No models or network."""

import unittest
from unittest.mock import Mock

import numpy as np

from echo import Canceller, RoomReturn


class SpeakerAudio(unittest.TestCase):
    def test_quiet_speech_after_a_gap_and_a_moved_return(self):
        rng = np.random.default_rng(107)
        ref = rng.integers(-4000, 4000, 400 * 160, dtype=np.int16)
        onset = 280 * 160
        old = np.roll(ref, 1920) * .5
        old[:1920] = 0
        moved = np.roll(ref, 3109) * .45 - np.roll(ref, 3711) * .22
        voice = rng.normal(0, moved.std() * 10 ** (-10 / 20), len(ref) - onset)
        for speaking, late in ((False, False), (True, False), (False, True), (True, True)):
            with self.subTest(speaking=speaking, late=late):
                mic = old.copy()
                mic[onset:] = moved[onset:]
                if speaking:
                    mic[onset:] += voice
                c = Canceller()
                out = []
                for i in range(0, len(ref), 160):
                    # One playback callback follows the mic instead of preceding it.
                    swapped = late and i == onset + 16 * 160
                    if not swapped:
                        c.far(ref[i:i + 160].tobytes(), 16000)
                    if 200 * 160 <= i < onset:
                        continue
                    audio = c.near(mic[i:i + 160].astype(np.int16).tobytes(), 16000)
                    if swapped:
                        c.far(ref[i:i + 160].tobytes(), 16000)
                    if i >= onset:
                        out.append(audio)
                recovered = np.frombuffer(b''.join(out[11:]), np.int16)
                if speaking:
                    for part in (slice(0, 3200), slice(3200, len(recovered))):
                        self.assertLess((recovered[part] - voice[part]).std(), .25 * voice.std())
                else:
                    self.assertLess(recovered.std(), .05 * moved.std())

    def test_short_playback_pauses_keep_the_room_timing(self):
        rng = np.random.default_rng(82)
        source = rng.integers(-4000, 4000, (360, 160), dtype=np.int16)
        response = np.zeros(2400)
        response[[1920, 2010, 2130, 2300]] = [.35, .175, -.12, .09]
        response = np.convolve(response, np.ones(4) / 4)
        for pause in range(1, 5):
            playback = source.copy()
            resume = 280 + pause
            playback[280:resume] = 0
            echo = np.convolve(playback.ravel(), response)[:playback.size].reshape(playback.shape)
            for speaking, burst in ((False, False), (True, False), (False, True), (True, True)):
                with self.subTest(pause=pause, speaking=speaking, burst=burst):
                    mic = echo.copy()
                    if speaking:
                        mic[resume:] += rng.normal(0, .3 * echo.std(), mic[resume:].shape)
                    c = Canceller()
                    out = []
                    for i, ref in enumerate(playback):
                        if burst and i == resume:
                            c.far(playback[i:i + pause].tobytes(), 16000)
                            c.far(playback[i + pause:i + 2 * pause].tobytes(), 16000)
                        elif not 280 <= i < resume + (2 * pause if burst else 0):
                            c.far(ref.tobytes(), 16000)
                        out.append(c.near(mic[i].astype(np.int16).tobytes(), 16000))
                    heard = np.frombuffer(b''.join(out[resume + 11:resume + 41]), np.int16)
                    expected = (mic - echo)[resume:resume + 30].ravel()
                    self.assertLess(np.linalg.norm(heard - expected),
                                    .1 * np.linalg.norm(echo[resume:resume + 30]))

    def test_playback_batches_cross_partial_mic_packets(self):
        rng = np.random.default_rng(61)
        playback = rng.integers(-3000, 3000, 640 * 120, dtype=np.int16)
        mic = np.r_[np.zeros(16000 + 1920), playback * .5].astype(np.int16)
        for packet in (304, 320):
            with self.subTest(packet=packet):
                c = Canceller()
                c._apm = Mock(wraps=c._apm)
                out = []
                sent = 0
                for i in range(0, len(mic) - packet + 1, packet):
                    if 16000 + sent <= i and sent < len(playback):
                        c.far(playback[sent:sent + 640].tobytes(), 16000)
                        sent += 640
                    out.append(c.near(mic[i:i + packet].tobytes(), 16000))
                    balance = c._apm.process_reverse_stream.call_count - c._apm.process_stream.call_count
                    self.assertLessEqual(abs(balance), 4)
                heard = np.frombuffer(b''.join(out), np.int16)[32000:80000]
                self.assertLess(heard.std(), .05 * mic[32000:80000].std())

    def test_partial_packet_pause_or_late_notification(self):
        rng = np.random.default_rng(42)
        source = rng.integers(-4000, 4000, 80000, dtype=np.int16)
        response = np.zeros(2400)
        response[[1920, 2010, 2130, 2300]] = [.35, .175, -.12, .09]
        for packet in (304, 320):
            start = -(-16000 // packet) * packet
            pause = 39680 // packet * packet
            for silent in (True, False):
                play = source.copy()
                play[:start] = 0
                if silent:
                    play[pause:pause + packet] = 0
                echo = np.convolve(play, response)[:len(play)]
                for speaking in (False, True):
                    with self.subTest(packet=packet, silent=silent, speaking=speaking):
                        voice = np.zeros(len(play))
                        if speaking:
                            voice[40000:] = rng.normal(0, .316 * echo.std(), len(play) - 40000)
                        mic = (echo + voice).astype(np.int16)
                        c = Canceller()
                        output = []
                        for i in range(0, len(play) - packet + 1, packet):
                            if i == pause + packet:
                                j = pause + packet if silent else pause
                                for k in (j, j + packet):
                                    c.far(play[k:k + packet].tobytes(), 16000)
                            elif i >= start and not pause <= i < pause + (3 if silent else 2) * packet:
                                c.far(play[i:i + packet].tobytes(), 16000)
                            output.append(c.near(mic[i:i + packet].tobytes(), 16000))
                        # The first partial block pads the output before the 110 ms buffer.
                        delay = 1760 + packet % 160
                        heard = np.frombuffer(b''.join(output), np.int16)[delay:]
                        for window in (slice(40000, 44800), slice(44800, 72000)):
                            self.assertLess((heard[window] - voice[window]).std(), .1 * echo[window].std())

    def test_continuous_move_keeps_quiet_opening_under_louder_playback(self):
        rng = np.random.default_rng(19)
        playback = rng.integers(-4000, 4000, 320 * 160, dtype=np.int16)
        first = np.r_[np.zeros(1920), playback] * .5
        moved = np.r_[np.zeros(3237), playback] * .5
        moved[:len(playback)] += np.r_[np.zeros(2597), playback][:len(playback)] * .25
        onset = 280 * 160
        mic = first[:len(playback)].copy()
        mic[onset:] = moved[onset:len(playback)]
        t = np.arange(len(mic) - onset) / 16000
        speech = 500 * np.sin(2 * np.pi * (160 * t + 75 * t ** 2))
        mic[onset:] += speech
        c = Canceller()
        out = []
        for ref, audio in zip(playback.reshape(-1, 160), mic.astype(np.int16).reshape(-1, 160)):
            c.far(ref.tobytes(), 16000)
            out.append(c.near(audio.tobytes(), 16000))
        # Allow for the additional time shift inside AEC3.
        opening = np.frombuffer(b''.join(out[293:309]), np.int16).astype(float)
        self.assertGreater(opening.std(), .25 * speech.std())
        match = np.correlate(speech[:3200], opening, 'valid')
        self.assertGreater(match.max(), .4 * len(opening) * opening.std() * speech.std())

    def test_stale_room_estimate_cannot_pass_a_new_playback_copy(self):
        rng = np.random.default_rng(97)
        playback = rng.integers(-4000, 4000, (295, 160), dtype=np.int16)
        echo = playback[260:275] // 2 + playback[256:271] // 4
        c = Canceller()
        resumed = []
        for i, ref in enumerate(playback):
            c.far(ref.tobytes(), 16000)
            if i < 120:
                c.near((playback[i - 12] // 2).tobytes() if i >= 12 else bytes(320), 16000)
            elif i >= 280:
                # Playback returns at a different delay after missing capture.
                resumed.append(c.near(echo[i - 280].tobytes(), 16000))
        first = np.frombuffer(b''.join(resumed[11:]), np.int16)
        self.assertLess(first.std(), .1 * echo[:4].std())

    def test_fractional_delay_does_not_validate_a_noisy_playback_copy(self):
        rng = np.random.default_rng(58)
        source = np.convolve(rng.normal(0, 1000, 16000), np.ones(8), mode='same')
        room = RoomReturn(160)
        # One copy halfway between samples, with a smaller reflected copy.
        room.response[1920:1922] = .25
        room.response[2200:2202] = .10
        echo = np.convolve(source, room.response[:2202])[:len(source)]
        mic = echo + rng.normal(0, .10 * echo.std(), len(source))
        for end in range(9600, 12800, 640):
            block = mic[end - 1920:end]
            self.assertGreater(np.corrcoef(block, source[end - 3840:end - 1920])[0, 1], .75)
            self.assertIsNone(room.separate(source[end - 9600:end], block, direct=None, dominant=True))

    def test_noisy_reflections_survive_a_strong_waveform_match(self):
        rng = np.random.default_rng(84)
        source = np.convolve(rng.normal(0, 1000, 16000), np.ones(8), mode='same')
        room = RoomReturn(160)
        room.response[1920:1924] = .125
        reflected = np.convolve(source, room.response[:1924])[:len(source)]
        mic = reflected + rng.normal(0, .10 * reflected.std(), len(source))
        for end in range(9600, 12800, 640):
            block = mic[end - 1920:end]
            self.assertGreater(np.corrcoef(block, source[end - 3840:end - 1920])[0, 1], .75)
            room.separate(source[end - 9600:end], block, direct=None, dominant=True)
        speech = rng.normal(0, 2000, 1920)
        clean = room.separate(source[-9600:], mic[-1920:] + speech, direct=None, dominant=False)
        self.assertIsNotNone(clean)
        self.assertLess(np.std(clean - speech), .15 * np.std(speech))

    def test_reflection_fit_preserves_speech_on_the_next_window(self):
        rng = np.random.default_rng(248)
        room = RoomReturn(160)
        # A band-limited voice resembles its moving average. A strong
        # match at one delay need not mean a single-tap return.
        room.response[1920:1924] = .125
        source = np.convolve(rng.normal(0, 1000, 11520), np.ones(8), mode='same')
        echo = np.convolve(source, room.response[:1924])[:len(source)]
        echo += rng.normal(0, 20, len(echo))
        first = echo[7680:9600]
        self.assertGreater(np.corrcoef(first, source[5760:7680])[0, 1], .75)
        room.separate(source[:9600], first, direct=None, dominant=True)
        speech = rng.normal(0, 2300, 1920)
        clean = room.separate(source[1920:], echo[9600:] + speech, direct=None, dominant=False)
        self.assertIsNotNone(clean)
        self.assertLess(np.std(clean - speech), .05 * np.std(speech))

    def test_brief_echo_fit_before_volume_step_and_quiet_speech(self):
        rng = np.random.default_rng(31)
        playback = rng.integers(-3000, 3000, (600, 160), dtype=np.int16)
        echo = .35 * np.roll(playback, 12, axis=0)
        mic = echo + rng.normal(0, echo.std() * .02, echo.shape)
        speech = rng.normal(0, echo.std() * .3, (100, 160))
        mic[380:480] += speech
        mic[110:210] *= 2
        mic[110:210] += rng.normal(0, echo.std() * .1, (100, 160))
        c = Canceller()
        out = []
        for ref, block in zip(playback, mic):
            c.far(ref.tobytes(), 16000)
            out.append(np.frombuffer(c.near(block.astype(np.int16).tobytes(), 16000), np.int16))
        aligned = np.stack(out[11:])
        self.assertLess(aligned[125:195].std(), .1 * echo.std())
        recovered = aligned[380:480]
        self.assertAlmostEqual(recovered.std() / speech.std(), 1, delta=.2)
        self.assertGreater(np.corrcoef(recovered.ravel(), speech.ravel())[0, 1], .7)

    def test_early_playback_does_not_displace_unconsumed_reference(self):
        rng = np.random.default_rng(4)
        playback = rng.integers(-2000, 2000, 640 * 45, dtype=np.int16)
        mic = (.4 * np.roll(playback, 1920)).astype(np.int16)

        def replay(early):
            c = Canceller()
            c.near(bytes(2 * 144), 16000)
            output = []
            for i in range(0, len(mic), 320):
                if i % 640 == 0 and not (early and i == 16000):
                    c.far(playback[i:i + 640].tobytes(), 16000)
                if early and i == 15680:
                    c.far(playback[16000:16640].tobytes(), 16000)
                output.append(c.near(mic[i:i + 320].tobytes(), 16000))
            return b''.join(output)

        np.testing.assert_array_equal(np.frombuffer(replay(True), np.int16),
                                      np.frombuffer(replay(False), np.int16))

    def test_quiet_capture_gap_does_not_drain_an_utterance(self):
        c = Canceller()
        samples = np.arange(640, dtype=np.int16)
        for _ in range(20):
            c.far(samples.tobytes(), 16000)
            c.near(samples.tobytes(), 16000)
        c.near(samples[:144].tobytes(), 16000)
        for _ in range(25):
            c.far(samples.tobytes(), 16000)
        self.assertEqual(c.talk.unpaired, 100)
        np.testing.assert_array_equal(c._near_rest, samples[:144])

    def test_playback_jitter_keeps_the_partial_mic_block(self):
        c = Canceller()
        c.append_speech = self.fail
        samples = np.arange(640, dtype=np.int16)
        c.far(samples.tobytes(), 16000)
        c.near(samples[:464].tobytes(), 16000)  # two blocks plus 144 samples
        c.far(samples.tobytes(), 16000)
        c.near(samples[464:].tobytes(), 16000)
        np.testing.assert_array_equal(np.concatenate(c._mic), samples)

    def test_playback_during_idle_keeps_the_last_mic_samples(self):
        rng = np.random.default_rng(45)
        for extra in (0, 112):
            with self.subTest(extra=extra):
                c = Canceller()
                c.append_speech = self.fail
                mic = np.zeros(16000 + extra, np.int16)
                mic[-128:] = rng.integers(-8000, 8000, 128)
                c.near(mic.tobytes(), 16000)
                for _ in range(20):
                    c.far(rng.integers(-1500, 1500, 640, dtype=np.int16).tobytes(), 16000)
                tail = np.frombuffer(c.finish_capture(), np.int16)
                self.assertGreater(np.max(np.abs(np.correlate(tail.astype(float), mic[-128:]))) /
                                   np.linalg.norm(mic[-128:]) ** 2, .7)
                resumed = c.near(bytes(16000), 16000)
                self.assertLess(np.max(np.abs(np.frombuffer(resumed, np.int16))), 100)

    def test_shared_pitch_cannot_suppress_the_next_syllable(self):
        # A single shared fundamental gives a strong waveform match but
        # no common delay across the other frequencies.
        rng = np.random.default_rng(37)
        playback = rng.normal(0, 500, (260, 160))
        mic = rng.normal(0, 500, playback.shape)
        phase = 2 * np.pi * np.arange(1920).reshape(12, 160) / 83
        playback[160:172] += 1500 * np.sin(phase)
        mic[160:172] += 1500 * np.cos(phase)
        mic = mic.astype(np.int16)
        c = Canceller()
        result = []
        for i, frame in enumerate(playback.astype(np.int16)):
            c.far(frame.tobytes(), 16000)
            if i >= 160:
                result.append(np.frombuffer(c.near(mic[i].tobytes(), 16000), np.int16))
        aligned = np.stack(result)[11:]
        np.testing.assert_array_equal(aligned[32:56], mic[192:216])

    def test_noisy_and_distorted_speakers_keep_quiet_interruption(self):
        rng = np.random.default_rng(73)
        playback = rng.integers(-3000, 3000, (740, 160), dtype=np.int16)
        taps = np.zeros(600)
        taps[[0, 90, 210, 380, 560]] = [1, .5, -.35, .25, .15]
        room = np.convolve(taps, np.ones(4) / 4)
        for saturated, noisy in [(False, True), (True, False), (True, True)]:
            with self.subTest(saturated=saturated, noisy=noisy):
                source = 3000 * np.tanh(playback / 2200) if saturated else playback
                reflected = np.convolve(np.r_[np.zeros(1920), source.ravel()], room)
                echo = .35 * reflected[:playback.size].reshape(playback.shape)
                mic = echo.copy()
                if noisy:
                    mic += rng.normal(size=echo.shape) * echo.std() * .1
                speech = rng.normal(size=(140, 160)) * echo.std() * 10 ** (-10 / 20)
                mic[400:540] += speech
                c = Canceller()
                out = []
                for ref, block in zip(playback, mic):
                    c.far(ref.tobytes(), 16000)
                    out.append(np.frombuffer(c.near(block.astype(np.int16).tobytes(), 16000), np.int16))
                aligned = np.stack(out[11:]).astype(float)
                for start, end in [(260, 390), (580, 720)]:
                    self.assertLess(np.linalg.norm(aligned[start:end]), .15 * np.linalg.norm(echo[start:end]))
                recovered = aligned[400:540].ravel()
                self.assertGreater(np.corrcoef(recovered, speech.ravel())[0, 1], .7)
                self.assertAlmostEqual(np.linalg.norm(recovered) / np.linalg.norm(speech), 1, delta=.25)

    def test_volume_and_position_changes_mid_reply(self):
        rng = np.random.default_rng(9)
        playback = rng.integers(-3000, 3000, (850, 160), dtype=np.int16)

        def room(delay, taps):
            h = np.zeros(800)
            for offset, gain in taps:
                h[offset] = gain
            ref = np.r_[np.zeros(delay), playback.ravel()]
            echo = np.convolve(ref, np.convolve(h, np.ones(4) / 4))
            return .35 * echo[:playback.size].reshape(playback.shape)

        original = room(1920, [(0, 1), (90, .5), (210, -.35), (380, .25), (560, .15)])
        moved = room(2400, [(0, 1), (60, -.6), (300, .4), (700, .3)])
        for change, updated in [('up', original * 2), ('down', original / 2), ('move', moved)]:
            with self.subTest(change=change):
                c = Canceller()
                output = []
                speech = rng.normal(size=(70, 160)) * .19 * updated.std()
                mic = updated.copy()
                mic[:500] = original[:500]
                mic[620:690] += speech
                for i, block in enumerate(playback):
                    c.far(block.tobytes(), 16000)
                    output.append(np.frombuffer(c.near(mic[i].astype(np.int16).tobytes(), 16000), np.int16))
                aligned = np.stack(output[11:]).astype(float)
                for start, end in [(500, 600), (700, 830)]:
                    limit = .3 if change == 'move' and start == 500 else .1
                    self.assertLess(np.linalg.norm(aligned[start:end]), limit * np.linalg.norm(updated[start:end]))
                recovered = aligned[620:690].ravel()
                self.assertGreater(np.corrcoef(recovered, speech.ravel())[0, 1], .7)
                self.assertAlmostEqual(np.linalg.norm(recovered) / np.linalg.norm(speech), 1, delta=.2)

    def test_room_return_and_quiet_interruptions(self):
        rng = np.random.default_rng(39)
        playback = rng.integers(-3000, 3000, (660, 160), dtype=np.int16)
        delayed = np.r_[np.zeros(1920), playback.ravel()]
        reflections = np.zeros(600)
        reflections[[0, 90, 210, 380, 560]] = [1, .5, -.35, .25, .15]
        reflected = np.convolve(delayed, np.convolve(reflections, np.ones(4) / 4))
        tail = rng.normal(size=800) * np.exp(-np.arange(800) / 160)
        diffuse = np.convolve(delayed, tail / np.linalg.norm(tail))
        voice = rng.normal(size=(100, 160))
        for path, signal in [('direct', delayed), ('room', reflected), ('diffuse', diffuse),
                             ('saturated', diffuse.clip(-900, 900))]:
            echo = .35 * signal[:playback.size].reshape(playback.shape)
            interruption = voice * .25 * echo.std()
            mic = echo.copy()
            mic[470:570] += interruption
            for gap, batch in ((False, 1), (True, 1), (True, 4)):
                with self.subTest(path=path, gap=gap, batch=batch):
                    c = Canceller()
                    output = {}
                    for i in range(len(playback)):
                        if i % batch == 0:
                            c.far(playback[i:i + batch].tobytes(), 16000)
                        if gap and 200 <= i < 360:
                            continue
                        audio = c.near(mic[i].astype(np.int16).tobytes(), 16000)
                        output[i - 11] = np.frombuffer(audio, np.int16)
                    for start, end in [(360, 460), (580, 640)]:
                        returned = np.stack([output[i] for i in range(start, end)])
                        self.assertLess(np.linalg.norm(returned), .1 * np.linalg.norm(echo[start:end]), path)
                    speech = np.stack([output[i] for i in range(470, 570)]).astype(float)
                    self.assertAlmostEqual(np.linalg.norm(speech) / np.linalg.norm(interruption), 1, delta=.2)
                    self.assertGreater(np.corrcoef(speech.ravel(), interruption.ravel())[0, 1], .7)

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
