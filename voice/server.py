"""Shared local speech process (docs/voice-input-design.md).

Runs as its own launchd job, started on demand by server/voice.ts. HTTP listens on 127.0.0.1;
WebRTC also opens interface-bound UDP and mDNS sockets. The helper forwards signalling and typed input:

  POST  /offer   SDP offer -> answer (one pipeline per call)     PATCH /offer   trickle ICE candidates
  GET   /health  passive status and memory counters
  POST  /warm    explicit recording/set-up keepalive
  POST  /transcribe  bounded PCM WAV -> {text, ms}
  POST  /typed   authenticated typed input/attachments -> acknowledgement from the same chat bridge

It exits by itself (code 0, so launchd does not restart it) WARM_SECS (10 minutes) after the last call or dictation,
or PREWARM_SECS (3 minutes) after a start that no call or dictation used,
which frees all its memory (about 2 GB); the next use starts it again (seconds to load). Warm, offer and ICE hold it for
HOLD_SECS; a call holds it while it runs and a dictation while it transcribes. Health never extends its life.
Each call's log and recording stay for the last KEEP_CALLS calls only.

The audio itself goes peer to peer between the page and this process. Call state, the live transcript and
mode changes travel as RTVI messages on the WebRTC data channel:
  to the page:   {"type": "voice-state", ...}  {"type": "voice-line", "who": "you"|"puck", "text": ...}
  from the page: client-message "set-mode" {"mode": "condensed"|"verbatim"}

Parakeet, Smart Turn and Kokoro run here. The selected chat's normal agent answers; an optional
locally enabled renderer condenses its written response for speech, without a separate conversation.
"""

import argparse
import asyncio
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def skip_torch():
    """Nothing here needs PyTorch, but spaCy (through misaki, Kokoro's phonemizer) finds spacy-curated-transformers by
    its entry points and imports torch and transformers, about 1.5 s of every start. Blocked before anything imports."""
    import catalogue
    import importlib.metadata as md

    sys.modules["torch"] = None  # an `import torch` raises ImportError; thinc and pipecat then run without it
    catalogue.AVAILABLE_ENTRY_POINTS = md.EntryPoints(
        e for e in catalogue.AVAILABLE_ENTRY_POINTS if not e.value.startswith("spacy_curated_transformers"))


skip_torch()

from aiohttp import web
from loguru import logger

from pipecat.frames.frames import InterruptionFrame, TTSSpeakFrame
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.frameworks.rtvi.frames import RTVIServerMessageFrame
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection
from pipecat.transports.smallwebrtc.request_handler import (
    IceCandidate,
    SmallWebRTCPatchRequest,
    SmallWebRTCRequest,
    SmallWebRTCRequestHandler,
)
from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport
from pipecat.workers.runner import WorkerRunner

import greeting
from audio_route import detect as detect_route
from coordinator_call import CoordinatorCall
from front import FrontBrain
from pipeline import Config, Recorder, Tap, build
from puck import PuckBackend
from speech_models import call_voice

# AMC_* names: an older helper (until its new build goes live) starts this code with the names from before the rename.
HOME = Path(os.environ.get("CUE_HOME") or os.environ.get("AMC_HOME") or Path.home() / ".cue")
LOG_DIR = HOME / "logs" / "voice"
STATE = HOME / "state" / "voice-greetings.json"
HOLD_SECS = max(1.0, float(os.environ.get("CUE_VOICE_HOLD_SECS", 5)))
# After a call or a dictation the models stay loaded this long, so the next one starts at once (about 2 GB meanwhile).
WARM_SECS = max(1.0, float(os.environ.get("CUE_VOICE_WARM_SECS", 600)))
# A start with no call or dictation (Home opening, the pointer on Talk) keeps them this long only (2026-12-09: Clayton
# saw the engine still running long after his call; every visit to Home kept about 2 GB for 10 minutes).
PREWARM_SECS = min(WARM_SECS, max(1.0, float(os.environ.get("CUE_VOICE_PREWARM_SECS", 180))))
KEEP_CALLS = int(os.environ.get("CUE_VOICE_KEEP_CALLS", 5))
loaded = False
STARTED = time.monotonic()  # this process's start, for the call log's start timings
LOAD_SECS = None  # how long the models took to load


