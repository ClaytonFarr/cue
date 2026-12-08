"""How much of Puck's written answer survives condensing for speech (puck.py, condensed mode).

For each real Puck reply in a corpus (JSON list of {request, reply}):
1. Opus lists what the reply tells the user: answer, facts, names, numbers, thread references, questions
   to them, decisions, warnings; each marked essential (needed to answer or act) or detail. Cached.
2. Each condensing model (Haiku, Sonnet, Opus) speaks it with CONDENSE_PROMPT, on a fresh session.
   Time to first token and to the end are measured from the query (connecting is not counted).
3. Opus judges each spoken version against the list: kept, missing, or wrong, plus claims it added.

  cd voice && .venv/bin/python evals/fidelity_eval.py --corpus ../.amp/in/data/fid_corpus.json --name r7-fidelity -n 20
"""

import sys
from pathlib import Path as _P

sys.path.insert(0, str(_P(__file__).resolve().parent.parent))  # voice/: front.py, puck.py, brain.py

import argparse
import asyncio
import json
import random
import re
import time
from pathlib import Path

from brain import ClaudeBackend
from puck import CONDENSE_PROMPT, condense_message

HERE = Path(__file__).parent

LIST_PROMPT = """You read a reply that the user's assistant, Puck, wrote in a chat. It will be spoken to them \
on a voice call. List every item of information it gives them, as JSON only: \
{"items": [{"kind": "answer|fact|name|number|thread|question|decision|warning", "text": "...", "essential": true}]}. \
"thread": a reference to a thread or chat by title. "question": a question or choice put to the user. \
"essential": true when they need it to get the answer to what they asked or to act next (the direct answer, \
questions to them, decisions they must make, warnings, and numbers that are the answer); false for supporting detail \
they could read later. Keep each item short and self-contained."""

JUDGE_PROMPT = """You check a spoken version of a written reply. You get the written reply, a numbered list of \
its items, and the spoken version. For each item, say whether the spoken version keeps it (the same meaning; \
a thread may be named by its title; numbers may be rounded only if the reply says "about"), leaves it out, \
or gets it wrong. Then list every claim in the spoken version that the written reply does not support. \
Answer JSON only: {"items": ["kept|missing|wrong", ...], "added": ["..."]}"""

THIRD_PERSON = re.compile(r"\b(Puck (is|was|will|has|found|says|said|thinks)|the backend|another agent)\b", re.I)


async def ask(model: str, system: str, msg: str) -> tuple[str, float | None, float]:
    b = ClaudeBackend(model, system)
    await b._ensure()
    t0 = time.monotonic()
    first, out = None, ""
    async for chunk in b.reply(msg):
        if first is None:
            first = time.monotonic() - t0
        out += chunk
    total = time.monotonic() - t0
    await b._client.disconnect()
    return out.strip(), first, total


def parse_json(s: str) -> dict:
    return json.loads(s[s.index("{"): s.rindex("}") + 1])


async def main(a):
    corpus = json.loads(Path(a.corpus).read_text())
    corpus.sort(key=lambda x: len(x["reply"]))
    random.seed(1)
    # Spread over lengths: every k-th reply by length, plus the replies from voice-test chats.
    voice = [x for x in corpus if "0b9914" not in x["thread"]]
    rest = [x for x in corpus if x not in voice]
    step = max(1, len(rest) // max(1, a.n - len(voice)))
    items = voice + rest[::step][: a.n - len(voice)]
    out = HERE / "results" / a.name
    out.mkdir(parents=True, exist_ok=True)
    cache = out / "lists.json"
    lists = json.loads(cache.read_text()) if cache.exists() else {}
    sem = asyncio.Semaphore(a.parallel)

    async def listing(i, x):
        key = str(i)
        if key not in lists:
            async with sem:
                text, _, _ = await ask("opus", LIST_PROMPT, f"The user asked: {x['request']}\n\nPuck's reply:\n{x['reply']}")
            lists[key] = parse_json(text)["items"]
        return lists[key]

    checklists = await asyncio.gather(*(listing(i, x) for i, x in enumerate(items)))
    cache.write_text(json.dumps(lists, indent=1))

    async def one(model, i, x):
        async with sem:
            spoken, first, total = await ask(model, CONDENSE_PROMPT, condense_message(x["request"], x["reply"]))
        lst = checklists[i]
        numbered = "\n".join(f"{k + 1}. [{it['kind']}] {it['text']}" for k, it in enumerate(lst))
        async with sem:
            verdict, _, _ = await ask("opus", JUDGE_PROMPT, f"Written reply:\n{x['reply']}\n\nItems:\n{numbered}\n\nSpoken version:\n{spoken}")
        v = parse_json(verdict)
        marks = (v.get("items") or []) + ["missing"] * (len(lst) - len(v.get("items") or []))
        return {"model": model, "i": i, "reply_chars": len(x["reply"]), "spoken": spoken, "spoken_chars": len(spoken),
                "first_token": round(first or 0, 3), "total": round(total, 3),
                "items": [{**it, "mark": m} for it, m in zip(lst, marks)], "added": v.get("added", []),
                "third_person": bool(THIRD_PERSON.search(spoken))}

    rows = []
    for model in a.models.split(","):
        rows += await asyncio.gather(*(one(model, i, x) for i, x in enumerate(items)))
    (out / "fidelity.json").write_text(json.dumps({"items": items, "rows": rows}, indent=1))

    def rate(rs, pred):
        its = [it for r in rs for it in r["items"] if pred(it)]
        return f"{sum(it['mark'] == 'kept' for it in its)}/{len(its)}" if its else "-"

    print(f"{len(items)} replies, {sum(len(c) for c in checklists)} items "
          f"({sum(it['essential'] for c in checklists for it in c)} essential)")
    print("| model | essential kept | all kept | numbers | threads | questions | names | wrong | added claims | 3rd person | first token median | total median | spoken chars median |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for model in a.models.split(","):
        rs = [r for r in rows if r["model"] == model]
        med = lambda k: sorted(r[k] for r in rs)[len(rs) // 2]
        wrong = sum(it["mark"] == "wrong" for r in rs for it in r["items"])
        print(f"| {model} | {rate(rs, lambda it: it['essential'])} | {rate(rs, lambda it: True)} "
              f"| {rate(rs, lambda it: it['kind'] == 'number')} | {rate(rs, lambda it: it['kind'] == 'thread')} "
              f"| {rate(rs, lambda it: it['kind'] == 'question')} | {rate(rs, lambda it: it['kind'] == 'name')} "
              f"| {wrong} | {sum(len(r['added']) for r in rs)} | {sum(r['third_person'] for r in rs)} "
              f"| {med('first_token')} s | {med('total')} s | {med('spoken_chars')} |")
    for r in rows:
        for it in r["items"]:
            if it["essential"] and it["mark"] != "kept":
                print(f"  {r['model']} #{r['i']} {it['mark']}: [{it['kind']}] {it['text']}")
        for c in r["added"]:
            print(f"  {r['model']} #{r['i']} added: {c}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("-n", type=int, default=20)
    ap.add_argument("--models", default="haiku,sonnet,opus")
    ap.add_argument("--parallel", type=int, default=4)
    asyncio.run(main(ap.parse_args()))
