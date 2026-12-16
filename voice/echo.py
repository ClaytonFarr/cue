"""Echo cancellation for Mac calls on speakers (docs/voice-input-design.md, Puck never hears himself).

WebKit's echo cancellation missed Puck's voice on Clayton's Mac Studio (external mic and speakers, 2026-12-09), so the
voice process cancels it itself with WebRTC's AEC3 (through LiveKit's Python binding): Puck's audio as it is sent is
the reference, and the mic is cleaned before the VAD and Parakeet hear it. Then he can talk over Puck, as on
headphones. If the binding cannot load, the call falls back to shutting the mic while Puck talks.

  .venv/bin/python echo.py mic_and_bot.wav out.wav   # offline: a session recording (left mic, right bot)
"""

from collections import deque

import numpy as np


def resample(a: np.ndarray, src: int, dst: int) -> np.ndarray:
    if src == dst or not len(a):
        return a
    n = int(round(len(a) * dst / src))
    return np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a.astype(np.float32)).astype(np.int16)


class DoubleTalk:
    """Guard against AEC3 erasing the near voice on a route with no audible return.

    Keep the AEC running. A delayed match (including inverted playback)
    rules out unfiltered recovery. Canceller checks the buffered result
    against playback again before releasing it to recognition.
    """

    def __init__(self, chunk):
        self.chunk = chunk  # 10 ms
        self.window = 12 * chunk
        self.mask = (1 << self.window) - 1
        self.reference = self.capture = 0
        self.rendering = deque(maxlen=60)
        self.energy = deque(maxlen=12)
        self.quiet = self.hold = 0
        self.unpaired = self.active = 0
        self.mixed = 0
        self.gap = False
        self.echo = self.independent = False
        self.restored = 0

    def far(self, block):
        self.unpaired += 1
        self.rendering.append(max(block) > 300 or min(block) < -300)
        self.active += self.rendering[-1]
        self.reference = ((self.reference << self.chunk) | self._signs(block)) & ((1 << (60 * self.chunk)) - 1)

    @staticmethod
    def _signs(block):
        # Compare slopes rather than polarity. Unrelated voiced vowels often
        # share pitch over 120 ms, but rarely share their higher harmonics.
        return int(''.join('1' if x > y else '0' for x, y in zip(block, [0] + block)), 2)

    def restore(self, raw, clean):
        # WebRTC may omit silent capture frames. A long run of unpaired
        # playback permits a comparison, never a bypass of the echo check.
        if self.unpaired >= 60:
            self.gap = self.active >= 30
            self.energy.clear()
            self.capture = self.hold = 0
        self.unpaired = self.active = 0
        if not any(self.rendering):
            self.gap = False
        self.capture = ((self.capture << self.chunk) | self._signs(raw)) & self.mask
        mic = sum(x * x for x in raw)
        self.energy.append((mic, sum(x * x for x in clean)))
        if self.mixed:
            self.mixed -= 1
            self.echo = True
            self.independent = False
            self.hold = 0
            return False
        # Ignore the beginning of playback (the echo may not yet have arrived).
        # Require 300 ms of mic below -60 dBFS while the reference is active.
        if len(self.rendering) == 60 and self.rendering[-1] and mic < self.chunk * 32 ** 2:
            self.quiet += 1
        if not any(self.rendering) or sum(x >= self.chunk * 100 ** 2 for x, _ in self.energy) < 9:
            self.independent = False
            self.echo = False
            self.hold = 0
            return False
        if not self.hold:
            self.echo = False
            for lag in range(48 * self.chunk + 1):
                mismatch = (((self.reference >> lag) ^ self.capture) & self.mask).bit_count()
                if abs(2 * mismatch - self.window) > 0.4 * self.window:
                    self.echo = True
                    break
            self.independent = not self.echo and (self.quiet >= 30 or self.gap)
            self.hold = 4  # repeat the search every 40 ms
        self.hold -= 1
        # More than 9 dB down over the window, not a momentary phase difference.
        if self.independent and sum(x for x, _ in self.energy) > 8 * sum(x for _, x in self.energy):
            self.restored += 1
            return True
        return False