def prune_logs(keep: int = KEEP_CALLS):
    """Keeps the session log and recording of the newest `keep` calls (one file stem per call) and removes the rest."""
    if not LOG_DIR.exists():
        return
    stems = sorted({p.stem for p in LOG_DIR.glob("session-*") if p.suffix in (".jsonl", ".wav")}, reverse=True)
    for stem in stems[keep:]:
        for suffix in (".jsonl", ".wav"):
            (LOG_DIR / f"{stem}{suffix}").unlink(missing_ok=True)


def free_cache():
    """Release cached buffers after a call; the process also caps MLX's cache at zero."""
    try:
        import mlx.core as mx

        mx.clear_cache()
    except Exception as e:  # an older MLX without clear_cache: the idle exit frees it anyway
        logger.warning(f"could not clear the MLX cache: {e}")


def preload():
    """Load the speech models once, before the first call. Parakeet and Kokoro load at the same time, each on its own
    MLX thread; the warm-up passes leave MLX's cache full, so it is cleared."""
    global loaded, LOAD_SECS
    import stt_parakeet
    import tts_kokoro_mlx
    import mlx.core as mx

    mx.set_cache_limit(0)
    t = time.monotonic()
    with ThreadPoolExecutor(2) as pool:
        for f in [pool.submit(stt_parakeet.shared), pool.submit(tts_kokoro_mlx.shared)]:
            f.result()
    free_cache()
    loaded = True
    LOAD_SECS = round(time.monotonic() - t, 2)
    logger.info(f"models loaded in {LOAD_SECS:.1f} s")


