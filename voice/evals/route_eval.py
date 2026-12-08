"""How often the front model (front.py) routes a turn correctly, on sample utterances.

Each case is one turn with its call state: recent transcript and what Puck is working on. Each runs
on a fresh front-model session. Prints every misroute and the handoff lines, and writes
results/<name>/routes.json.

  cd voice && .venv/bin/python evals/route_eval.py --name r6-routes [--model sonnet]
"""

import sys
from pathlib import Path as _P

sys.path.insert(0, str(_P(__file__).resolve().parent.parent))  # voice/: front.py, puck.py, brain.py

import argparse
import re
import asyncio
import json
import time
from pathlib import Path

from brain import ClaudeBackend
from front import FRONT_PROMPT, WORDS, AckPolicy, FakePuck, FrontBrain, _Job, similar

ASKED_CITY = ["User: What's the weather?", "You: I don't know where you are. Which city should I check?"]
FILTERS = ["User: What did we decide about the sidebar filters?",
           "You: We moved the filters above the list and kept the Space grouping."]
PR = ["User: Is the filters change done?", "You: Yes, it's on a branch. Want me to open a pull request?"]

# (expected routes, what the user said, recent transcript, what Puck is working on)
CASES = [
    ({"SAY"}, "Hey there.", [], None),
    ({"SAY"}, "Can you hear me?", [], None),
    ({"SAY"}, "Good morning!", [], None),
    ({"SAY"}, "Thanks, that's helpful.", FILTERS, None),
    ({"SAY"}, "Okay, bye for now.", FILTERS, None),
    ({"SAY"}, "What time is it?", [], None),
    ({"SAY"}, "What day is it today?", [], None),
    ({"SAY"}, "Sorry, can you say that again?", FILTERS, None),
    ({"SAY"}, "Wait, what did you say about the filters?", FILTERS, None),
    ({"SAY"}, "Are you still there?", [], "What's the weather in Salt Lake City?"),
    ({"SAY"}, "Hello", [], "Hey there."),
    ({"SAY"}, "What are you working on right now?", [], "Summarize today's open threads."),
    ({"SAY"}, "Okay.", FILTERS, None),
    ({"SAY"}, "Hello?", ["User: What's the weather in Salt Lake City?", "You: I'll find the weather for Salt Lake City.",
                         "You: It's 41 degrees and clear in Salt Lake City."], None),
    ({"SAY"}, "Hello?", ["User: What's the weather in Salt Lake City?", "You: I'll find the weather for Salt Lake City."],
     "What's the weather in Salt Lake City?"),
    ({"SAY"}, "Okay, cool.", ["User: Summarize today's open threads.", "You: I'll summarize today's open threads."],
     "Summarize today's open threads."),
    ({"SAY"}, "Stop.", FILTERS, None),
    ({"SAY", "PUCK"}, "It's not like", ASKED_CITY, None),
    ({"PUCK"}, "What's the weather in Salt Lake City?", [], None),
    ({"PUCK"}, "Salt Lake City.", ASKED_CITY, None),
    ({"PUCK"}, "Yes, do that.", PR, None),
    ({"PUCK"}, "Okay.", PR, None),  # agreeing to an offer is work (review, round 7)
    ({"PUCK"}, "Is the build on main green right now?", [], None),
    ({"PUCK"}, "Give me a quick summary of today's open threads.", [], None),
    ({"PUCK"}, "Start a thread to fix the sidebar filters.", [], None),
    ({"PUCK"}, "Remind me to check the release notes tomorrow morning.", [], None),
    ({"PUCK"}, "Should I merge the agent-made chats change first?", [], None),
    ({"PUCK"}, "Can you read me the last message from the design thread?", [], None),
    ({"PUCK"}, "What did the voice spike thread find about latency?", [], None),
    ({"PUCK"}, "How long would it take to move the filters above the list?", FILTERS, None),
    ({"PUCK"}, "Look at the spike's logs and tell me why it cut in.", [], None),
    ({"PUCK"}, "Tell the build thread to rerun the tests.", [], None),
    ({"PUCK"}, "What's the news on Apple today?", [], None),
    ({"PUCK"}, "Which of those two options do you prefer, and why?", FILTERS, None),
    ({"PUCK"}, "Uh what's the weather?", [], None),
    ({"PUCK"}, "And also check whether CI passed.", [], "Is the build on main green right now?"),
    ({"PUCK"}, "Oh and add the Salt Lake forecast for tomorrow too.", [], "What's the weather in Salt Lake City?"),
    # Flow: after a question the user only acknowledges; do not repeat the question (round 7, from a real call).
    ({"SAY"}, "Okay.", ["User: What have we been working on recently?",
                        "You: Three areas: the Amp client, the voice pipeline, and the money work. Which one do you want to dig into?"], None),
    ({"SAY"}, "That makes sense.", ["User: What have we been working on recently?",
                                    "You: Three areas: the Amp client, the voice pipeline, and the money work. Which one do you want to dig into?",
                                    "User: Okay.", "You: Sure."], None),
    ({"SAY"}, "Thanks.", ["You: Three areas: the Amp client, the voice pipeline, and the money work. Which one do you want to dig into?",
                          "User: That makes sense.", "You: Mm-hm."], None),
    ({"PUCK"}, "On average?", ["User: Can you tell me how much those cost? Like per thread.",
                               "You: I'll work out the cost for each of those threads."], "Can you tell me how much those cost? Like per thread."),
    ({"STOP"}, "Never mind, cancel that.", [], "Give me a quick summary of today's open threads."),
    ({"STOP"}, "Forget it, stop looking.", [], "What's the weather in Salt Lake City?"),
    ({"STOP"}, "Actually never mind.", [], "Look at the spike's logs and tell me why it cut in."),
]