class RoomReturn:
    """Predict reflections from earlier playback, including across missing capture.

    AEC3 can lose its alignment at a gap. Keep a separate estimate of the
    room response, but only use it after predicting new input accurately.
    """

    def __init__(self, chunk):
        self.chunk = chunk
        self.response = np.zeros(1 << ((60 * chunk).bit_length() - 1))
        self.limit = 32768
        self.stable = None
        self.consistent = 0
        self.dominant_matches = 0
        self.floor = 0
        self.misses = 0

    def separate(self, ref, mic, direct, dominant):
        size = len(self.response)
        if direct is not None:
            # An almost exact copy identifies the delay even when speech
            # excites too few frequencies to estimate a whole room.
            offset, gain = direct
            delay = len(ref) - len(mic) - offset
            if 0 <= delay < size - len(mic):
                self.response.fill(0)
                self.response[delay] = gain
                self.floor = 0
                self.consistent = 0
                self.dominant_matches = 0
                self.limit = 32768
                self.stable = self.response.copy()
                self.misses = 0
            return None
        render = np.fft.rfft(ref[-size:])
        power = mic @ mic
        peak = abs(mic).max()
        clipped = peak > 100 and np.mean(abs(mic) == peak) > .05
        if clipped:
            self.limit = peak

        def predict(response):
            echo = np.fft.irfft(render * np.fft.rfft(response))[-len(mic):]
            return echo.clip(-self.limit, self.limit)

        # Keep adapting a trial filter even while the last good estimate
        # is frozen. Only promote it if it also predicts fresh input.
        trial = predict(self.response)
        delta = mic - trial
        match = (mic @ trial) / np.sqrt(max(1, power * (trial @ trial)))
        echo = predict(self.stable) if self.stable is not None else None
        trial_error = delta @ delta
        # A loud reflection need not be a single copy. For noisy fits
        # count adjacent taps together: a direct return can fall between
        # samples, splitting its energy across both.
        weak_match = trial_error < .06 * power
        if dominant and weak_match:
            taps = self.response ** 2
            weak_match = 2 * (taps[:-1] + taps[1:]).max() <= taps.sum()
        # Room noise and speaker distortion can keep a valid prediction
        # above the clean threshold. Require five successive matches and
        # never displace a clean estimate or a dominant playback copy
        # with this weaker evidence.
        self.consistent = self.consistent + 1 if weak_match else 0
        noisy = self.consistent >= 5 and (echo is None or self.floor > .02)
        accurate = trial_error < (.02 if clipped else .001) * power
        # A compressed vowel can briefly fit a direct path. Check that
        # fit repeatedly only when one delay outweighs all other taps.
        self.dominant_matches = self.dominant_matches + 1 if dominant and accurate else 0
        if dominant and accurate and self.dominant_matches < 5:
            taps = self.response ** 2
            accurate = 2 * taps.max() <= taps.sum()
        if (accurate or noisy) and (echo is None or trial_error < (mic - echo) @ (mic - echo)):
            self.stable = self.response.copy()
            echo = trial
            self.floor = trial_error / power
        self.misses = self.misses + 1 if match < .1 and power else 0
        if self.misses > 15:
            self.response.fill(0)
            self.limit = 32768
            self.misses = 0
            delta = mic

        if power:
            end = size - len(mic)  # exclude circular wraparound
            start = 0
            if match > .3:
                # Concentrate updates around the strongest reflection.
                center = abs(self.response).argmax()
                start = max(0, center - 5 * self.chunk // 2)
                end = min(end, center + 10 * self.chunk)
                self.response[:start] = self.response[end:] = 0
            # Balance frequency bands so a voiced vowel doesn't dominate
            # the estimate. Smooth over about 80 Hz at 16 kHz.
            density = abs(render) ** 2
            scale = np.convolve(density, np.ones(41) / 41, mode='same') + max(1, density.mean() * .001)
            for _ in range(4 if clipped else 2):
                # Steepest descent on squared prediction error. Normalize
                # the step by how much it changes the predicted signal.
                padded = np.pad(delta, (size - len(mic), 0))
                gradient = np.fft.irfft(np.fft.rfft(padded) * render.conj() / scale)
                gradient[:start] = gradient[end:] = 0
                change = np.fft.irfft(render * np.fft.rfft(gradient))[-len(mic):]
                self.response += gradient * ((delta @ change) / max(1, change @ change))
                delta = mic - predict(self.response)

        if echo is None:
            return None
        match = (mic @ echo) / np.sqrt(max(1, power * (echo @ echo)))
        # A volume change preserves the waveform. Check short blocks as
        # well, since the step can fall inside the comparison window.
        if match > .999:
            self.stable *= (mic @ echo) / (echo @ echo)
            return np.zeros_like(mic)
        residual = mic - echo
        error = residual @ residual
        for i in range(0, 4 * self.chunk, self.chunk):
            block = slice(i, i + self.chunk)
            x, y = echo[block], mic[block]
            # At unchanged gain the small residual can be a quiet onset.
            if abs(x @ (y - x)) > .05 * (x @ x) and (x @ y) ** 2 > .998 * (x @ x) * (y @ y):
                residual[block] = 0
        # A loud interruption can bury a valid prediction. Allow a weak
        # match only when subtraction itself is small relative to the mic.
        if (match > .12 and error < power) or echo @ echo < .04 * power:
            if self.floor > .001 and self.limit == 32768 and error < max(.06, 1.5 * self.floor) * power:
                # AEC3 can pass the entire return after a capture gap.
                # Don't release a residual explained by the learned noise.
                return np.zeros_like(mic)
            if self.floor < .0001:
                return residual
            # Lossy playback leaves speech-shaped distortion. Fade from
            # the echo floor (1% of mic power) to full level at 5% rather
            # than switching the entire residual on at a single threshold.
            return residual * np.clip((error / power - .01) / .04, 0, 1)
        return None


class Canceller:
    """WebRTC's usual order: Puck's audio goes in as it is sent (the output paces it in real time), the mic as it is
    heard. AEC3 finds the delay between the two (network, speakers, room) itself."""

    def __init__(self, rate: int = 16000):
        from livekit import rtc  # imported here: a missing binding falls back to the mic gate

        self._rtc = rtc
        self.rate = rate
        self.chunk = rate // 100
        self._apm = rtc.AudioProcessingModule(echo_cancellation=True, high_pass_filter=True)
        self.talk = DoubleTalk(self.chunk)
        self._render = deque(maxlen=60)
        self._mic = deque(maxlen=12)
        self._checked = 0
        self._resuming = False
        self._missing = 0
        self._pause = None
        self._rendered = 0
        self._path = None
        self._room = RoomReturn(self.chunk)
        # Keep the start of the syllable until the 120 ms comparison is in.
        self._pending = deque()
        self._far_rest = np.zeros(0, np.int16)
        self._batch = 0
        self._ahead = 0  # reference chunks fed and not yet matched by a mic chunk
        self.append_speech = None  # set only while a recognition segment is open
        self._queued_render = deque()
        self._near_rest = np.zeros(0, np.int16)
        self._gap_tail = b''
        self._out = np.zeros(0, np.int16)

    def _frame(self, a: np.ndarray):
        return self._rtc.AudioFrame(a.tobytes(), self.rate, 1, self.chunk)

    def _playback_offset(self, ref, mic, size):
        # A second voice can mask playback in the slope comparison. Check
        # whether frequency bands still agree on a delay (GCC-PHAT). Taper
        # the edges so the window cuts themselves don't look like a match.
        edge = np.hanning(self.chunk)[:self.chunk // 2]

        def spectrum(blocks):
            samples = blocks.copy()
            samples[:len(edge)] *= edge
            samples[-len(edge):] *= edge[::-1]
            return np.fft.rfft(samples, size)

        cross = spectrum(ref) * spectrum(mic).conj()
        match = abs(np.fft.irfft(cross / np.maximum(abs(cross), 1e-6)))[:len(ref) - len(mic) + 1]
        offset = np.argmax(match)
        return offset if match[offset] > .10 else None

    def _reacquire(self, ref, mic, size):
        # A capture gap can hide a delay change. Look for the direct
        # return, then its strongest reflection in the unexplained signal.
        # Both halves must independently find the same delays and predict
        # each other's playback before replacing the old estimate.
        half = len(mic) // 2
        paths = []
        for x, y in ((ref[:-half], mic[:half]), (ref[half:], mic[half:])):
            offset = self._playback_offset(x, y, size)
            if offset is None:
                return None
            direct = x[offset:offset + half]
            residual = y - direct * ((direct @ y) / max(1, direct @ direct))
            other = self._playback_offset(x, residual, size)
            if other is None or other == offset:
                return None
            paths.append(sorted((offset, other)))
        if paths[0] != paths[1]:
            return None
        delays = len(ref) - len(mic) - np.array(paths[0])
        if delays.max() >= len(self._room.response) - len(mic):
            return None
        samples = np.column_stack([ref[i:i + len(mic)] for i in paths[0]])
        first = np.linalg.lstsq(samples[:half], mic[:half], rcond=None)[0]
        last = np.linalg.lstsq(samples[half:], mic[half:], rcond=None)[0]
        disagreement = samples @ (first - last)
        if disagreement @ disagreement >= .001 * (mic @ mic):
            return None
        gains = (first + last) / 2
        clean = mic - samples @ gains
        if clean @ clean >= .5 * (mic @ mic):
            return None
        room = RoomReturn(self.chunk)
        room.response[delays] = gains
        room.stable = room.response.copy()
        self._room = room
        return clean

    def _check_pause(self, ref, mic):
        # A late notification and a real pause can have the same arrival
        # order. Test both against the room learned before the shortage.
        position, length = self._pause
        end = len(ref) - self._ahead * self.chunk
        start = len(ref) + position - self._rendered
        if start <= 0 or self._room.stable is None:
            self._pause = None
            return ref
        if start >= end:
            return ref
        paused = np.concatenate((ref[:start], np.zeros(length), ref[start:]))
        response = np.fft.rfft(self._room.stable)

        def error(samples):
            spectrum = np.fft.rfft(samples[end - len(self._room.stable):end])
            prediction = np.fft.irfft(spectrum * response)[-len(mic):]
            return (mic - prediction.clip(-self._room.limit, self._room.limit)) ** 2

        # Require an improvement on two independent parts of the window.
        normal, delayed = error(ref), error(paused)
        if not all(y.sum() < .5 * x.sum() for x, y in zip(np.split(normal, 2), np.split(delayed, 2))):
            return ref
        self._pause = None
        samples = np.concatenate((paused[:len(ref) - self._missing * self.chunk], self._far_rest)).astype(np.int16)
        whole = len(samples) // self.chunk * self.chunk
        self._far_rest = samples[whole:]
        self._missing = (len(ref) - whole) // self.chunk
        self._render.clear()
        self._render.extend(paused[:len(ref)].astype(np.int16).reshape(-1, self.chunk))
        return paused[:len(ref)]

    def _remove_residual(self):
        # After a capture pause even a previously converged AEC can pass
        # playback. Check the next 40 ms before it leaves the onset buffer.
        ref = np.concatenate(self._render).astype(float)
        mic = np.concatenate(self._mic).astype(float)
        if self._pause:
            ref = self._check_pause(ref, mic)
        size = 1 << (len(ref) + len(mic) - 1).bit_length()
        spectrum = np.fft.rfft(ref, size)
        power = np.r_[0, np.cumsum(ref * ref)]
        energy = power[len(mic):] - power[:-len(mic)]

        dot = np.fft.irfft(spectrum * np.fft.rfft(mic, size).conj())[:len(energy)]
        score = abs(dot) / np.sqrt(np.maximum(1, energy * (mic @ mic)))
        peak = np.argmax(score)
        # Only the paired samples share a clock with the mic. A different
        # batch boundary after a gap must not shift the learned delay.
        paired = ref[:len(ref) - self._ahead * self.chunk]
        direct = (peak, dot[peak] / energy[peak]) if score[peak] > .9999 else None
        dominant = score[peak] > .75
        separated = self._room.separate(paired, mic, direct, dominant)
        if separated is None and direct is None and self._room.stable is not None:
            # During continuous capture AEC3 can still recover quiet speech
            # after a clean path moves. A gap or noisy estimate makes that
            # fallback unsafe when playback dominates the current window.
            if not dominant or (not self.talk.gap and self._room.floor <= .001):
                return
            # A gap can conceal a move only until the first complete
            # window. A later syllable must not replace a learned room.
            if self._resuming and self.talk.gap:
                separated = self._reacquire(paired, mic, size)
        if separated is not None:
            self.talk.mixed = 60
            self.talk.independent = False
            for i, block in enumerate(separated.reshape(-1, self.chunk)[:4]):
                raw = self._mic[i].astype(float)
                # Never add a predicted tail into a disconnected mic.
                if block @ block <= 1.1 * (raw @ raw):
                    clean = block.clip(-32768, 32767).astype(np.int16)
                    self._pending[i] = clean, clean
            return
        # A phase peak alone can occur between unrelated voiced syllables.
        # Require agreement in the waveform before learning a return path.
        offset = peak if score[peak] > .95 else self._playback_offset(ref, mic, size)
        # A shared pitch can dominate one window. Suppress that window
        # below, but only hold suppression for a measured return path.
        if offset is not None and score[offset] > .15:
            self._path = offset, abs(dot[offset] / energy[offset])
            self.talk.mixed = 60
            self.talk.independent = False

        count = 4 * self.chunk
        if dominant:
            # Most mic energy is explained by a delayed copy of playback.
            result = np.zeros(count)
        elif self._path and self.talk.mixed and self.talk.gap:
            # Only recover a cold interruption after missing capture.
            # During continuous capture a single tap can undo AEC3's
            # suppression of noisy or distorted room reflections.
            # The return can disappear partway through a window. Check each
            # 10 ms block so a cached gain cannot inject playback into silence.
            start, limit = self._path
            result = mic[:count].copy()
            for i in range(0, count, self.chunk):
                playback = ref[start + i:start + i + self.chunk]
                block = result[i:i + self.chunk]
                level = playback @ playback
                overlap = block @ playback
                # A short voiced fragment can resemble an unrelated vowel.
                # Only discard a near-exact copy at the measured delay.
                if overlap ** 2 > .95 ** 2 * level * (block @ block):
                    block.fill(0)
                elif level:
                    block -= np.clip(overlap / level, -limit, limit) * playback
        elif self.talk.independent:
            # Avoid alternating between the mic and time-shifted AEC output
            # inside an independent syllable as the suppression level changes.
            result = mic[:count]
        else:
            return
        for i, block in enumerate(result.clip(-32768, 32767).astype(np.int16).reshape(4, self.chunk)):
            self._pending[i] = block, block

    def far(self, audio: bytes, rate: int):
        """Puck's audio as it was sent to the page."""
        if self._missing > self._mic.maxlen:
            self._far_rest = np.zeros(len(self._near_rest), np.int16)
            self._pause = None
            self._missing = 0
        elif self._missing and not self._pause and self._room.stable is not None:
            start = self._rendered - self._missing * self.chunk + len(self._far_rest)
            length = self._rendered + len(self._near_rest) - start
            if length > 0:
                self._pause = start, length
        a = np.concatenate([self._far_rest, resample(np.frombuffer(audio, np.int16), rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        if whole:
            self._batch = whole // self.chunk
        # One render batch can arrive just before the mic consumes the
        # previous batch. Don't fill that mic packet with silence instead.
        # After missing capture the batch boundary is unknown. Keep the
        # normal resync rather than moving every other packet by 20 ms.
        early = not self.talk.gap and 0 < self._ahead < self._batch and not self._queued_render
        for i in range(0, whole, self.chunk):
            self._queued_render.append(a[i:i + self.chunk])
            # A late mic packet can still complete a partial block. Delay
            # feeding the reference, never playback, until the mic arrives
            # or a full reference window confirms a gap.
            wait_for_mic = self.append_speech or early
            if not wait_for_mic or len(self._queued_render) == self._render.maxlen:
                if self.append_speech and self._pending:
                    self._gap_tail = self._drain()
                self._render_queued()
        self._far_rest = a[whole:]

    def _render_queued(self):
        while self._queued_render:
            block = self._queued_render.popleft()
            if self._missing:
                self._render[-self._missing] = block
                self._missing -= 1
                # This slot already reached WebRTC. Only the buffered
                # room comparison can use its corrected samples.
                continue
            else:
                if self._ahead >= 4:
                    self._apm.process_stream(self._frame(np.zeros(self.chunk, np.int16)))
                else:
                    self._ahead += 1
                self._render.append(block)
                self._rendered += self.chunk
            self._apm.process_reverse_stream(self._frame(block))
            self.talk.far(block.tolist())

    def finish_capture(self) -> bytes:
        """Return the delayed, cleaned mic tail when capture stops mid-word."""
        tail = self._gap_tail or self._drain()
        self._gap_tail = b''
        return tail

    def _drain(self):
        # Drain the comparison window and partial block against the original
        # reference, before later playback advances AEC3.
        samples = (self.talk.energy.maxlen + 1) * self.chunk
        tail = self._capture(bytes(2 * samples), self.rate)
        self._out = np.zeros(0, np.int16)
        self._near_rest = np.zeros(0, np.int16)
        self._pending.clear()
        self._mic.clear()
        self._checked = 0
        self._path = None
        self.talk.energy.clear()
        self.talk.capture = self.talk.hold = 0
        self.talk.independent = False
        return tail

    def near(self, audio: bytes, rate: int) -> bytes:
        """The mic's audio with Puck's echo removed, delayed by one comparison window."""
        # Capture resumed before the idle stop. The delayed word belongs
        # to the still-open segment, before the new mic packet.
        if self._gap_tail and self.append_speech:
            self.append_speech(self._gap_tail)
        self._gap_tail = b''
        if not self.talk.gap and 0 < self._ahead < self._batch and len(self._queued_render) == self._batch:
            samples = len(self._near_rest) + round(len(audio) * self.rate / (2 * rate))
            if samples // self.chunk <= self._ahead:
                clean = self._capture(audio, rate)
                self._render_queued()
                return clean
        self._render_queued()
        return self._capture(audio, rate)

    def _capture(self, audio: bytes, rate: int) -> bytes:
        raw = np.frombuffer(audio, np.int16)
        a = np.concatenate([self._near_rest, resample(raw, rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        for i in range(0, whole, self.chunk):
            if self.talk.unpaired >= 60:
                self._ahead = min(self._ahead, self._batch)
            # AEC3 expects an unbroken reference: while Puck is silent the output sends nothing, so silence stands in.
            if self._ahead > 0:
                self._ahead -= 1
            else:
                self._missing += 1
                silence = np.zeros(self.chunk, np.int16)
                self._render.append(silence)
                self._rendered += self.chunk
                self._apm.process_reverse_stream(self._frame(silence))
                self.talk.far([0] * self.chunk)
            block = a[i:i + self.chunk]
            frame = self._frame(block)
            self._apm.set_stream_delay_ms(0)
            self._apm.process_stream(frame)
            clean = np.frombuffer(bytes(frame.data), np.int16)
            if self.talk.unpaired >= 60:
                # Earlier frames do not belong to the resumed input.
                self._resuming = True
                self._pending.clear()
                self._mic.clear()
                self._checked = 0
                self._path = None
            self._mic.append(block)
            if not self.talk.mixed:
                self._path = None
            if self.talk.restore(block.tolist(), clean.tolist()):
                # AEC3 shifts the signal in time. Mixing raw and processed
                # samples would cancel some frequencies in the recovered word.
                self._pending = deque((mic, mic) for mic, _ in self._pending)
                clean = block
            # A later recovery must not restore already identified echo.
            self._pending.append((clean if self.talk.echo else block, clean))
            if self._checked:
                self._checked -= 1
            elif len(self._pending) == self._mic.maxlen and len(self._render) == 60 and any(self.talk.rendering):
                self._remove_residual()
                self._resuming = False
                self._checked = 3
            output = self._pending.popleft()[1] if len(self._pending) >= self.talk.energy.maxlen else np.zeros_like(clean)
            self._out = np.concatenate([self._out, output])
        self._near_rest = a[whole:]
        n = int(round(len(raw) * self.rate / rate))
        if len(self._out) < n:  # the first frame of a size that is not whole 10 ms: pad its start once
            self._out = np.concatenate([np.zeros(n - len(self._out), np.int16), self._out])
        clean, self._out = self._out[:n], self._out[n:]
        return resample(clean, self.rate, rate)[:len(raw)].astype(np.int16).tobytes()


def cancel_file(src: str, dst: str):
    """Runs a session recording through the canceller, 20 ms at a time as a call would: left mic, right bot."""
    import wave

    with wave.open(src) as w:
        rate, data = w.getframerate(), np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, 2)
    c = Canceller(rate)
    step = rate // 50
    out = []
    for i in range(0, len(data) - step + 1, step):
        c.far(data[i:i + step, 1].tobytes(), rate)
        out.append(np.frombuffer(c.near(data[i:i + step, 0].tobytes(), rate), np.int16))
    clean = np.concatenate(out)
    with wave.open(dst, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(np.stack([clean, data[:len(clean), 1]], 1).astype(np.int16).tobytes())


if __name__ == "__main__":
    import sys

    cancel_file(sys.argv[1], sys.argv[2])
