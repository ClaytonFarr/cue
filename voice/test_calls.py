"""Standard-library-only tests. Fake network and pipeline modules; never load models or Amp."""
import asyncio
import ast
import io
import importlib.util
import json
from pathlib import Path
import sys
import time
import types
import unittest
from unittest.mock import patch

aiohttp = types.ModuleType("aiohttp")
aiohttp.WSMsgType = types.SimpleNamespace(TEXT=1)

# Only the frame boundary is faked: exercise the actual FrontBrain turn/speech logic.
frames = types.ModuleType("pipecat.frames.frames")
for name in ("Frame", "InterruptionFrame", "LLMContextFrame", "LLMFullResponseStartFrame",
             "LLMFullResponseEndFrame", "LLMTextFrame", "VADUserStartedSpeakingFrame", "VADUserStoppedSpeakingFrame"):
    setattr(frames, name, type(name, (), {"__init__": lambda self, value=None: setattr(self, "text", value)}))
processor = types.ModuleType("pipecat.processors.frame_processor")
class Processor:
    def __init__(self, **kwargs): self.output = []
    def create_task(self, coro): return asyncio.create_task(coro)
    async def process_frame(self, *args): pass
    async def push_frame(self, frame, *args): self.output.append(frame)
processor.FrameProcessor = Processor
processor.FrameDirection = object
def isolated_module(name):
    spec = importlib.util.spec_from_file_location("test_" + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

with patch.dict(sys.modules, {"aiohttp": aiohttp, "pipecat.frames.frames": frames,
                             "pipecat.processors.frame_processor": processor,
                             "brain": types.SimpleNamespace(_text=lambda x: x)}):
    puck = isolated_module("puck")
    front = isolated_module("front")


class FakeSocket:
    def __init__(self):
        self.sent = []
        self.incoming = asyncio.Queue()
        self.incoming.put_nowait({"type": "ready", "thread": None})

    async def send_str(self, text):
        self.sent.append(json.loads(text))

    async def receive(self):
        return types.SimpleNamespace(type=1, data=json.dumps(await self.incoming.get()))

    async def close(self):
        pass


class Calls(unittest.IsolatedAsyncioTestCase):
    async def test_call_typed_handler_preserves_ack_and_error(self):
        tree = ast.parse(Path(__file__).with_name("server.py").read_text())
        handler = next(n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef) and n.name == "_message")
        handler.decorator_list = []
        sent = []
        async def submit(request_id, text, attachments):
            self.assertEqual((request_id, text, attachments), ("r", "Typed", []))
            return {"type": "typed-result", "requestId": request_id, "thread": "T-created"}
        call = types.SimpleNamespace(backend=types.SimpleNamespace(submit_typed=submit), send=sent.append, thread=None)
        namespace = {"self": call}
        exec(compile(ast.Module(body=[handler], type_ignores=[]), "Call._message", "exec"), namespace)
        message = types.SimpleNamespace(type="typed-message", data={"requestId": "r", "text": "Typed", "attachments": []})
        await namespace["_message"](None, message)
        self.assertEqual(sent[-1], {"type": "voice-typed-result", "requestId": "r", "thread": "T-created"})
        async def failed(*args): raise RuntimeError("Attachments rejected")
        call.backend.submit_typed = failed
        await namespace["_message"](None, message)
        self.assertEqual(sent[-1], {"type": "voice-typed-result", "requestId": "r", "thread": None, "error": "Attachments rejected"})

    async def test_typed_ack_notifies_thread_first_without_speech_reader(self):
        order = []
        backend = puck.PuckBackend("fake", on_thread=lambda thread: order.append(("thread", thread)))
        ws = FakeSocket()
        await ws.incoming.get()
        backend._ws = ws
        task = asyncio.create_task(backend.submit_typed("r1", "Typed", [{"name": "a.txt"}]))
        await asyncio.sleep(0)
        self.assertEqual(ws.sent, [{"type": "typed", "requestId": "r1", "text": "Typed", "attachments": [{"name": "a.txt"}]}])
        ws.incoming.put_nowait({"type": "thread", "thread": "T-new"})
        ws.incoming.put_nowait({"type": "typed-result", "requestId": "r1", "thread": "T-new"})
        result = await task
        order.append(("result", result["thread"]))
        self.assertEqual(order, [("thread", "T-new"), ("result", "T-new")])
        self.assertTrue(backend._events.empty())  # neither ack nor typed input becomes speech
        await backend.close()

    async def test_condense_sees_full_filtered_reply_and_falls_back_without_truncation(self):
        inputs = []
        class Renderer:
            fail = False
            def __init__(self, model, prompt):
                self._client = self
                self.assert_prompt = prompt
            async def disconnect(self): pass
            async def reply(self, text):
                inputs.append(text)
                yield "partial" if self.fail else "Choose option B; approval is required."
                if self.fail: raise RuntimeError("renderer failed")
        written = "First detail. Second detail. Third detail. Fourth detail.\n```python\nSECRET\n```\nDecision: choose option B. Approval is required."
        backend = puck.PuckBackend("fake")
        with patch.dict(sys.modules, {"brain": types.SimpleNamespace(ClaudeBackend=Renderer)}):
            self.assertEqual(await backend.render(written), "Choose option B; approval is required.")
            self.assertIn("Approval is required.", inputs[0])
            self.assertNotIn("SECRET", inputs[0])
            Renderer.fail = True
            self.assertEqual(await backend.render(written), puck.spoken_text(written))
            backend.set_mode("verbatim")
            self.assertEqual(await backend.render(written), puck.spoken_text(written))
            self.assertEqual(len(inputs), 2)  # Verbatim does not call a model

    async def test_condense_speaks_each_answer_before_the_agent_goes_idle(self):
        # A spoken turn while the agent works steers it, so the run (and "done") can outlast several answers.
        backend = puck.PuckBackend("fake")
        ws = FakeSocket()
        await ws.incoming.get()
        backend._ws = ws
        rendered = []
        async def render(text):
            rendered.append(text)
            return f"Summary of {text}"
        backend.render = render
        for event in [{"type": "text", "text": "Progress."}, {"type": "message_end", "tools": True},
                      {"type": "text", "text": "First answer."}, {"type": "message_end"}]:
            ws.incoming.put_nowait(event)
        responses = backend.responses()
        self.assertEqual(await anext(responses), "Progress.")  # progress before a tool is read as written
        self.assertEqual(await asyncio.wait_for(anext(responses), 1), "Summary of First answer.")  # no "done" yet
        ws.incoming.put_nowait({"type": "text", "text": "Second answer."})
        ws.incoming.put_nowait({"type": "message_end"})
        ws.incoming.put_nowait({"type": "done"})
        self.assertEqual(await anext(responses), "Summary of Second answer.")
        self.assertIsNone(await anext(responses))  # idle comes only with "done"
        self.assertEqual(rendered, ["First answer.", "Second answer."])
        await responses.aclose()
        await backend.close()

    async def test_bridge_errors_reach_ui_voice_error(self):
        # Load only Call.event's actual source; importing server would load speech models.
        tree = ast.parse(Path(__file__).with_name("server.py").read_text())
        call_class = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "Call")
        event_method = next(n for n in call_class.body if isinstance(n, ast.FunctionDef) and n.name == "event")
        namespace = {"json": json, "time": time}
        exec(compile(ast.Module(body=[event_method], type_ignores=[]), "Call.event", "exec"), namespace)
        for error in ("The chat was archived", "The voice process speaks bridge version 1, this server 2"):
            sent = []
            call = types.SimpleNamespace(_log=io.StringIO(), state="listening", send=sent.append)
            backend = puck.PuckBackend("fake")
            ws = FakeSocket()
            await ws.incoming.get()  # no hello: this case is a connected call's error
            ws.incoming.put_nowait({"type": "error", "error": error})
            backend._ws = ws
            brain = front.FrontBrain(backend, on_event=lambda name, data: namespace["event"](call, name, data))
            await brain._listen()
            self.assertEqual(sent, [{"type": "voice-error", "error": error}])
            self.assertEqual(call.state, "error")
            self.assertTrue(brain._closed)

    async def test_front_routes_every_turn_and_interrupts_only_audio(self):
        class Backend:
            def __init__(self): self.sent = []; self.cancelled = 0; self.closed = False; self.answers = asyncio.Queue()
            async def submit(self, text): self.sent.append(text)
            async def cancel(self): self.cancelled += 1
            async def close(self): self.closed = True
            async def responses(self):
                while True: yield await self.answers.get()
        backend = Backend()
        events = []
        brain = front.FrontBrain(backend, on_event=lambda name, data: events.append(name))
        messages = []
        context = types.SimpleNamespace(get_messages=lambda: messages)
        for text in ("Hello", "Thanks", "Please do the whole task"):
            messages.append({"role": "user", "content": text})
            frame = frames.LLMContextFrame()
            frame.context = context
            await brain.process_frame(frame, None)
            await asyncio.sleep(0)
        self.assertEqual(backend.sent, ["Hello", "Thanks", "Please do the whole task"])
        # A repeated context frame must not send the utterance twice.
        await brain.process_frame(frame, None)
        await brain.process_frame(frames.InterruptionFrame(), None)
        self.assertEqual(backend.cancelled, 0)
        backend.answers.put_nowait("All of this response, including the final unpunctuated words")
        await asyncio.sleep(0)
        self.assertEqual([f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)],
                         ["All of this response, including the final unpunctuated words"])
        self.assertIsInstance(brain.output[-1], frames.LLMFullResponseEndFrame)
        self.assertNotIn("puck_done", events)  # an answer while the agent still works keeps the call working
        spoken = len(brain.output)
        backend.answers.put_nowait(None)
        await asyncio.sleep(0)
        self.assertEqual(events[-1], "puck_done")
        self.assertEqual(len(brain.output), spoken)  # idle is not speech
        await brain._submit("stop")
        self.assertEqual(backend.cancelled, 1)
        self.assertEqual(backend.sent[-1], "stop")
        await brain.close()
        self.assertTrue(backend.closed)
        self.assertEqual(backend.cancelled, 1)

    async def test_hello_submission_and_new_thread(self):
        ws = FakeSocket()
        class Session:
            async def ws_connect(self, *a, **kw): return ws
            async def close(self): pass
        seen = []
        with patch.object(aiohttp, "ClientSession", Session, create=True):
            backend = puck.PuckBackend("fake", kind="new", title="New", new_chat={"where": "orb"}, on_thread=seen.append)
            await backend.warm()
            self.assertEqual(ws.sent, [{"type": "hello", "protocol": 2, "kind": "new", "thread": None,
                                       "title": "New", "newChat": {"where": "orb"}, "mode": "condensed"}])
            await backend.submit("hello")
            await backend.submit("thanks")
            self.assertEqual([m["text"] for m in ws.sent[1:]], ["hello", "thanks"])
            backend.set_mode("verbatim")
            self.assertEqual(len(ws.sent), 3)
            for event in [{"type": "thread", "thread": "T-new"}, {"type": "text", "text": "A full "},
                          {"type": "text", "text": "utterance without punctuation"}, {"type": "message_end"}]:
                ws.incoming.put_nowait(event)
            responses = backend.responses()
            self.assertEqual(await anext(responses), "A full utterance without punctuation")
            self.assertEqual(seen, ["T-new"])
            await responses.aclose()
            await backend.close()
            self.assertFalse(any(m["type"] in ("cancel", "warm") for m in ws.sent))

    def test_rendering(self):
        text = "# Result\n**Done.** See [details](https://example.test).\n```diff\n+secret\n```\n|Name|Count|\n|secret|20|\n`code()`\nFinal sentence."
        spoken = puck.spoken_text(text)
        self.assertEqual(spoken, "Result Done. See details. Code in the chat. Final sentence.")
        self.assertEqual(puck.spoken_text("One. Two. Three. Four.", "condensed"), "One. Two. Three. Four.")
        self.assertEqual(puck.spoken_text("Before.\n```python\nsecret"), "Before. Code in the chat.")


if __name__ == "__main__":
    unittest.main()
