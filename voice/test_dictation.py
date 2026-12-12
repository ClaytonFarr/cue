"""Model-free checks: voice/.venv/bin/python -m unittest discover -s voice -p 'test_dictation.py'.

Compile selected production definitions to avoid importing Pipecat or loading
models. Long-form tests use the installed Parakeet alignment functions with fake
inference. HTTP handlers use real aiohttp responses, synthetic requests and a fake
clock/exit; no sockets, microphones, running services or model downloads. Memory
tests inspect only their own process through the real macOS task_info API.
"""
import ast
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import struct
import sys
import threading
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web


def definitions(filename, names, namespace):
    tree = ast.parse(Path(__file__).with_name(filename).read_text())
    nodes = [n for n in tree.body if getattr(n, "name", None) in names
             or isinstance(n, ast.Assign) and any(getattr(t, "id", None) in names for t in n.targets)]
    exec(compile(ast.Module(body=nodes, type_ignores=[]), filename, "exec"), namespace)
    return namespace


wav = definitions("stt_parakeet.py", {"MAX_PCM_BYTES", "MAX_WAV_BYTES", "validate_wav"}, {"struct": struct})


def chunk(kind, data):
    return kind + struct.pack("<I", len(data)) + data + b"\0" * (len(data) % 2)


def riff(*chunks):
    body = b"WAVE" + b"".join(chunks)
    return b"RIFF" + struct.pack("<I", len(body)) + body


FMT = chunk(b"fmt ", struct.pack("<HHIIHH", 1, 1, 16000, 32000, 2, 16))


def recording(pcm=b"\0\0"):
    return riff(FMT, chunk(b"data", pcm))


class WavTests(unittest.TestCase):
    def test_valid_and_metadata(self):
        self.assertEqual(wav["validate_wav"](recording(b"\x01\x02")), b"\x01\x02")
        self.assertEqual(wav["validate_wav"](riff(FMT, chunk(b"JUNK", b"x"), chunk(b"data", b"\0\0"))), b"\0\0")

    def test_exact_limit_and_one_sample_over(self):
        pcm = bytes(wav["MAX_PCM_BYTES"])
        self.assertEqual(len(wav["validate_wav"](recording(pcm))), len(pcm))
        with self.assertRaisesRegex(ValueError, "10 minutes"):
            wav["validate_wav"](recording(pcm + b"\0\0"))
        with self.assertRaises(ValueError):
            wav["validate_wav"](bytes(wav["MAX_WAV_BYTES"] + 1))

    def test_invalid_shapes(self):
        cases = [b"", b"not audio", recording()[:-1], recording() + b"x", riff(FMT),
                 recording(b""), recording(b"x"), riff(FMT, FMT, chunk(b"data", b"\0\0")),
                 riff(chunk(b"data", b"\0\0"), FMT),
                 riff(FMT, chunk(b"data", b"\0\0"), chunk(b"data", b"\0\0")),
                 riff(FMT, b"data" + struct.pack("<I", 0xffffffff))]
        for data in cases:
            with self.subTest(length=len(data)), self.assertRaises(ValueError):
                wav["validate_wav"](data)

    def test_wrong_format(self):
        for field, value in [(0, 3), (1, 2), (2, 48000), (3, 123), (4, 4), (5, 8)]:
            fmt = [1, 1, 16000, 32000, 2, 16]
            fmt[field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                wav["validate_wav"](riff(chunk(b"fmt ", struct.pack("<HHIIHH", *fmt)), chunk(b"data", b"\0\0")))


class LongFormTests(unittest.TestCase):
    def setUp(self):
        from parakeet_mlx.alignment import AlignedToken, merge_longest_contiguous, merge_longest_common_subsequence

        self.token = AlignedToken
        self.generate = Mock()
        self.merge = Mock(wraps=merge_longest_contiguous)
        self.fallback = Mock(wraps=merge_longest_common_subsequence)
        self.ns = definitions("stt_parakeet.py", {"CHUNK_BYTES", "OVERLAP_BYTES", "transcribe_pcm"}, {
            "generate_pcm": self.generate, "merge_longest_contiguous": self.merge,
            "merge_longest_common_subsequence": self.fallback})

    def test_short_input_unchanged(self):
        self.generate.return_value = types.SimpleNamespace(text="  Exact punctuation!\n")
        for size in (2, 32000, 640000):
            pcm = bytes(size)
            self.assertEqual(self.ns["transcribe_pcm"](pcm, "model"), "Exact punctuation!")
            self.generate.assert_called_with(pcm, "model")
        self.assertEqual(self.generate.call_count, 3)
        self.merge.assert_not_called()

    def test_ten_minutes_bounded_and_tail_not_repeated(self):
        self.generate.return_value = types.SimpleNamespace(tokens=[])
        self.assertEqual(self.ns["transcribe_pcm"](bytes(600 * 32000), None), "")
        lengths = [len(call.args[0]) for call in self.generate.call_args_list]
        self.assertEqual(lengths, [20 * 32000] * 33 + [6 * 32000])
        self.generate.reset_mock()
        self.ns["transcribe_pcm"](bytes(38 * 32000), None)
        self.assertEqual(self.generate.call_count, 2)

    def test_asymmetric_boundary_words_and_lcs_fallback(self):
        for fallback in (False, True):
            with self.subTest(fallback=fallback):
                # Words present only on either side must survive; shared words occur once.
                left = [self.token(1, "Left", 0, .2), self.token(2, " unique", 17, .2),
                        self.token(3, " shared", 18.3, .2), self.token(4, " bridge", 18.8, .2)]
                right = [self.token(3, " shared", .3, .2), self.token(4, " bridge", .8, .2),
                         self.token(5, " right", 2.5, .2), self.token(2, " unique.", 3, .2)]
                self.generate.side_effect = [types.SimpleNamespace(tokens=left), types.SimpleNamespace(tokens=right)]
                self.merge.side_effect = RuntimeError("force source fallback") if fallback else None
                self.assertEqual(self.ns["transcribe_pcm"](bytes(22 * 32000), None),
                                 "Left unique shared bridge right unique.")
        self.fallback.assert_called_once()


class MemoryTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "macOS task counters")
    def test_current_task_memory(self):
        ns = definitions("server.py", {"current_process_memory"}, {"sys": sys})
        values = ns["current_process_memory"]()
        self.assertGreater(values["rss_current_bytes"], 0)
        self.assertGreater(values["physical_footprint_bytes"], 0)

    def test_unsupported_platform_is_explicitly_unavailable(self):
        ns = definitions("server.py", {"current_process_memory"}, {"sys": types.SimpleNamespace(platform="other")})
        self.assertEqual(ns["current_process_memory"](), {"rss_current_bytes": None, "physical_footprint_bytes": None})


class SharedWorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_one_load_and_one_inference_thread(self):
        model = Mock(preprocessor_config={})
        loader = Mock(return_value=model)
        verify = Mock(return_value='verified-model-path')
        mx = Mock()
        with ThreadPoolExecutor(max_workers=1) as executor:
            namespace = definitions("stt_parakeet.py", {"shared", "transcribe"}, {
                "MODEL": "test", "_MODEL_LOCK": threading.Lock(), "_MODELS": {},
                "_EXECUTOR": executor, "from_pretrained": loader, "verified_source": verify, "mx": mx,
                "get_logmel": Mock(), "asyncio": asyncio,
                "transcribe_pcm": lambda pcm, model: threading.get_ident()})
            first, second = await asyncio.gather(asyncio.to_thread(namespace["shared"]),
                                                  asyncio.to_thread(namespace["shared"]))
            self.assertIs(first[0], second[0])
            self.assertIs(first[1], second[1])
            verify.assert_called_once_with("test")
            loader.assert_called_once_with("verified-model-path")
            mx.set_cache_limit.assert_called_once_with(0)
            threads = await asyncio.gather(*(namespace["transcribe"](b"\0\0") for _ in range(4)))
            self.assertEqual(len(set(threads)), 1)
            self.assertNotEqual(threads[0], threading.get_ident())


class HandlerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = Mock(monotonic=Mock(return_value=100))
        self.loop = Mock()
        self.exit = Mock()
        self.stt = types.ModuleType("stt_parakeet")
        self.stt.__dict__.update(wav)
        self.stt.transcribe = AsyncMock(return_value="hello")
        namespace = definitions("server.py", {"app"}, {
            "web": web, "time": self.clock, "os": types.SimpleNamespace(_exit=self.exit, environ={"CUE_VOICE_KEY": "test-key"}),
            "asyncio": types.SimpleNamespace(Task=asyncio.Task, create_task=asyncio.create_task,
                shield=asyncio.shield, timeout=asyncio.timeout, get_running_loop=lambda: self.loop),
            "SmallWebRTCRequestHandler": Mock, "HOLD_SECS": 5, "WARM_SECS": 60,
            "loaded": True, "logger": Mock(), "memory_counters": lambda: {"mlx_cache_bytes": 0}})
        with patch.dict("sys.modules", stt_parakeet=self.stt):
            self.app = namespace["app"]("unused", 4319)
        self.routes = {r.resource.canonical: r.handler for r in self.app.router.routes()}
        await self.app.on_startup[0](self.app)

    def req(self, data=None, **overrides):
        values = dict(content_type="audio/wav", headers={}, host="127.0.0.1:4319", remote="127.0.0.1", path="/transcribe",
                      read=AsyncMock(return_value=recording() if data is None else data))
        values.update(overrides)
        return types.SimpleNamespace(**values)

    async def test_health_passive_warm_explicit(self):
        self.loop.call_later.reset_mock()
        await self.routes["/health"](self.req())
        self.loop.call_later.assert_not_called()
        await self.routes["/warm"](self.req())
        self.assertEqual(self.loop.call_later.call_args.args[0], 5)

    async def test_success_and_hold(self):
        response = await self.routes["/transcribe"](self.req())
        self.assertEqual(json.loads(response.text), {"text": "hello", "ms": 0})
        self.stt.transcribe.assert_awaited_once_with(b"\0\0")
        self.assertEqual(self.loop.call_later.call_args.args[0], 60)
        self.clock.monotonic.return_value = 160
        self.loop.call_later.call_args.args[1]()
        self.exit.assert_called_once_with(0)

    async def test_bad_requests_never_transcribe(self):
        for request, status in [(self.req(b"bad"), 400), (self.req(content_type="text/plain"), 415),
                                (self.req(headers={"Content-Encoding": "gzip"}), 415)]:
            self.assertEqual((await self.routes["/transcribe"](request)).status, status)
        self.stt.transcribe.assert_not_called()

    async def test_cancelled_http_keeps_model_job_and_rejects_queue(self):
        started, finish, done = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def slow(_pcm):
            started.set()
            await finish.wait()
            done.set()
            return "hello"

        self.stt.transcribe.side_effect = slow
        request = asyncio.create_task(self.routes["/transcribe"](self.req()))
        await started.wait()
        self.assertEqual((await self.routes["/transcribe"](self.req())).status, 429)
        request.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await request
        self.assertEqual(json.loads((await self.routes["/health"](self.req())).text)["transcribing"], 1)
        self.loop.call_later.reset_mock()
        finish.set()
        await done.wait()
        await asyncio.sleep(0)  # dispatch job completion callback, not a wall-clock wait
        self.assertEqual(self.loop.call_later.call_args.args[0], 60)
        self.exit.assert_not_called()

    async def test_typed_large_photo_waits_for_ack_and_rejects_stale_calls(self):
        session = "session-1234567890"
        attachment = {"name": "photo.jpg", "mediaType": "image/jpeg", "data": "A" * 450_000}
        payload = {"session": session, "requestId": "r", "text": "Photo", "attachments": [attachment]}
        req = self.req(path="/typed", headers={"X-Voice-Key": "test-key"}, json=AsyncMock(return_value=payload))
        route = self.routes["/typed"]
        self.assertEqual((await route(req)).status, 409)
        entered, ack = asyncio.Event(), asyncio.Event()
        async def submit(*args):
            self.assertEqual(args, ("r", "Photo", [attachment]))
            entered.set()
            await ack.wait()
            return {"requestId": "r", "thread": "T-created"}
        backend = types.SimpleNamespace(submit_typed=AsyncMock(side_effect=submit))
        call = types.SimpleNamespace(data={"session": session}, state="listening", backend=backend, thread=None)
        active = next(value for value in self.app.values() if isinstance(value, dict) and "call" in value)
        active["call"] = call
        payload["session"] = "stale-session-123456"
        self.assertEqual((await route(req)).status, 409)
        backend.submit_typed.assert_not_called()
        payload["session"] = session
        for state in ("connecting", "ended", "error"):
            call.state = state
            self.assertEqual((await route(req)).status, 409)
        call.state = "listening"
        req.headers = {"X-Voice-Key": "wrong"}
        self.assertEqual((await route(req)).status, 403)
        req.headers = {"X-Voice-Key": "test-key"}
        pending = asyncio.create_task(route(req))
        await entered.wait()
        self.assertFalse(pending.done())
        ack.set()
        result = await pending
        self.assertEqual(result.status, 200)
        self.assertEqual(json.loads(result.text), {"requestId": "r", "thread": "T-created"})
        backend.submit_typed.assert_awaited_once()

    async def test_typed_body_limit_does_not_change_wav_limit(self):
        handler = AsyncMock(return_value=web.json_response({"ok": True}))
        request = self.req(path="/typed")
        request.clone = Mock(return_value=request)
        await self.app.middlewares[0](request, handler)
        request.clone.assert_called_once_with(client_max_size=64 * 1024 * 1024)
        self.assertEqual(self.app._client_max_size, wav["MAX_WAV_BYTES"] + 1)

    async def test_local_only(self):
        middleware = self.app.middlewares[0]
        handler = AsyncMock(return_value=web.json_response({"ok": True}))
        for override in [{"host": "evil.test:4319"}, {"remote": "192.168.1.1"},
                         {"headers": {"Origin": "https://evil.test"}},
                         {"headers": {"Origin": "null"}}, {"headers": {"Sec-Fetch-Site": "cross-site"}}]:
            self.assertEqual((await middleware(self.req(**override), handler)).status, 403)
        handler.assert_not_called()
        self.assertEqual((await middleware(self.req(), handler)).status, 200)


if __name__ == "__main__":
    unittest.main()
