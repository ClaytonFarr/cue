"""Where each turn of a real call spent its time, from the call's session log (~/.cue/logs/voice/session-*.jsonl).

For each turn, seconds from the end of speech (Silero's stop, minus its 0.2 s wait) to: the end of the turn (Smart
Turn), the chat receiving it, the agent's first text, the end of its answer, the condenser's first words (long
answers only) and the first spoken audio. Logs from before 2026-12-09 have only the turn, the chat and the audio.

  python3 voice/evals/call_timings.py                 # the newest call
  python3 voice/evals/call_timings.py --all           # the last five calls
  AMC_HOME=~/.cue-test python3 voice/evals/call_timings.py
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


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--all", action="store_true")
    a = p.parse_args()
    logs = Path(os.environ.get("AMC_HOME", Path.home() / ".cue")).expanduser() / "logs" / "voice"
    files = sorted(logs.glob("session-*.jsonl"))
    if not files:
        raise SystemExit(f"No call logs in {logs}")
    rows = []
    for f in files if a.all else files[-1:]:
        events = [json.loads(line) for line in f.read_text().splitlines() if line.strip()]
        print(f"\n{f.name}")
        print(f"{'said':50s}" + "".join(f"{n:>11s}" for n, _ in COLUMNS))
        for r in turns(events):
            rows.append(r)
            print(f"{r['said']:50s}" + "".join(f"{'-' if r[n] is None else r[n]:>11}" for n, _ in COLUMNS))
    print(f"\n{'median':50s}" + "".join(
        f"{(round(statistics.median(v), 2) if (v := [r[n] for r in rows if r[n] is not None]) else '-'):>11}"
        for n, _ in COLUMNS))


if __name__ == "__main__":
    main()