class Call:
    """One call: its pipeline, Puck bridge and session log."""

    def __init__(self, conn: SmallWebRTCConnection, data: dict, bridge: str):
        self.conn = conn
        self.data = data or {}
        self.bridge = bridge
        self.worker: PipelineWorker | None = None
        self.state = "connecting"
        self.thread: str | None = None
        self.coordinator = CoordinatorCall(self.send) if self.data.get("kind") == "coordinator" else None
        if self.coordinator:
            return  # Local dictation only: no call recordings, transcript logs or agent bridge.
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        prune_logs(KEEP_CALLS - 1)  # this call makes the last one
        self.log_path = LOG_DIR / f"session-{time.strftime('%Y%m%d-%H%M%S')}.jsonl"
        self._log = open(self.log_path, "a")

    def event(self, name: str, data: dict):
        if self.coordinator:
            return self.coordinator.event(name, data)
        if self._log.closed:  # a task that outlived the call
            return
        self._log.write(json.dumps({"t": time.time(), "event": name, **data}) + "\n")
        self._log.flush()
        line = None
        if name == "user_turn_stopped" and data.get("text"):
            line = ("you", data["text"])
        elif name in ("brain_start", "brain_done") and data.get("text") and not data.get("cancelled"):
            line = ("puck", data["text"])
        elif name == "ack_spoken":
            line = ("puck", data["line"])
        elif name == "greeting":
            line = ("puck", data["text"])
        if line:
            self.send({"type": "voice-line", "who": line[0], "text": line[1], "at": time.time()})
        if name in ("puck_sent",):
            self.set_state("working")
        elif name == "puck_error":
            self.state = "error"
            self.send({"type": "voice-error", "error": data.get("error") or "The call failed"})
        elif name in ("puck_done", "puck_cancelled"):
            self.set_state("listening")

    def send(self, data: dict):
        if self.worker:
            asyncio.get_running_loop().create_task(self.worker.queue_frames([RTVIServerMessageFrame(data=data)]))

    def set_state(self, state: str):
        self.state = state
        self.send(self.status())

    def status(self) -> dict:
        return {
            "type": "voice-state", "state": self.state, "mode": self.backend.mode, "route": self.cfg.route,
            "thread": self.thread,
        }

    async def run(self):
        begun = time.monotonic()
        route = self.data.get("route") or "auto"
        d = detect_route()  # synchronous: the transport's hang-up handlers exist only once it is built below
        if route == "auto":
            route = "headphones" if d["detected"] == "headphones" else "speakers"
        self.cfg = Config(route=route, voice=call_voice(self.data.get("voice")))
        # How old the voice process is: a call that started it waited for its start (voice/evals/call_timings.py).
        self.event("call_started", {"process_age_s": round(time.monotonic() - STARTED, 2), "models_load_s": LOAD_SECS})
        self.event("audio_route", {"route": route, **d, "asked": self.data.get("route"), "output_label": self.data.get("output")})
        if self.coordinator:
            self.brain = Tap()
        else:
            self.backend = PuckBackend(self.bridge, mode=self.data.get("mode") or "verbatim",
                                       thread=self.data.get("thread") or None, on_thread=self._on_thread,
                                       kind=self.data.get("kind") or "puck", title=self.data.get("title") or "",
                                       new_chat=self.data.get("newChat"), on_event=self.event,
                                       opening=self.data.get("opening"), deck=self.data.get("deck"))
            self.brain = FrontBrain(self.backend, on_event=self.event)
        transport = SmallWebRTCTransport(webrtc_connection=self.conn,
                                         params=TransportParams(audio_in_enabled=True, audio_out_enabled=True))
        rec = None if self.coordinator else Recorder()
        pipeline, user_agg = build(transport, self.cfg, self.brain, self.event, rec)

        if self.coordinator:
            @user_agg.event_handler("on_user_turn_started")
            async def _started(agg, strategy):
                self.event("user_turn_started", {})

        @user_agg.event_handler("on_user_turn_stopped")
        async def _stopped(agg, strategy, message):
            self.event("user_turn_stopped", {"text": getattr(message, "content", "")})

        self.worker = PipelineWorker(pipeline, params=PipelineParams(enable_metrics=True), idle_timeout_secs=None)
        runner = WorkerRunner(handle_sigint=False)

        @self.worker.rtvi.event_handler("on_client_ready")
        async def _ready(rtvi):
            self.event("client_ready", {"s": round(time.monotonic() - begun, 2)})  # from the call's start to live
            self.state = "listening"
            if self.coordinator:
                return self.coordinator.ready()
            frames = [RTVIServerMessageFrame(data=self.status())]
            opening = self.data.get("opening")
            if isinstance(opening, str) and opening.strip():
                # Cue's line about what is on deck (Talk on Home): spoken at once, never sent as a turn.
                line = opening.strip()[:600]
                self.event("greeting", {"text": line})
                frames.append(TTSSpeakFrame(line, append_to_context=False))
            elif self.data.get("greet", False):
                line = "Listening."
                self.event("greeting", {"text": line})
                frames.append(TTSSpeakFrame(line, append_to_context=False))
                self.brain.greeted(line)
            await self.worker.queue_frames(frames)
            self.brain.warm()  # connect only; first spoken request creates a new chat

        @self.worker.rtvi.event_handler("on_client_message")
        async def _message(rtvi, msg):
            if self.coordinator:
                if msg.type == "cue-focus":
                    revision = (msg.data or {}).get("revision")
                    if isinstance(revision, int) and revision > self.coordinator.revision:
                        self.coordinator.revision = revision
                        if self.coordinator.bot:
                            await self.worker.queue_frames([InterruptionFrame()])
                elif msg.type == "cue-speak":
                    line = self.coordinator.take(msg.data)
                    if line:
                        # Coordinator offers contain only the destination. Apply the
                        # local voice only after accepting this playback window.
                        self.cfg.voice = call_voice(msg.data.get("voice"))
                        await self.worker.queue_frames([TTSSpeakFrame(line, append_to_context=False)])
                return
            if msg.type == "typed-message":
                data = msg.data or {}
                request_id = data.get("requestId")
                try:
                    result = await self.backend.submit_typed(request_id, data.get("text", ""), data.get("attachments"))
                    self.send({**result, "type": "voice-typed-result"})
                except Exception as error:
                    self.send({"type": "voice-typed-result", "requestId": request_id,
                               "thread": self.thread, "error": str(error)})
                return
            if msg.type in ("devices", "diag"):
                self.event(f"page_{msg.type}", msg.data or {})
            if msg.type == "set-mode" and (msg.data or {}).get("mode") in ("condensed", "verbatim"):
                await self.backend.set_mode(msg.data["mode"])
                self.event("puck_mode", {"mode": self.backend.mode})
                self.send(self.status())

        @transport.event_handler("on_client_disconnected")
        async def _gone(transport, client):
            self.state = "ended"
            if self.coordinator:
                self.coordinator.close()
            await runner.cancel()

        await runner.add_workers(self.worker)
        if not self.coordinator:
            logger.info(f"call: route {route}, mode {self.backend.mode}; log {self.log_path}")
        try:
            await runner.run()
        finally:
            self.state = "ended"
            if self.coordinator:
                self.coordinator.close()
                free_cache()
            else:
                try:
                    await self.brain.close()  # end audio, never cancel ordinary chat work
                    rec.write(self.log_path.with_suffix(".wav"))
                    self.event("call_ended", {})
                finally:
                    self._log.close()
                    free_cache()

    def _on_thread(self, thread: str):
        self.thread = thread
        self.event("puck_thread", {"thread": thread})
        self.send(self.status())


