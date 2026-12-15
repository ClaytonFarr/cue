"""Standard-library-only tests. Fake network and pipeline modules; never load models or Amp."""
import asyncio
import ast
import io
import importlib.util
import json
import math
from pathlib import Path
import random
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
    async def broadcast_interruption(self): self.output.append(frames.InterruptionFrame())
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


async def render(backend, text):
    return "".join([p async for p in backend.render_stream(text)]).strip()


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
        made = []
        class Renderer:
            how = "ok"  # read when it replies, so a renderer started ahead behaves as the test now says
            def __init__(self, model, prompt):
                self._client = self
                self.assert_prompt = prompt
                made.append(self)
            async def _ensure(self): pass
            async def disconnect(self): pass
            async def reply(self, text):
                inputs.append(text)
                if Renderer.how == "late":
                    yield "Choose option B, "
                    yield "then"
                    raise RuntimeError("renderer failed")
                yield "partial" if Renderer.how == "fail" else "Choose option B; approval is required."
                if Renderer.how == "fail": raise RuntimeError("renderer failed")
        written = "First detail. Second detail. Third detail. Fourth detail.\n```python\nSECRET\n```\nDecision: choose option B. Approval is required."
        backend = puck.PuckBackend("fake")
        with patch.dict(sys.modules, {"brain": types.SimpleNamespace(ClaudeBackend=Renderer)}):
            self.assertEqual(await render(backend, written), "Choose option B; approval is required.")
            self.assertIn("Approval is required.", inputs[0])
            self.assertNotIn("SECRET", inputs[0])
            # The next answer's renderer is already started, and each renderer serves one answer.
            self.assertIsNotNone(backend._spare)
            self.assertEqual(len(made), 2)
            Renderer.how = "fail"
            self.assertEqual(await render(backend, written), puck.spoken_text(written))
            # A renderer that fails after speech began says where the rest is, never stops mid-summary silently.
            Renderer.how = "late"
            pieces = [p async for p in backend.render_stream(written)]
            self.assertEqual(pieces, ["Choose option B, ", "The rest is in the chat."])
            await backend.set_mode("verbatim")
            self.assertIsNone(backend._spare)  # Full Reply keeps no idle renderer
            self.assertEqual(await render(backend, written), puck.spoken_text(written))
            self.assertEqual(len(inputs), 3)  # Verbatim does not call a model
            await backend.close()

    async def test_condense_speaks_each_answer_before_the_agent_goes_idle(self):
        # A spoken turn while the agent works steers it, so the run (and "done") can outlast several answers.
        backend = puck.PuckBackend("fake")
        ws = FakeSocket()
        await ws.incoming.get()
        backend._ws = ws
        rendered = []
        async def render_stream(text):
            rendered.append(text)
            yield "Summary, "
            yield f"of {len(text.split())} words."
        backend.render_stream = render_stream
        backend._start_spare = lambda: None
        for event in [{"type": "text", "text": "Progress."}, {"type": "message_end", "tools": True},
                      {"type": "text", "text": "First "}, {"type": "text", "text": "answer."}, {"type": "message_end"}]:
            ws.incoming.put_nowait(event)
        responses = backend.responses()
        self.assertEqual(await anext(responses), "Progress.")  # progress before a tool is read as written
        # Every finished answer goes to the renderer, short ones too: it decides how much to keep, not a word count.
        first = await asyncio.wait_for(anext(responses), 1)  # no "done" yet
        self.assertEqual([p async for p in first], ["Summary, ", "of 2 words."])
        ws.incoming.put_nowait({"type": "text", "text": "Second answer."})
        ws.incoming.put_nowait({"type": "message_end"})
        ws.incoming.put_nowait({"type": "done"})
        streamed = await anext(responses)  # condensed while it is spoken
        self.assertEqual([p async for p in streamed], ["Summary, ", "of 2 words."])
        self.assertIsNone(await anext(responses))  # idle comes only with "done"
        self.assertEqual(rendered, ["First answer.", "Second answer."])
        await responses.aclose()
        await backend.close()

    def test_ack_kind_hears_instructions_as_instructions(self):
        for text in ("What's waiting on me?", "Do you have the draft", "Can we skip it", "Is there a deadline"):
            self.assertEqual(front.ack_kind(text), "question", text)
        for text in ("Do the export again.", "Have a look at pricing.", "Can't say.", "Yeah, let's look at that."):
            self.assertEqual(front.ack_kind(text), "other", text)

    async def test_front_acknowledges_a_turn_the_agent_has_not_started_answering(self):
        class Backend:
            def __init__(self): self.answers = asyncio.Queue()
            async def submit(self, text): pass
            async def close(self): pass
            async def responses(self):
                while True: yield await self.answers.get()
        backend = Backend()
        events = []
        brain = front.FrontBrain(backend, on_event=lambda name, data: events.append((name, data)))
        brain.warm()
        acks = lambda: [d["line"] for n, d in events if n == "ack_spoken"]
        with patch.object(front, "ACK_SECS", 0.02), patch.object(front, "STILL_SECS", 0.1):
            await brain._submit("What's waiting on me?")
            await asyncio.sleep(0.05)
            texts = [f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)]
            self.assertEqual(texts, ["Let me check."])  # a question: he will look, never "Got it"
            # A remark or a go-ahead gets a line that fits it, right after it.
            await brain._submit("Yeah, let's look at that.")
            await asyncio.sleep(0.05)
            self.assertEqual(acks(), ["Let me check.", "On it."])
            # A long wait gets one "still on it", for the newest turn only.
            await asyncio.sleep(0.12)
            self.assertEqual(acks(), ["Let me check.", "On it.", "Still on it."])
            # The next question takes the next question line: no repeat running.
            await brain._submit("How about the pricing doc?")
            await asyncio.sleep(0.05)
            self.assertEqual(acks()[-1], "Let me look.")
            # Not while he is talking again: no back-channel over his words.
            n = len(acks())
            brain._quiet.clear()
            await brain._submit("And the pricing doc.")
            await asyncio.sleep(0.05)
            self.assertEqual(len(acks()), n)
            brain._quiet.set()
            # An answer that begins in time gets no acknowledgement, and no "still" later.
            brain.output.clear()
            await brain._submit("Thanks.")
            backend.answers.put_nowait("You're welcome.")
            await asyncio.sleep(0.2)
            self.assertEqual([f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)], ["You're welcome."])
        await brain.close()

    async def test_front_speaks_a_streamed_answer_piece_by_piece_and_drops_it_on_interruption(self):
        class Backend:
            def __init__(self): self.answers = asyncio.Queue()
            async def submit(self, text): pass
            async def close(self): pass
            async def responses(self):
                while True: yield await self.answers.get()
        backend = Backend()
        events = []
        brain = front.FrontBrain(backend, on_event=lambda name, data: events.append((name, data)))
        brain.warm()
        gate, closed = asyncio.Event(), []
        async def stream():
            try:
                yield "First clause, "
                await gate.wait()
                yield "then the rest."
            finally:
                closed.append(True)
        backend.answers.put_nowait(stream())
        await asyncio.sleep(0.01)
        self.assertEqual([type(f).__name__ for f in brain.output], ["LLMFullResponseStartFrame", "LLMTextFrame"])
        self.assertEqual(brain.output[1].text, "First clause, ")  # speech starts before the summary is written
        self.assertIn(("brain_start", {"text": "First clause,"}), events)  # Talk mode shows it at once
        gate.set()
        await asyncio.sleep(0.01)
        self.assertEqual([f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)], ["First clause, ", "then the rest."])
        self.assertIsInstance(brain.output[-1], frames.LLMFullResponseEndFrame)
        self.assertEqual(events[-1], ("brain_done", {"text": "First clause, then the rest."}))
        # He speaks while the next answer streams: the rest of it is dropped and its renderer stops.
        brain.output.clear(); gate.clear(); closed.clear()
        backend.answers.put_nowait(stream())
        await asyncio.sleep(0.01)
        await brain.process_frame(frames.InterruptionFrame(), None)
        gate.set()
        await asyncio.sleep(0.01)
        self.assertEqual([f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)], ["First clause, "])
        self.assertEqual(closed, [True])
        self.assertEqual(events[-1][1], {"text": "First clause,"})
        # Speech while the summary is still being written (before its first piece) does not drop it.
        brain.output.clear()
        first = asyncio.Event()
        async def late():
            await first.wait()
            yield "Still spoken."
        backend.answers.put_nowait(late())
        await asyncio.sleep(0.01)
        await brain.process_frame(frames.InterruptionFrame(), None)
        first.set()
        await asyncio.sleep(0.01)
        self.assertEqual([f.text for f in brain.output if isinstance(f, frames.LLMTextFrame)], ["Still spoken."])
        await brain.close()

    async def test_independent_speech_is_preserved_but_sound_alone_cannot_interrupt(self):
        # Real double-talk detector and VAD decision. The input to the latter is
        # a simulated Silero speech event; no recognition, clock or GPU required.
        with patch.dict(sys.modules, {"numpy": types.SimpleNamespace(ndarray=object)}):
            DoubleTalk = isolated_module("echo").DoubleTalk
        class VAD:
            def __init__(self): self.starts = 0
            async def process_frame(self, frame):
                if isinstance(frame, frames.VADUserStartedSpeakingFrame):
                    self.starts += 1
        tree = ast.parse(Path(__file__).with_name("pipeline.py").read_text())
        strategy = next(n for n in tree.body if getattr(n, 'name', '') == 'QuietVADStart')
        kinds = {n: type(n, (), {}) for n in ("BotStartedSpeakingFrame", "BotStoppedSpeakingFrame")}
        namespace = {**kinds, "VADUserTurnStartStrategy": VAD}
        exec(compile(ast.Module(body=[strategy], type_ignores=[]), "QuietVADStart", "exec"), namespace)

        # Different pitches, independently changing envelopes, a short gap in
        # the near sound. Simulate strong AEC suppression through the middle.
        rng = random.Random(46)
        far = [int(2700 * math.sin(i * .072 + math.sin(.003 * i)) + rng.randrange(-900, 900))
               for i in range(32000)]
        silence = [0] * 160
        for delay in (None, 703, 2831, 5733):
            talk = DoubleTalk(160)
            vad = namespace['QuietVADStart']()
            await vad.process_frame(kinds['BotStartedSpeakingFrame']())
            await vad.process_frame(frames.VADUserStartedSpeakingFrame())
            self.assertEqual(vad.starts, 0, 'unproven speaker path cannot interrupt by VAD')
            recovered = []
            for frame in range(200):
                i = frame * 160
                talk.far(far[i:i+160])
                if frame < 100 or 151 <= frame < 156:
                    raw = silence
                elif delay:
                    # Quieter, inverted and low-pass-filtered copy of the output.
                    raw = [-(2 * far[j-delay] + far[j-delay-1]) // 9 for j in range(i, i+160)]
                else:
                    raw = [int(1300 * math.sin(j * .041 + math.sin(j * .005))) for j in range(i, i+160)]
                clean = raw if frame < 120 else [x // 40 for x in raw]
                if talk.restore(raw, clean):
                    recovered.append(frame)
                if frame == 120:
                    await vad.process_frame(frames.VADUserStartedSpeakingFrame())
            if delay:
                self.assertEqual(recovered, [])
                self.assertEqual(vad.starts, 0)
                self.assertTrue(talk.echo)
            else:
                self.assertEqual(vad.starts, 0, 'independent sound still needs three words')
                self.assertGreater(len(recovered), 50, 'do not lose the middle of the turn to suppression')
                self.assertGreaterEqual(min(recovered), 120, 'healthy AEC output stays unchanged')
            await vad.process_frame(kinds['BotStoppedSpeakingFrame']())
            await vad.process_frame(frames.VADUserStartedSpeakingFrame())
            self.assertEqual(vad.starts, 1)

    def test_omitted_capture_frames_do_not_bypass_the_echo_check(self):
        with patch.dict(sys.modules, {"numpy": types.SimpleNamespace(ndarray=object)}):
            DoubleTalk = isolated_module("echo").DoubleTalk
        rng = random.Random(67)
        playback = [[rng.randrange(-3000, 3000) for _ in range(160)] for _ in range(160)]
        for echo in (True, False):
            talk = DoubleTalk(160)
            recovered = []
            for i, block in enumerate(playback):
                talk.far(block)
                if i < 100:
                    continue  # no silent frames delivered by WebRTC
                raw = [x // 3 for x in playback[i-12]] if echo else [rng.randrange(-1200, 1200) for _ in block]
                if talk.restore(raw, [0] * 160):
                    recovered.append(i)
            if echo:
                self.assertEqual(recovered, [])
            else:
                self.assertTrue(recovered, 'recover independent speech after omitted capture frames')
                self.assertLess(recovered[0], 112, 'recognize speech before the onset leaves the buffer')
            self.assertEqual(talk.independent, not echo)
            self.assertTrue(talk.gap)
            self.assertEqual(talk.quiet, 0)

    def test_shared_pitch_and_one_earlier_match_do_not_erase_the_rest_of_a_turn(self):
        with patch.dict(sys.modules, {"numpy": types.SimpleNamespace(ndarray=object)}):
            talk = isolated_module("echo").DoubleTalk(160)
        silence = [0] * 160
        restored = []
        for frame in range(180):
            # Same fundamental, different harmonics. Insert an exact copy first
            # to ensure a real match protects playback but does not latch forever.
            phase = [i * .064 for i in range(frame * 160, (frame + 1) * 160)]
            far = [int(2400 * math.sin(x) + 950 * math.sin(5 * x)) for x in phase]
            near = [int(1800 * math.sin(x) + 700 * math.sin(8 * x)) for x in phase]
            talk.far(far)
            if talk.restore(silence if frame < 100 else far if frame < 125 else near, silence):
                restored.append(frame)
            if frame == 120:
                self.assertTrue(talk.echo)
        self.assertFalse(any(i < 125 for i in restored))
        self.assertTrue(set(range(145, 180)).issubset(restored))

    async def test_echo_gate_silences_the_mic_while_puck_speaks_and_just_after(self):
        # Load only EchoGate's source; importing pipeline would load Pipecat and models.
        tree = ast.parse(Path(__file__).with_name("pipeline.py").read_text())
        gate_class = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "EchoGate")
        clock = [100.0]
        kinds = {n: type(n, (), {}) for n in ("BotStartedSpeakingFrame", "BotStoppedSpeakingFrame")}
        Audio = type("InputAudioRawFrame", (), {"__init__": lambda self: setattr(self, "audio", b"\x01\x02" * 4)})
        namespace = {**kinds, "InputAudioRawFrame": Audio, "FrameProcessor": Processor, "FrameDirection": object,
                     "ECHO_TAIL_SECS": 0.4, "time": types.SimpleNamespace(monotonic=lambda: clock[0])}
        exec(compile(ast.Module(body=[gate_class], type_ignores=[]), "EchoGate", "exec"), namespace)
        events = []
        gate = namespace["EchoGate"](lambda name, data: events.append(name))
        async def heard():
            frame = Audio()
            await gate.process_frame(frame, None)
            return frame.audio != bytes(8)
        self.assertTrue(await heard())
        await gate.process_frame(kinds["BotStartedSpeakingFrame"](), None)
        self.assertFalse(await heard())  # his own voice from the speakers
        await gate.process_frame(kinds["BotStoppedSpeakingFrame"](), None)
        clock[0] += 0.3
        self.assertFalse(await heard())  # its last words still echo
        clock[0] += 0.2
        self.assertTrue(await heard())
        self.assertEqual(events, ["mic_held", "mic_open"])
        self.assertEqual(len(gate.output), 6)  # every frame goes on; only the audio is silenced

    def test_the_macs_own_jack_counts_as_speakers(self):
        audio_route = isolated_module("audio_route")
        out = lambda name, transport, source="": [{"_name": name, "coreaudio_device_transport": transport,
                                                    "coreaudio_output_source": source,
                                                    "coreaudio_default_audio_output_device": "spaudio_yes"}]
        self.assertEqual(audio_route.classify(out("External Headphones", "coreaudio_device_type_builtin"))[0], "speakers")
        self.assertEqual(audio_route.classify(out("MacBook Pro Speakers", "coreaudio_device_type_builtin", "Headphones"))[0], "speakers")
        self.assertEqual(audio_route.classify(out("AirPods Pro", "coreaudio_device_type_bluetooth"))[0], "headphones")
        self.assertEqual(audio_route.classify(out("Studio Display Speakers", "coreaudio_device_type_usb"))[0], "speakers")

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
            backend._start_spare = lambda: None
            self.addAsyncCleanup(backend.close)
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

    async def test_hello_carries_cues_opening_to_the_bridge(self):
        ws = FakeSocket()
        class Session:
            async def ws_connect(self, *a, **kw): return ws
            async def close(self): pass
        with patch.object(aiohttp, "ClientSession", Session, create=True):
            backend = puck.PuckBackend("fake", opening="Hi. Nothing needs you right now.")
            await backend.warm()
            self.assertEqual(ws.sent[0]["opening"], "Hi. Nothing needs you right now.")
            await backend.close()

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
            await backend.set_mode("verbatim")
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
