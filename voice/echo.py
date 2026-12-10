"""Echo cancellation for Mac calls on speakers (docs/voice-input-design.md, Puck never hears himself).

WebKit's echo cancellation missed Puck's voice on Clayton's Mac Studio (external mic and speakers, 2026-12-09), so the
voice process cancels it itself with WebRTC's AEC3 (through LiveKit's Python binding): Puck's audio as it is sent is
the reference, and the mic is cleaned before the VAD and Parakeet hear it. Then he can talk over Puck, as on
headphones. If the binding cannot load, the call falls back to shutting the mic while Puck talks.

  .venv/bin/python echo.py mic_and_bot.wav out.wav   # offline: a session recording (left mic, right bot)
"""

import numpy as np


def resample(a: np.ndarray, src: int, dst: int) -> np.ndarray:
    if src == dst or not len(a):
        return a
    n = int(round(len(a) * dst / src))
    return np.interp(np.linspace(0, len(a) - 1, n), np.arange(len(a)), a.astype(np.float32)).astype(np.int16)


class Canceller:
    """WebRTC's usual order: Puck's audio goes in as it is sent (the output paces it in real time), the mic as it is
    heard. AEC3 finds the delay between the two (network, speakers, room) itself."""

    def __init__(self, rate: int = 16000):
        from livekit import rtc  # imported here: a missing binding falls back to the mic gate

        self._rtc = rtc
        self.rate = rate
        self.chunk = rate // 100
        self._apm = rtc.AudioProcessingModule(echo_cancellation=True, high_pass_filter=True)
        self._far_rest = np.zeros(0, np.int16)
        self._ahead = 0  # reference chunks fed and not yet matched by a mic chunk
        self._near_rest = np.zeros(0, np.int16)
        self._out = np.zeros(0, np.int16)

    def _frame(self, a: np.ndarray):
        return self._rtc.AudioFrame(a.tobytes(), self.rate, 1, self.chunk)

    def far(self, audio: bytes, rate: int):
        """Puck's audio as it was sent to the page."""
        a = np.concatenate([self._far_rest, resample(np.frombuffer(audio, np.int16), rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        for i in range(0, whole, self.chunk):
            self._apm.process_reverse_stream(self._frame(a[i:i + self.chunk]))
            self._ahead = min(self._ahead + 1, 10)  # mic frames that stop for a while must not leave a long debt
        self._far_rest = a[whole:]

    def near(self, audio: bytes, rate: int) -> bytes:
        """The mic's audio with Puck's echo removed, the same length as it came in (at most 10 ms later)."""
        raw = np.frombuffer(audio, np.int16)
        a = np.concatenate([self._near_rest, resample(raw, rate, self.rate)])
        whole = len(a) // self.chunk * self.chunk
        for i in range(0, whole, self.chunk):
            # AEC3 expects an unbroken reference: while Puck is silent the output sends nothing, so silence stands in.
            if self._ahead > 0:
                self._ahead -= 1
            else:
                self._apm.process_reverse_stream(self._frame(np.zeros(self.chunk, np.int16)))
            frame = self._frame(a[i:i + self.chunk])
            self._apm.set_stream_delay_ms(0)
            self._apm.process_stream(frame)
            self._out = np.concatenate([self._out, np.frombuffer(bytes(frame.data), np.int16)])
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
