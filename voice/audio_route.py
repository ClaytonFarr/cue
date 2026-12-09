"""Guess whether the Mac's sound goes to headphones or to speakers, from macOS's audio devices.

The bot runs on the same Mac as the browser, so the system's default output device is (almost
always) where the bot's voice plays. `system_profiler SPAudioDataType` takes about 0.2 s.

  .venv/bin/python audio_route.py          # print the guess for this Mac now
"""

import json
import re
import subprocess

HEADPHONE = re.compile(
    r"airpods|headphone|earphone|earpods|earbud|\bbuds\b|beats|headset|quietcomfort|\bqc ?\d|"
    r"\bw[hf]-\d|jabra|shokz|aftershokz|sennheiser momentum|bose nc",
    re.I,
)
SPEAKER = re.compile(r"speaker|homepod|soundbar|display|monitor|\btv\b|pebble|sonos|jbl|ue boom|tesla|car\b", re.I)


def devices() -> list[dict]:
    out = subprocess.run(["system_profiler", "SPAudioDataType", "-json"], capture_output=True, text=True, timeout=5)
    return [it for g in json.loads(out.stdout)["SPAudioDataType"] for it in g.get("_items", [])]


def classify(items: list[dict]) -> tuple[str, str, str]:
    """Returns (route, confidence, reason). route is "headphones" or "speakers".
    When unsure it says speakers: a wrong "headphones" makes the bot hear itself, while a wrong
    "speakers" only means he cannot talk over it (the mic is shut while it speaks) and uses Stop instead."""
    out = next((d for d in items if d.get("coreaudio_default_audio_output_device") == "spaudio_yes"), None)
    mic = next((d for d in items if d.get("coreaudio_default_audio_input_device") == "spaudio_yes"), None)
    if out is None:
        return "speakers", "low", "no default output device found"
    name = out.get("_name", "")
    source = out.get("coreaudio_output_source", "")
    transport = out.get("coreaudio_device_transport", "").replace("coreaudio_device_type_", "")
    label = f"{name!r} ({transport})"
    if transport == "builtin" and (HEADPHONE.search(name) or HEADPHONE.search(source)):
        # The Mac's own jack ("External Headphones") is named for headphones whatever is plugged in: on a Mac Studio
        # it is often speakers (2026-12-09: Puck heard himself there). A wrong "speakers" costs only talking over him.
        return "speakers", "medium", f"output {label} is the Mac's jack, which may drive speakers"
    if HEADPHONE.search(name) or HEADPHONE.search(source):
        return "headphones", "high", f"output {label} is named like headphones"
    if SPEAKER.search(name) or transport in ("builtin", "displayport", "hdmi", "airplay"):
        return "speakers", "high", f"output {label} is speakers"
    if transport == "usb" and mic is not None and mic.get("_name") == name:
        # One USB device that is both mic and output: a headset, or a mic with a headphone jack.
        return "headphones", "medium", f"output {label} is the same USB device as the mic"
    return "speakers", "low", f"output {label} is unknown, so assuming speakers"


def detect() -> dict:
    """The guess, plus the default output and mic names for the session log."""
    try:
        items = devices()
        route, confidence, reason = classify(items)
        name = lambda key: next((d.get("_name") for d in items if d.get(key) == "spaudio_yes"), None)
        return {"detected": route, "confidence": confidence, "reason": reason,
                "output": name("coreaudio_default_audio_output_device"), "mic": name("coreaudio_default_audio_input_device")}
    except Exception as e:  # never block a call on this
        return {"detected": "speakers", "confidence": "low", "reason": f"detection failed: {e}", "output": None, "mic": None}


if __name__ == "__main__":
    print(detect())
