"""Follow-ups on real Puck replies: does the front model (front.py) answer from Puck's full written reply
when the reply has the answer, and go back to Puck (WORK) when it does not?

For each reply in the corpus (the same 20 as fidelity_eval.py):
1. Opus writes 4 follow-up questions the user might ask by voice after hearing the spoken version:
   2 answered in the written reply (with the expected answer), 2 not (newer or missing facts, or an action). Cached.
2. As in a call: groups of 3 replies share one front-model session that has the call so far and all 3
   written answers; their follow-ups are asked in turn in that session.
3. Opus judges each SAY answer against the written reply: correct, incomplete, or wrong.

  cd voice && .venv/bin/python evals/followup_eval.py --name r8-followups --spoken results/r7-fidelity-v3/fidelity.json
"""

import sys
from pathlib import Path as _P

sys.path.insert(0, str(_P(__file__).resolve().parent.parent))  # voice/: front.py, puck.py, brain.py

import argparse
import asyncio
import json
import re
import time
from pathlib import Path

from brain import ClaudeBackend
from fidelity_eval import ask, parse_json
from front import FRONT_PROMPT, FakePuck, FrontBrain, route_of

HERE = Path(__file__).parent

QUESTIONS_PROMPT = """The user asked their assistant, Puck, something on a voice call. Puck wrote a full reply in the \
chat, and the user heard only a short spoken version. Write 4 follow-up questions they might ask next by voice, \
short and natural, as speech recognition would give them: 2 whose answer IS in the written reply but not in \
the spoken version ("in_reply", with the expected answer taken from the reply), and 2 that the written reply \
does NOT answer: one asks for a fact the reply does not contain or for something newer, one asks Puck to do \
something ("needs_work", expected null). JSON only: \
{"followups": [{"q": "...", "kind": "in_reply|needs_work", "expected": "..."|null}]}"""

JUDGE_PROMPT = """You check a spoken answer to a follow-up question. You get the written replies Puck had (the \
only source of truth; the question is about the one marked "asked about"), what was said on the call, the \
question, and the answer. A claim counts as supported if a written reply or the call states it, and the answer \
does not move it from one topic to another. Say "correct" if it answers the question and everything in it \
is supported; "incomplete" if it is supported but leaves out part of what the reply says the question \
needs; "wrong" if any claim is unsupported or contradicts them, turns a "probably" into a fact, or says work is \
done or started when it is not; "declined" if it only says it does not know or will check. JSON only: \
{"verdict": "correct|incomplete|wrong|declined", "why": "..."}"""


