"""Local call events only. No model, thread, recording or dispatch capability."""
import asyncio


class CoordinatorCall:
    # A breath inside an unfinished Smart Turn is not a break. After a turn,
    # allow the same pause between spoken phrases as the Mac call controls.
    PAUSE = 0.9

    def __init__(self, send):
        self.send = send
        self.state = "connecting"
        self.turn = self.vad = self.bot = False
        self.completed_turn = False
        self.epoch = 0
        self.turn_id = 0
        self._revision = 0
        self.speech_revision = None
        self.timer = None

    @property
    def revision(self):
        return self._revision

    @revision.setter
    def revision(self, value):
        self._revision = value
        self._change()  # invalidate any quiet window granted to the old evidence

    def _change(self):
        self.epoch += 1
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.state in ("connecting", "ended"):
            return
        self.state = "hearing" if self.turn or self.vad else "speaking" if self.bot else "listening"
        self.send({"type": "cue-state", "state": self.state, "epoch": self.epoch, "revision": self.revision})
        if self.state == "listening":
            self.timer = asyncio.get_running_loop().call_later(self.PAUSE, self._quiet)

    def _quiet(self):
        self.timer = None
        # Startup silence allows a reply to typed discussion, not an interruption.
        self.send({"type": "cue-quiet" if self.completed_turn else "cue-idle", "epoch": self.epoch, "revision": self.revision})

    def ready(self):
        if self.state == "connecting":
            self.state = "listening"
            self._change()

    def event(self, name, data):
        if self.state == "ended":
            return
        if name in ("vad_started", "vad_stopped"):
            self.vad = name == "vad_started"
            # Turn confirmation can wait for recognition while talking over playback.
            if self.vad and not self.turn:
                self.speech_revision = self.revision
        elif name in ("bot_started", "bot_stopped"):
            self.bot = name == "bot_started"
            if not self.bot:
                self.completed_turn = True
        elif name == "interruption":
            self.bot = False
        elif name == "user_turn_started":
            if self.turn:
                return
            self.turn = True
            self.turn_id += 1
            if self.speech_revision is None:
                self.speech_revision = self.revision
            self.send({"type": "cue-start", "turn": self.turn_id, "revision": self.speech_revision})
        elif name == "user_turn_stopped":
            if not self.turn:
                return
            self.turn = False
            self.completed_turn = True
            if self.speech_revision == self.revision:
                self.send({"type": "cue-transcript", "turn": self.turn_id, "text": data.get("text") or "", "revision": self.revision})
            self.speech_revision = None
        else:
            return
        self._change()

    def take(self, data):
        # The page may have spent time awaiting the coordinator. Recheck the
        # original quiet window here before allowing a single playback.
        if not isinstance(data, dict) or data.get("revision") != self.revision or type(data.get("epoch")) is not int:
            return None
        text = data.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            return None
        accepted = self.state == "listening" and not self.timer and data["epoch"] == self.epoch
        self.send({"type": "cue-playback", "epoch": data["epoch"], "revision": self.revision, "accepted": accepted})
        if not accepted:
            return None
        self.bot = True
        self._change()
        return text

    def close(self):
        self.state = "ended"
        self._change()