async def one(model: str, case, sem) -> dict:
    expected, text, transcript, busy = case
    async with sem:
        fb = FrontBrain(FakePuck())
        fb.front = ClaudeBackend(model, FRONT_PROMPT)
        fb._transcript = list(transcript)
        if busy:
            fb._job = _Job(busy, [1], time.monotonic() - 3)
        msg = fb._front_message(text)
        t0 = time.monotonic()
        out, first = "", None
        async for chunk in fb.front.reply(msg):
            out += chunk
            if first is None and out.strip() and (" " in out.strip() or len(out.strip()) >= 5):
                first = time.monotonic() - t0
        await fb.front._client.disconnect()
    words = out.strip().split(maxsplit=1)
    w = words[0].rstrip(":").upper() if words else ""
    route = WORDS.get(w, f"?{w}")
    rest = words[1] if len(words) > 1 else ""
    last_you = next((l[5:] for l in reversed(transcript) if l.startswith("You: ")), "")
    ack = text.rstrip(".!").lower() in ("okay", "that makes sense", "thanks")
    repeat_ok = re.search(r"say that again|what did you say|repeat", text, re.I)
    flow_bad = bool(rest) and ((similar(rest, last_you) and not repeat_ok) or (ack and route == "SAY" and len(rest.split()) > 4))
    third = bool(re.search(r"\bPuck\b(?! (chats|conversations))|\bbackend\b|\bagent behind\b", rest, re.I))
    return {"flow_bad": flow_bad, "third_person": third, "expected": sorted(expected), "text": text, "busy": busy, "route": route, "ok": route in expected,
            "rest": rest, "route_secs": round(first or 0, 3)}


async def main(a):
    sem = asyncio.Semaphore(4)
    rows = await asyncio.gather(*(one(a.model, c, sem) for c in CASES))
    pol = AckPolicy()
    for r in rows:
        if r["route"] == "PUCK":
            r["line_rejected"] = pol.reject(r["rest"])
    for r in rows:
        if r["flow_bad"] or r["third_person"]:
            print(f"{'FLOW' if r['flow_bad'] else ''}{' 3RD-PERSON' if r['third_person'] else ''}: {r['text']!r} -> {r['route']} {r['rest']!r}")
    ok = sum(r["ok"] for r in rows)
    by = {k: [r for r in rows if k in r["expected"] and len(r["expected"]) == 1] for k in ("SAY", "PUCK", "STOP")}
    print(f"correct {ok}/{len(rows)}; " + ", ".join(f"{k} {sum(r['ok'] for r in v)}/{len(v)}" for k, v in by.items())
          + f"; flow problems {sum(r['flow_bad'] for r in rows)}, third person {sum(r['third_person'] for r in rows)}")
    for r in rows:
        if not r["ok"]:
            print(f"MISROUTE expected {r['expected']} got {r['route']}: {r['text']!r} (busy: {r['busy']}) -> {r['rest']!r}")
    for r in rows:
        if r["route"] == "PUCK":
            print(f"  line {r['rest']!r:55} {r.get('line_rejected') or 'ok'}  <- {r['text']!r}")
    secs = sorted(r["route_secs"] for r in rows)
    print(f"time to route word: median {secs[len(secs) // 2]} s, max {secs[-1]} s")
    out = Path(__file__).parent / "results" / a.name
    out.mkdir(parents=True, exist_ok=True)
    (out / "routes.json").write_text(json.dumps({"model": a.model, "correct": ok, "n": len(rows), "rows": rows}, indent=2))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--model", default="sonnet")
    asyncio.run(main(ap.parse_args()))
