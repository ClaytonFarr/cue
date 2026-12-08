"""A short greeting when the page connects, so the caller knows the call is live.

Fixed lines spoken by the local voice: no model call, so no added latency. A line is not used again
until RECENT other calls have passed (kept in logs/greetings.json). It is an ordinary utterance, so they
can talk over it like any reply.
"""

import json
import random
from pathlib import Path

LINES = [
    "Hey, what do you want to work on?",
    "Hi, what's on your mind?",
    "Hey, I'm here. Where should we start?",
    "Hi, what are we looking at today?",
    "Hey, what do you need?",
    "Hi, I'm listening. What's up?",
    "Hey, what should we tackle?",
    "Hi, what can I do for you?",
]
RECENT = 4  # a line is not used again within this many calls
STATE = Path(__file__).parent / "logs" / "greetings.json"


def pick(state: Path = STATE) -> str:
    try:
        recent = json.loads(state.read_text())
    except (OSError, ValueError):
        recent = []
    line = random.choice([l for l in LINES if l not in recent[-RECENT:]])
    state.parent.mkdir(exist_ok=True)
    state.write_text(json.dumps((recent + [line])[-RECENT:]))
    return line
