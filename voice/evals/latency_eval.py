"""Where a Mac call's time goes, from the end of speech to the first spoken word, with the models warm.

Runs the real call pipeline (pipeline.build: Silero VAD, Smart Turn, Parakeet, the speech adapter and Kokoro) on
recorded utterances, fed at real time. Only the agent is a stand-in: it answers `--agent` seconds after the turn
reaches it, as one message, so the rest of the chain is measured on its own. In `--mode condensed`
every reply goes to the real renderer (Sonnet through the Claude Agent SDK), which works only when this Mac is signed
in to Claude; `--long` gives a reply long enough that the renderer summarizes it. Real calls: evals/call_timings.py reads their logs.

  cd voice && .venv/bin/python evals/latency_eval.py                       # macOS `say` utterances
  cd voice && .venv/bin/python evals/latency_eval.py --mode condensed --long   # the renderer streams
"""

import sys
from pathlib import Path as _P

sys.path.insert(0, str(_P(__file__).resolve().parent.parent))  # voice/

import server  # noqa: F401  (skips torch, as the voice process does)

import argparse
import asyncio
import json
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from pipecat.frames.frames import InputAudioRawFrame, TTSAudioRawFrame
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.workers.runner import WorkerRunner

from front import FrontBrain
from pipeline import Config, build
from puck import PuckBackend

SR = 16000
FRAME = 320  # 20 ms, as WebRTC sends
UTTERANCES = [
    "What's waiting on me today?",
    "Can you check the build logs for me?",
    "Tell me what changed in the pricing doc since yesterday.",
    "Okay, go ahead and send it.",
    "I think we should move the launch to next week and tell the studio team.",
    "Thanks.",
]
REPLY = ("One thing waits on you in Field Notes: whether the comment export includes private reviewer comments. "
         "The export is ready either way, so you can decide whenever you like.")
LONG_REPLY = REPLY + (" I checked the export job, the reviewer list and the sharing settings. Private comments come "
                      "from three reviewers, and two of them asked to keep theirs internal. If you include them, "
                      "the export goes to the studio team as well, so I would leave them out unless you need them.")


class Pass(FrameProcessor):
    async def process_frame(self, frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)


class Sink(Pass):
    """Notes when the first bot audio leaves the pipeline: the moment the page would start playing it."""

    def __init__(self, marks, **kwargs):
        super().__init__(**kwargs)
        self.marks = marks

    async def process_frame(self, frame, direction: FrameDirection):
        if isinstance(frame, TTSAudioRawFrame):
            # first_sound: any speech, such as the acknowledgement. first_audio: the answer's (after it reached the voice).
            self.marks.setdefault("first_sound", time.monotonic())
            if "answer_pushed" in self.marks:
                self.marks.setdefault("first_audio", time.monotonic())
        await super().process_frame(frame, direction)


class FakeTransport:
    def __init__(self, marks):
        self._in, self._out = Pass(), Sink(marks)

    def input(self):
        return self._in

    def output(self):
        return self._out


class StandIn(PuckBackend):
    """The bridge's side of a turn, with no Amp: `agent` seconds after `say`, one finished message, then idle."""

    def __init__(self, marks, agent: float, mode: str, reply: str):
        super().__init__("ws://unused", mode=mode, on_event=self._mark)
        self.marks, self.agent, self.reply = marks, agent, reply

    def _mark(self, name, data):
        if name == "render_first":
            self.marks["render_first"] = time.monotonic()

    async def warm(self):
        pass

    async def submit(self, text):
        self.marks.setdefault("sent", time.monotonic())
        self.marks["heard"] = text

        async def answer():
            await asyncio.sleep(self.agent)
            self.marks["agent_done"] = time.monotonic()
            for e in ({"type": "text", "text": self.reply}, {"type": "message_end"}, {"type": "done"}):
                await self._events.put(e)

        asyncio.get_running_loop().create_task(answer())

    async def close(self):
        pass


def say_wav(text: str, voice: str) -> np.ndarray:
    """One utterance from macOS `say`, as 16 kHz mono int16."""
    with tempfile.TemporaryDirectory() as d:
        aiff, wav = Path(d) / "u.aiff", Path(d) / "u.wav"
        subprocess.run(["say", "-v", voice, "-o", str(aiff), text], check=True)
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(aiff), str(wav)], check=True)
        a, _ = sf.read(str(wav), dtype="int16")
    return a


