"""Where each turn of a real call spent its time, from the call's session log (~/.cue/logs/voice/session-*.jsonl).

For each turn, seconds from the end of speech (Silero's stop, minus its 0.2 s wait) to: the end of the turn (Smart
Turn), the chat receiving it, the agent's first text, the end of its answer, the condenser's first words (condensed
answers only) and the first spoken audio. Logs from before 2026-12-09 have only the turn, the chat and the audio.

Each call also gets a start line: seconds from the Talk click until the voice process was ready, and until the call
was listening, and whether the voice process was already running (from 2026-12-09 builds on). Later builds add when
the mic was allowed, the call's code loaded and the mic opened, and the voice process's time from call start to live.
--events prints each call's raw turn events (speech starts and stops, every transcript, each send to the chat), with no other content.

  python3 voice/evals/call_timings.py                 # the newest call
  python3 voice/evals/call_timings.py --all           # the last five calls
  python3 voice/evals/call_timings.py --events        # also each turn event, to see why a turn was sent twice
  CUE_HOME=~/.cue-test python3 voice/evals/call_timings.py   # a test copy
"""

import argparse
import json
import os
import statistics
from pathlib import Path

VAD_STOP_SECS = 0.2  # pipeline.Config.vad_stop_secs: the stop event comes this long after the speech ends
COLUMNS = [("turn_end", "user_turn_stopped"), ("sent", "puck_sent"), ("agent_text", "agent_text"),
           ("agent_end", "agent_end"), ("render", "render_first"), ("audio", "bot_started")]


def turns(events: list[dict]) -> list[dict]:
    rows = []
    stops = [i for i, e in enumerate(events) if e["event"] == "user_turn_stopped"]
    for n, i in enumerate(stops):
        stopped = [e for e in events[:i] if e["event"] == "vad_stopped"]
        if not stopped:
            continue
        end = stopped[-1]["t"] - VAD_STOP_SECS
        until = stops[n + 1] if n + 1 < len(stops) else len(events)
        row = {"said": events[i].get("text", "")[:48]}
        for name, event in COLUMNS:
            hit = next((e for e in events[i:until] if e["event"] == event), None)
            row[name] = round(hit["t"] - end, 2) if hit else None
        rows.append(row)
    return rows


EVENTS = ("vad_started", "vad_stopped", "transcript", "user_turn_stopped", "puck_sent", "ack_spoken", "bot_started",
          "bot_stopped", "interruption", "agent_text", "agent_end", "brain_start", "brain_done")


def start_line(events: list[dict]) -> str:
    """The call's start: from the page's own timings, and how old the voice process was when the call began."""
    page = next((e.get("start") for e in events if e["event"] == "page_devices" and e.get("start")), None)
    proc = next((e for e in events if e["event"] == "call_started"), None)
    if not page and not proc:
        return "start: not logged (a build from before 2026-12-09)"
    parts = []
    if page:
        if page.get("voice_ready_s") is not None:
            parts.append(f"voice ready {page['voice_ready_s']} s")
        for key, label in (("mic_s", "mic allowed"), ("modules_s", "call code loaded"), ("devices_s", "mic open")):
            if page.get(key) is not None:
                parts.append(f"{label} {page[key]} s")
        if page.get("listening_s") is not None:
            parts.append(f"listening {page['listening_s']} s after the click")
        if page.get("downloaded"):
            parts.append("downloaded first")
    ready = next((e for e in events if e["event"] == "client_ready"), None)
    if ready:
        parts.append(f"call start to live {ready['s']} s")
    if proc:
        age = proc.get("process_age_s")
        known = age is not None and page and page.get("listening_s") is not None
        state = ('already running' if age > page["listening_s"] + 1 else 'started for this call') if known else f"{age} s old"
        parts.append(f"voice process {state}"
                     + (f", models loaded in {proc['models_load_s']} s" if proc.get("models_load_s") is not None else ""))
    return "start: " + "; ".join(parts)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--all", action="store_true")
    p.add_argument("--events", action="store_true")
    a = p.parse_args()
    logs = Path(os.environ.get("CUE_HOME") or os.environ.get("AMC_HOME") or Path.home() / ".cue").expanduser() / "logs" / "voice"
    files = sorted(logs.glob("session-*.jsonl"))
    if not files:
        raise SystemExit(f"No call logs in {logs}")
    rows = []
    for f in files if a.all else files[-1:]:
        events = [json.loads(line) for line in f.read_text().splitlines() if line.strip()]
        print(f"\n{f.name}")
        print(start_line(events))
        if a.events:
            t0 = events[0]["t"] if events else 0
            for e in events:
                if e["event"] in EVENTS:
                    text = f"  {e['text']!r}" if e["event"] in ("transcript", "user_turn_stopped", "puck_sent") and e.get("text") else ""
                    line = f"  {e['line']!r}" if e.get("line") else ""
                    print(f"  {e['t'] - t0:8.2f}  {e['event']}{text}{line}")
        print(f"{'said':50s}" + "".join(f"{n:>11s}" for n, _ in COLUMNS))
        for r in turns(events):
            rows.append(r)
            print(f"{r['said']:50s}" + "".join(f"{'-' if r[n] is None else r[n]:>11}" for n, _ in COLUMNS))
    print(f"\n{'median':50s}" + "".join(
        f"{(round(statistics.median(v), 2) if (v := [r[n] for r in rows if r[n] is not None]) else '-'):>11}"
        for n, _ in COLUMNS))


if __name__ == "__main__":
    main()