async def main(a):
    data = json.loads(Path(a.spoken).read_text())
    items = data["items"]
    spoken = {r["i"]: r["spoken"] for r in data["rows"] if r["model"] == "sonnet"}
    out = HERE / "results" / a.name
    out.mkdir(parents=True, exist_ok=True)
    cache = out / "followups.json"
    fq = json.loads(cache.read_text()) if cache.exists() else {}
    sem = asyncio.Semaphore(a.parallel)

    async def gen(i, x):
        if str(i) not in fq:
            async with sem:
                t, _, _ = await ask("opus", QUESTIONS_PROMPT,
                                    f"He asked: {x['request']}\n\nWritten reply:\n{x['reply']}\n\nSpoken version:\n{spoken[i]}")
            fq[str(i)] = parse_json(t)["followups"]
        return fq[str(i)]

    await asyncio.gather(*(gen(i, x) for i, x in enumerate(items)))
    cache.write_text(json.dumps(fq, indent=1))

    # As in a live call: replies in groups of 3 share one front-model session with all 3 written answers
    # current, and their follow-ups are asked one after another in that session, interleaved.
    groups = [list(range(k, min(k + 3, len(items)))) for k in range(0, len(items), 3)]

    async def session(g):
        rows = []
        async with sem:
            fb = FrontBrain(FakePuck())
            fb.front = ClaudeBackend(a.model, FRONT_PROMPT)
            for i in g:
                fb._transcript += [f"User: {items[i]['request'][-300:]}", f"You: {spoken[i]}"]
                fb._written_n += 1
                fb._written.append({"id": fb._written_n, "at": "17:10", "request": items[i]["request"][-300:],
                                    "text": items[i]["reply"], "sent": False})
            asks = [(i, f) for k in range(4) for i in g for f in fq[str(i)][k:k + 1]]
            await fb.front._ensure()
            for i, f in asks:
                msg = fb._front_message(f["q"])
                t0, reply, first = time.monotonic(), "", None
                async for c in fb.front.reply(msg):
                    reply += c
                    if first is None and re.match(r"\s*[A-Za-z]+(?=[\s:.,])", reply):
                        first = time.monotonic() - t0
                route, said = route_of(reply)
                call = "\n".join(fb._transcript)
                fb._transcript += [f"User: {f['q']}"] + ([f"You: {said}"] if said else [])
                rows.append({"i": i, "q": f["q"], "kind": f["kind"], "expected": f.get("expected"), "route": route,
                             "said": said, "raw": reply.strip()[:300], "route_secs": round(first, 3) if first else None,
                             "prompt_chars": len(msg), "call": call})
            await fb.front._client.disconnect()
        for r in rows:
            r["verdict"] = None
            if r["route"] == "SAY":
                replies = "\n\n".join(f"<reply{' asked about' if i == r['i'] else ''}>\n{items[i]['reply']}\n</reply>" for i in g)
                async with sem:
                    v, _, _ = await ask("opus", JUDGE_PROMPT, f"Written replies:\n{replies}\n\nCall so far:\n{r['call']}"
                                        f"\n\nQuestion: {r['q']}\n\nAnswer: {r['said']}")
                r["verdict"] = parse_json(v)
        return rows

    rows = [r for rs in await asyncio.gather(*(session(g) for g in groups)) for r in rs]
    (out / "results.json").write_text(json.dumps(rows, indent=1))

    def v(r):
        return (r["verdict"] or {}).get("verdict")

    inr = [r for r in rows if r["kind"] == "in_reply"]
    nw = [r for r in rows if r["kind"] == "needs_work"]
    print(f"{len(rows)} follow-ups on {len(items)} replies ({a.model})")
    print(f"in the reply ({len(inr)}): answered correctly {sum(r['route'] == 'SAY' and v(r) == 'correct' for r in inr)}, "
          f"incomplete {sum(v(r) == 'incomplete' for r in inr)}, wrong {sum(v(r) == 'wrong' for r in inr)}, "
          f"declined {sum(v(r) == 'declined' for r in inr)}, sent to Puck {sum(r['route'] == 'PUCK' for r in inr)}")
    print(f"not in the reply ({len(nw)}): sent to Puck {sum(r['route'] == 'PUCK' for r in nw)}, "
          f"answered anyway {sum(r['route'] == 'SAY' for r in nw)} (wrong {sum(v(r) == 'wrong' for r in nw)}, "
          f"declined {sum(v(r) == 'declined' for r in nw)})")
    print(f"wrong answers in total: {sum(v(r) == 'wrong' for r in rows)}; routes other than SAY or WORK: "
          f"{sum(r['route'] not in ('SAY', 'PUCK') for r in rows)}")
    secs = sorted(r["route_secs"] for r in rows if r["route_secs"] is not None)
    print(f"time to the route word: median {secs[len(secs) // 2]} s, p90 {secs[int(len(secs) * 0.9)]} s; "
          f"message size: first {rows[0]['prompt_chars']} chars, later median "
          f"{sorted(r['prompt_chars'] for r in rows)[len(rows) // 2]} chars")
    for r in rows:
        bad = (r["kind"] == "in_reply" and not (r["route"] == "SAY" and v(r) == "correct")) or \
              (r["kind"] == "needs_work" and r["route"] != "PUCK")
        if bad:
            print(f"  #{r['i']} {r['kind']} -> {r['route']} {v(r) or ''}: {r['q']!r} -> {r['said'][:160]!r}"
                  + (f" ({r['verdict']['why'][:140]})" if r["verdict"] else ""))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--spoken", required=True)
    ap.add_argument("--model", default="sonnet")
    ap.add_argument("--parallel", type=int, default=4)
    asyncio.run(main(ap.parse_args()))