def speech_end(a: np.ndarray) -> float:
    """Seconds into `a` where the speech ends: the last 20 ms frame above -45 dBFS."""
    f = a[: len(a) // FRAME * FRAME].reshape(-1, FRAME).astype(np.float32) / 32768
    loud = np.nonzero(np.sqrt((f**2).mean(1) + 1e-12) > 10 ** (-45 / 20))[0]
    return (loud[-1] + 1) * FRAME / SR if len(loud) else 0.0


async def one(audio: np.ndarray, cfg: Config, agent: float, mode: str, reply: str) -> dict:
    marks: dict = {}
    events: list = []

    def on_event(name, data):
        events.append((time.monotonic(), name))
        if name in ("brain_start", "brain_done"):
            marks.setdefault("answer_pushed", time.monotonic())
        if name in ("vad_stopped", "puck_sent") or name.startswith("transcript"):
            marks.setdefault(name, time.monotonic())
        if name == "transcript":
            marks["transcript"] = time.monotonic()  # the last segment's text

    backend = StandIn(marks, agent, mode, reply)
    brain = FrontBrain(backend, on_event=on_event)
    pipeline, user_agg = build(FakeTransport(marks), cfg, brain, on_event)

    @user_agg.event_handler("on_user_turn_stopped")
    async def _stopped(agg, strategy, message):
        marks["turn_end"] = time.monotonic()

    worker = PipelineWorker(pipeline, params=PipelineParams(audio_in_sample_rate=SR, audio_out_sample_rate=24000),
                            idle_timeout_secs=None)
    runner = WorkerRunner(handle_sigint=False)

    async def feed():
        await asyncio.sleep(0.5)  # the pipeline starts
        pad = np.zeros(int(0.5 * SR), dtype=np.int16)
        tail = np.zeros(int((6 + agent) * SR), dtype=np.int16)
        a = np.concatenate([pad, audio, tail])
        end = len(pad) / SR + speech_end(audio)
        t0 = time.monotonic()
        marks["speech_end"] = t0 + end
        for i in range(0, len(a) - FRAME + 1, FRAME):
            await asyncio.sleep(max(0, t0 + i / SR - time.monotonic()))
            await worker.queue_frame(InputAudioRawFrame(audio=a[i:i + FRAME].tobytes(), sample_rate=SR, num_channels=1))
            if "first_audio" in marks:
                break
        await asyncio.sleep(0.3)
        await runner.cancel()

    await runner.add_workers(worker)
    await asyncio.gather(runner.run(), feed())
    e = marks["speech_end"]
    rel = lambda k: round(marks[k] - e, 3) if k in marks else None  # noqa: E731
    return {"heard": marks.get("heard", ""), "vad_stop": rel("vad_stopped"), "transcript": rel("transcript"),
            "turn_end": rel("turn_end"), "sent": rel("puck_sent"), "agent_done": rel("agent_done"),
            "render_first": rel("render_first"), "first_sound": rel("first_sound"), "first_audio": rel("first_audio")}


async def main(a):
    import front
    import stt_parakeet

    if a.no_ack:
        front.ACK_SECS = 1e9
    import tts_kokoro_mlx

    t = time.monotonic()
    stt_parakeet.shared(); tts_kokoro_mlx.shared()
    print(f"models loaded in {time.monotonic() - t:.1f} s (warm from here)", file=sys.stderr)
    cfg = Config(route=a.route, smart_threshold=a.threshold, smart_stop_secs=a.fallback)
    rows = []
    for u in UTTERANCES:
        r = await one(say_wav(u, a.voice), cfg, a.agent, a.mode, LONG_REPLY if a.long else REPLY)
        r["said"] = u
        rows.append(r)
        print(json.dumps(r), flush=True)
    for k in ("vad_stop", "transcript", "turn_end", "first_sound", "first_audio"):
        v = [r[k] for r in rows if r[k] is not None]
        if v:
            print(f"{k:12s} median {statistics.median(v):.2f} s   max {max(v):.2f} s", file=sys.stderr)
    tts = [r["first_audio"] - r["agent_done"] for r in rows if r["first_audio"] is not None and r["agent_done"] is not None]
    if tts:
        print(f"{'answer->audio':12s} median {statistics.median(tts):.2f} s   max {max(tts):.2f} s", file=sys.stderr)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--agent", type=float, default=0.0, help="seconds the stand-in agent takes to answer")
    p.add_argument("--mode", default="verbatim", choices=["verbatim", "condensed"])
    p.add_argument("--route", default="headphones", choices=["headphones", "speakers"])
    p.add_argument("--threshold", type=float, default=Config.smart_threshold)
    p.add_argument("--fallback", type=float, default=Config.smart_stop_secs)
    p.add_argument("--voice", default="Samantha")
    p.add_argument("--long", action="store_true", help="a reply long enough to be condensed")
    p.add_argument("--no-ack", action="store_true", help="no spoken acknowledgement (front.ACK_SECS), as before 2026-12-09. With the acknowledgement and an "
                   "--agent near 1 s, first_audio can catch its end rather than the answer's start")
    asyncio.run(main(p.parse_args()))
