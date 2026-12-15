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
        self._path = None
        # Keep the start of the syllable until the 120 ms comparison is in.
        self._pending = deque()
        self._far_rest = np.zeros(0, np.int16)
        self._ahead = 0  # reference chunks fed and not yet matched by a mic chunk
        self._near_rest = np.zeros(0, np.int16)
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

    def _remove_residual(self):
        # After a capture pause even a previously converged AEC can pass
        # playback. Check the next 40 ms before it leaves the onset buffer.
        ref = np.concatenate(self._render).astype(float)
        mic = np.concatenate(self._mic).astype(float)
        size = 1 << (len(ref) + len(mic) - 1).bit_length()
        spectrum = np.fft.rfft(ref, size)
        power = np.r_[0, np.cumsum(ref * ref)]
        energy = power[len(mic):] - power[:-len(mic)]

        dot = np.fft.irfft(spectrum * np.fft.rfft(mic, size).conj())[:len(energy)]
        score = abs(dot) / np.sqrt(np.maximum(1, energy * (mic @ mic)))
        peak = np.argmax(score)
        # A phase peak alone can occur between unrelated voiced syllables.
        # Require agreement in the waveform before learning a return path.
        offset = peak if score[peak] > .95 else self._playback_offset(ref, mic, size)
        dominant = score[peak] > .75
        measured = offset is not None and score[offset] > .15
        if measured:
            self._path = offset, abs(dot[offset] / energy[offset])
        if dominant or measured:
            self.talk.mixed = 60
            self.talk.independent = False

        count = 4 * self.chunk
        if dominant:
            # Most mic energy is explained by a delayed copy of playback.
            result = np.zeros(count)
        elif self._path and self.talk.mixed:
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
        a = np.concatenate([self._far_rest, resample(np.frombuffer(audio, np.int16), rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        for i in range(0, whole, self.chunk):
            # The output sends 40 ms at once. Beyond that, pair missing
            # capture with silence so AEC3 doesn't lose the playback clock.
            if self._ahead >= 4:
                self._apm.process_stream(self._frame(np.zeros(self.chunk, np.int16)))
            else:
                self._ahead += 1
            block = a[i:i + self.chunk]
            self._render.append(block)
            self._apm.process_reverse_stream(self._frame(block))
            self.talk.far(block.tolist())
        self._far_rest = a[whole:]

    def near(self, audio: bytes, rate: int) -> bytes:
        """The mic's audio with Puck's echo removed, delayed by one comparison window."""
        raw = np.frombuffer(audio, np.int16)
        a = np.concatenate([self._near_rest, resample(raw, rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        for i in range(0, whole, self.chunk):
            # AEC3 expects an unbroken reference: while Puck is silent the output sends nothing, so silence stands in.
            if self._ahead > 0:
                self._ahead -= 1
            else:
                silence = np.zeros(self.chunk, np.int16)
                self._render.append(silence)
                self._apm.process_reverse_stream(self._frame(silence))
                self.talk.far([0] * self.chunk)
            block = a[i:i + self.chunk]
            frame = self._frame(block)
            self._apm.set_stream_delay_ms(0)
            self._apm.process_stream(frame)
            clean = np.frombuffer(bytes(frame.data), np.int16)
            if self.talk.unpaired >= 60:
                # Earlier frames do not belong to the resumed input.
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