def current_process_memory() -> dict:
    """Cheap current macOS task counters in bytes; null means unavailable.

    TASK_VM_INFO revision 1 layout from mach/task_info.h, through phys_footprint.
    Request only that revision rather than depending on newer OS struct fields.
    """
    values = {"rss_current_bytes": None, "physical_footprint_bytes": None}
    if sys.platform != "darwin":
        return values
    import ctypes as ct

    class TaskVMInfo(ct.Structure):
        _fields_ = [("virtual_size", ct.c_uint64), ("region_count", ct.c_int32),
                    ("page_size", ct.c_int32)] + [(name, ct.c_uint64) for name in (
                        "resident_size", "resident_size_peak", "device", "device_peak",
                        "internal", "internal_peak", "external", "external_peak", "reusable",
                        "reusable_peak", "purgeable_volatile_pmap", "purgeable_volatile_resident",
                        "purgeable_volatile_virtual", "compressed", "compressed_peak",
                        "compressed_lifetime", "phys_footprint")]

    try:
        lib = ct.CDLL("/usr/lib/libSystem.B.dylib")
        task = ct.c_uint32.in_dll(lib, "mach_task_self_").value
        lib.task_info.argtypes = [ct.c_uint32, ct.c_int, ct.c_void_p, ct.POINTER(ct.c_uint32)]
        lib.task_info.restype = ct.c_int
        info = TaskVMInfo()
        count = ct.c_uint32(ct.sizeof(info) // ct.sizeof(ct.c_uint32))
        if lib.task_info(task, 22, ct.byref(info), ct.byref(count)) == 0 and count.value >= 38:
            values.update(rss_current_bytes=info.resident_size, physical_footprint_bytes=info.phys_footprint)
    except (OSError, AttributeError, ValueError):
        pass  # a status request must not fail if a platform counter is unavailable
    return values


def memory_counters() -> dict:
    """Current task memory and separate peak/MLX counters, all in bytes."""
    import resource
    import mlx.core as mx

    return {**current_process_memory(),
            "rss_peak_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024),
            "mlx_active_bytes": mx.get_active_memory(), "mlx_cache_bytes": mx.get_cache_memory(),
            "mlx_peak_bytes": mx.get_peak_memory(), "mlx_cache_limit_bytes": 0}


def app(bridge: str, port: int) -> web.Application:
    from stt_parakeet import MAX_WAV_BYTES, transcribe, validate_wav

    handler = SmallWebRTCRequestHandler()
    calls: set[asyncio.Task] = set()
    active = {"call": None}
    jobs: set[asyncio.Task] = set()
    idle: dict = {"timer": None, "seen": time.monotonic(), "warm_until": 0, "uploading": False}

    def seen():
        """Explicit warm/set-up activity holds the exit for HOLD_SECS."""
        idle["seen"] = time.monotonic()
        idle_check()

    def idle_check():
        """With no call or dictation running, exit once nothing has set one up for HOLD_SECS and the last one ended
        WARM_SECS ago; HOLD_SECS after the start when nothing comes."""
        if idle["timer"]:
            idle["timer"].cancel()
        idle["timer"] = None
        if calls or jobs or idle["uploading"]:
            return
        wait = max(idle["seen"] + HOLD_SECS, idle["warm_until"]) - time.monotonic()
        if wait > 0:
            idle["timer"] = asyncio.get_running_loop().call_later(wait, idle_check)
        else:
            logger.info("no call: exiting to free the models")
            os._exit(0)

    async def offer(req: web.Request):
        seen()
        body = await req.json()
        data = body.pop("requestData", None) or body.pop("request_data", None) or {}

        async def start(conn: SmallWebRTCConnection):
            if active["call"] is not None:
                raise web.HTTPConflict(text="A call is already active")
            seen()  # the offer can take a while to answer; the call holds the process from here
            call = Call(conn, data, bridge)
            active["call"] = call
            t = asyncio.get_running_loop().create_task(call.run())
            calls.add(t)
            idle_check()

            def ended(task):
                if active["call"] is call:
                    active["call"] = None
                calls.discard(task)
                idle["warm_until"] = time.monotonic() + WARM_SECS
                idle_check()

            t.add_done_callback(ended)

        answer = await handler.handle_web_request(SmallWebRTCRequest(sdp=body["sdp"], type=body["type"],
                                                                     pc_id=body.get("pc_id"),
                                                                     restart_pc=body.get("restart_pc")), start)
        return web.json_response(answer)

    async def patch(req: web.Request):
        seen()
        body = await req.json()
        cands = [IceCandidate(candidate=c.get("candidate", ""), sdp_mid=c.get("sdp_mid"),
                              sdp_mline_index=c.get("sdp_mline_index")) for c in body.get("candidates", [])]
        try:
            await handler.handle_patch_request(SmallWebRTCPatchRequest(pc_id=body["pc_id"], candidates=cands))
        except Exception as e:  # an unknown pc_id (the call ended): nothing to add
            return web.json_response({"error": str(e)}, status=404)
        return web.json_response({"ok": True})

    async def health(_req):
        # Seconds until it exits by itself; null while a call or dictation holds it. Settings shows it.
        exit_in = None if calls or jobs or idle["uploading"] else \
            max(0, round(max(idle["seen"] + HOLD_SECS, idle["warm_until"]) - time.monotonic()))
        return web.json_response({"ok": True, "loaded": loaded, "calls": len(calls), "exit_in": exit_in,
                                  "transcribing": len(jobs), "memory": memory_counters()})

    async def warm(req):
        seen()
        return await health(req)

    async def typed(req):
        import hmac
        key = os.environ.get("CUE_VOICE_KEY") or os.environ.get("AMC_VOICE_KEY", "")
        if not key or not hmac.compare_digest(req.headers.get("X-Voice-Key", ""), key):
            return web.json_response({"error": "forbidden"}, status=403)
        data = await req.json()
        call = active["call"]
        session = data.get("session")
        if (not isinstance(session, str) or len(session) < 16 or call is None
                or call.data.get("session") != session or call.state in ("connecting", "ended", "error")
                or not hasattr(call, "backend")):
            return web.json_response({"error": "No matching active call"}, status=409)
        try:
            result = await call.backend.submit_typed(data.get("requestId"), data.get("text", ""), data.get("attachments"))
            return web.json_response(result, status=400 if result.get("error") else 200)
        except Exception as error:
            return web.json_response({"requestId": data.get("requestId"), "thread": call.thread,
                                      "error": str(error)}, status=503)

    async def dictation(req: web.Request):
        if jobs or idle["uploading"]:
            return web.json_response({"error": "Dictation is busy"}, status=429)
        if req.content_type not in ("audio/wav", "audio/x-wav", "application/octet-stream"):
            return web.json_response({"error": "Expected a WAV body"}, status=415)
        if req.headers.get("Content-Encoding", "identity").lower() != "identity":
            return web.json_response({"error": "Compressed bodies are not accepted"}, status=415)
        idle["uploading"] = True
        idle_check()
        try:
            async with asyncio.timeout(30):
                pcm = validate_wav(await req.read())

            async def work():
                started = time.monotonic()
                try:
                    text = await transcribe(pcm)
                    return {"text": text, "ms": round((time.monotonic() - started) * 1000)}
                finally:
                    idle["warm_until"] = time.monotonic() + WARM_SECS

            task = asyncio.create_task(work())
            jobs.add(task)

            def finished(task):
                jobs.discard(task)
                if not task.cancelled():
                    task.exception()  # retrieve failures even if the HTTP client disconnected
                idle_check()

            task.add_done_callback(finished)
            # Disconnect/cancellation must not release the process while its MLX worker is running.
            return web.json_response(await asyncio.shield(task))
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)
        except TimeoutError:
            return web.json_response({"error": "WAV upload timed out"}, status=408)
        except web.HTTPRequestEntityTooLarge:
            return web.json_response({"error": "WAV upload is too large"}, status=413)
        except Exception:
            logger.exception("dictation failed")
            return web.json_response({"error": "Transcription failed"}, status=500)
        finally:
            idle["uploading"] = False
            idle_check()

    @web.middleware
    async def local_only(req: web.Request, handler):
        # Only the client server calls this process; a page on a rebinding domain would send its own Host.
        if req.host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return web.json_response({"error": "forbidden"}, status=403)
        if (req.remote not in ("127.0.0.1", "::1") or "Origin" in req.headers
                or req.headers.get("Sec-Fetch-Site") not in (None, "none")):
            return web.json_response({"error": "forbidden"}, status=403)
        if req.path == "/typed":
            # Do not raise the WAV limit for dictation/signalling when allowing base64 photos.
            req = req.clone(client_max_size=64 * 1024 * 1024)
        return await handler(req)

    a = web.Application(middlewares=[local_only], client_max_size=MAX_WAV_BYTES + 1,
                        handler_args={"auto_decompress": False})
    a.router.add_post("/offer", offer)
    a.router.add_patch("/offer", patch)
    a.router.add_get("/health", health)
    a.router.add_post("/warm", warm)
    a.router.add_post("/transcribe", dictation)
    a.router.add_post("/typed", typed)
    a[web.AppKey("voice_active_call", dict)] = active

    async def stop(_a):
        if idle["timer"]:
            idle["timer"].cancel()
        await handler.close()

    async def begin(_a):
        seen()  # the models just loaded for a call that the page is setting up
        idle["warm_until"] = time.monotonic() + PREWARM_SECS  # a prewarm, or a call that never came, still keeps them

    a.on_startup.append(begin)
    a.on_shutdown.append(stop)
    return a


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=int(os.environ.get("CUE_VOICE_PORT", 4319)))
    p.add_argument("--bridge", default=os.environ.get("CUE_VOICE_BRIDGE", "ws://127.0.0.1:4317/voice/puck"))
    a = p.parse_args()
    prune_logs()
    preload()
    web.run_app(app(a.bridge, a.port), host="127.0.0.1", port=a.port, print=lambda *_: logger.info(f"voice on 127.0.0.1:{a.port}"))


if __name__ == "__main__":
    main()
