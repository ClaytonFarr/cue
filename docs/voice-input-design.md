# Voice: design and current state

Status 2026-12-08. How dictation, calls and Read Aloud work in Cue, what is decided and what has been checked. Marks: **D** documented, **O** observed, **I** inferred or untested. Companion: [design system](design-system.md).

## Where voice runs

- **Mac app:** a local voice process (`voice/`, Python with MLX) runs Parakeet for words, Silero and Smart Turn for turn-taking, and Kokoro for speech. It needs an Apple Silicon Mac and `uv`, and starts on demand. This is the intended everyday path.
- **Browser (2026-12-09):** `pnpm dev` on a computer that is not a Mac, and Cue in an orb with an account, use Chrome's on-device speech, with opt-in local models (below). Nothing runs on the server: the models download from Hugging Face into the page. On a Mac, both the Mac app and `pnpm dev` use Mac voice (decided 2026-12-09 by the owner: a Mac gets Mac voice; the Mac app's WebKit view also has no on-device recognizer, I). The server picks by `process.platform`; one Mac page does not offer both. The `pnpm dev` checks of Chrome voice ran in the orb's Chromium, not on a real computer.
- **Developer preview:** no voice. Settings › Voice says so.

## Contract

Decided 2026-12-01, with later changes dated. It describes the Mac app; [the browser section](#browser-voice-chrome-by-default-opt-in-downloads-decided-2026-12-08) says where the browser differs.

- **Cue Home (2026-12-07, O own fake-API checks):** Cue's input uses the same services as Puck's composer. The mic adds words to the Home draft, or to the open ask's draft. It uses Mac Parakeet dictation in the app and Mac Parakeet in `pnpm dev` on a Mac, and browser dictation in `pnpm dev` elsewhere and in the orb. Talk (the hero button, the round button and Space on Home) starts an ordinary Puck call, shown in the existing floating call bar, while Cue stays on Home. Talk about one ask is not built and says so. Without voice it explains why: the fixture preview has no voice. Esc discards a dictation and keeps the draft; Send waits until dictation finishes. Physical mic and call checks were not run.
- Every ordinary composer (Puck, chats, a Space's main chat and New Chat) has separate **Dictate, Call and Send** controls, as in Amp, Claude and Gemini. Send never takes the mic's place, so you can always dictate more. No hold-to-send. Dictation adds text to the editable draft when stopped; sending is always separate. The implementation appends to the current draft, preserving edits made during transcription, rather than replacing a selection.
- A call sends each complete spoken turn to **the same destination and ordinary agent as typing**. `voice/front.py` is now a speech adapter, not a conversational front agent. There is no separate voice conversation, hidden voice instruction, warm-up message, independent answerer or extra broadcast. In a Space, the normal composer destination is one member-visible Space post; voice uses that same post path, not an additional agent-transcript append. The Space warning explains normal visibility, not a new broadcast feature.
- **Condensed** only summarizes the agent's completed written response for speech, each answer as soon as it finishes (2026-12-09). It used to wait until the agent went idle, but a spoken turn while the agent works steers it, so its run went on and the call said and showed nothing until it ended. The call reads "Working" until the agent is idle. A fresh renderer receives that response, not a separate conversation; it must preserve decisions, warnings, qualifications, questions and required actions. Failure falls back to filtered prose. **Verbatim** reads the response's prose without code, diffs, table cells, inline code or tool output. Neither mode changes the agent's written response. One mode preference applies everywhere.
- **New Chat creates nothing on Call alone.** The first spoken or typed input creates it with the selected runner/folder/model options, then the call follows that thread. Destination options are locked while that call is unbound. Existing chats are reused, never automatically titled or archived. Typed sends use authenticated HTTP into the same serialized bridge, so attachments are not limited by WebRTC message size. Drafts and files are cleared only after acknowledgement; a failed send transfers its draft and error to the destination. Spoken input does not silently send draft attachments.
- One call at a time survives navigation. Away from its composer, the floating bar is **top-right**, with return-to-chat, Mute and **End**. It reserves space above the view rather than covering its controls. Switching to another call asks for confirmation. **Escape never ends a call**; it discards dictation. Dictation is disabled while a call owns the microphone. Settings Stop confirms before ending a call.
- **Settings › Voice** shows only what works where the page runs (2026-12-08). In the Mac app and `pnpm dev` on a Mac: microphone, supported speaker selection, spoken replies (Short Summary or Full Reply), the voice process's state and memory, and Stop. With Chrome voice (`pnpm dev` off a Mac, or the orb), two groups, each a choice with a note under it. Dictation: Dictation Type, Built-In (Chrome's recognizer; a Turn On button only when Chrome must add its English pack) or More Accurate (Parakeet; choosing it does not download, its "Download · 405 MB" button does; choosing Built-In again deletes it). Reading Aloud: Voice Type, Built-In or Lifelike (Phonon, 65 MB; same pattern), then one Voice menu with Play Sample under it. No Ready labels and no sizes on the choices: Built-In needs nothing, and the size shows only on the Download button. Reading aloud itself stays a Read Aloud button on each reply; this only picks the voice. Calls have no Settings row: the first call asks before downloading its 11 MB turn models. The fixture preview says voice is not available. Developer wording (backend, Kokoro, fallback rules) is gone from the page. The mode chip in a call shares that setting. Shortcuts are ⇧⌘D for dictation and ⌃⇧/ to start a call; neither is a global dictation shortcut.
- Dictation records immediately while the helper warms, stops and transcribes automatically at **10 minutes**, and keeps a failed take for Retry or Discard. Send is disabled during recording/transcription. The page encodes bounded 16 kHz mono PCM WAV; the server validates the format and duration. Long input is transcribed in overlapping 20-second chunks with timestamp-aware merging, not one unbounded model allocation.
- **One shared Parakeet model/process** serves calls and dictation through serialized inference. MLX's buffer cache limit is **0**. Explicit warm requests hold startup/recording; health/status reads do not extend life. Dictation holds the process while working and for **60 seconds after completion**; call-only sessions retain the prompt idle exit. App quit still stops the process.

## Browser voice: Chrome by default, opt-in downloads (decided 2026-12-08)

**Decided:** the browser uses Chrome's own on-device dictation by default. Bigger local models are opt-in choices in Settings › Voice (each with its own Download) that say their size, offered only where they are clearly better. The hands-free call runs fully on the device and uses whatever is turned on. Cloud speech services are out. Kokoro is replaced. The target is desktop Google Chrome; other Chromium browsers, such as Dia, are not supported.

| Part | Default | Opt-in | Size (O, measured) | Why it is worth the download |
| --- | --- | --- | --- | --- |
| Dictation and call words | Chrome's on-device recognizer | More Accurate: Parakeet TDT 0.6B v2 on WebGPU (`parakeet.wgsl` 1.1.0) | 405 MB (fp16) or 441 MB (fp32, GPUs without shader-f16); only one downloads | D: about 6% word errors on the Open ASR leaderboard, 1.7% on LibriSpeech clean. Google publishes no figure for Chrome's recognizer. I: no side-by-side test on a real voice yet. |
| Spoken replies and Read Aloud | System voices | Lifelike: Phonon 31M (`phonon-tts` 0.8.2), WebGPU with a CPU fallback | 65 MB | O: the owner found the system voice unnatural. D: Phonon scores 1107 on Artificial Analysis against Kokoro's 1061, and runs about 3x faster than Kokoro on WebGPU, at a fifth of Kokoro's 326 MB. |
| Turn-taking in a call | Silero VAD plus Smart Turn v3.2, ONNX Runtime Web on the CPU | none: needed for a call | 11 MB, asked for on the first call | The Mac call's rules (`voice/pipeline.py`), so a thinking pause does not cut you off. |

**How it works:**
- Choosing More Accurate or Lifelike downloads nothing; its Download button does, and shows progress. Choosing Built-In again unloads the model and deletes its download. The choice is remembered for the page. More Accurate is disabled where WebGPU cannot run Parakeet.
- Dictation with Parakeet records the take, then transcribes it on Finish. With Chrome it is unchanged.
- The call (`ui/lib/browser-call.svelte.ts`) feeds 32 ms mic frames (echo cancellation on) to Silero, then to the turn rules (`ui/lib/turn-taking.ts`): speech starts after 0.2 s, and a stop of 0.2 s asks Smart Turn. Above 0.8 the turn ends. Otherwise it waits 3 s, or 0.8 s after a short complete phrase; new speech cancels the wait. Words come from Parakeet when it is on, or else from Chrome's recognizer, which listens for the whole call.
- Each turn goes through the chat's normal routes (`chats/:id/send`, or `chats`/`puck` for a new conversation), as typing does: the same agent, no separate voice brain. The agent's final answer is read aloud in full with the chosen voice; there is no local summarizer, so the Condensed/Verbatim chip is hidden. Code reads as "Code in the chat." Speech while it reads stops the reading. While it reads, sound below -45 dBFS does not count as speech.
- **Talk in a Space (2026-12-08):** each spoken turn is a Space post, as Post sends it, so the Space's members see what you say. The answer read aloud is the Space agent's latest post after yours once the agent is idle, not its own transcript; a turn it answers only in its transcript is not read aloud (I). O: the answer rule picked the right reply on the owner's real Space feed, waited while the agent worked, and ignored an older identical post. No live browser call to a Space has run yet.
- **First use (decided 2026-12-08):** when the mic or Talk needs something not yet on the device, a panel opens beside the button that was pressed, such as Home's big Talk or the composer's Talk, since WebKit does not focus a clicked button; a shortcut uses the focused control (`ui/components/VoiceSetup.svelte`, `ui/lib/voice-setup.svelte.ts`). It offers one choice, in Settings' words: turning on Built-In dictation (Chrome adds English once), or More Accurate dictation where Chrome cannot recognize on the device, plus the 11 MB turn-taking models for Talk. It shows the sizes and the download's progress, and then starts what was asked for. Hide keeps the download but does not start anything. Where nothing can work, it says to use desktop Chrome. A Voice Settings link opens Settings › Voice as the fallback. When everything is ready, the buttons work as before. O: in Chromium, Talk's panel downloaded the real turn-taking models and then started the call; Chrome's pack install was faked, because the orb cannot install it. O (2026-12-09): the same on a signed-out `pnpm dev` with Sample Data: the panel, the 11 MB download, the call reaching Chrome's recognizer (which stops with language-not-supported in the orb's Chromium), Settings › Voice, and Lifelike's 65 MB download and Play Sample.

**Evidence (O):** Smart Turn in ONNX Runtime Web (Chromium, wasm) gives 0.62/0.95 on the reference complete/incomplete clips, against 0.57/0.96 in Python onnxruntime; the log-mel port matches Pipecat to 7.6e-6. On synthetic speech in Chromium, the real worker and turn rules ended "Can you check the build logs for me?" as soon as speech stopped (0.98), and held "Let me think about … the build failure" through a 1.5 s pause (0.18) until the second half (0.89). Unit tests cover the 3 s and 0.8 s waits, the gate and mute. The worker builds into the production bundle.

**Not verified (I):** no real microphone, speakers or WebGPU adapter in the orb, so Parakeet and Phonon inference, echo and barge-in on speakers, the -45 dBFS gate, Chrome's `start(track)` and its finals timing in a call are untested. On the synthetic voice, Smart Turn wrongly judged the unfinished "I want you to look at the" complete (0.96 with its lead-in silence; 0.65 on the clip alone, 0.70 in Python), so that turn ended early. The flat synthetic voice lacks the trailing intonation Smart Turn reads, so real speech may differ; the Mac call uses the same model and threshold.

## Mac measurements

On a MacBook Air with 32 GB, with synthetic audio, not a real microphone (O):

| MLX cache limit | Short-take median | Physical footprint |
| --- | --- | --- |
| 0 | 262 ms | 2.02 GB |
| 128 MB | 208 ms | 2.13 GB |
| 1 GB | 219 ms | 2.78 GB |

A 600-second synthetic take transcribed in 20.17 s with a 2.04 GB footprint, which supports the ten-minute cap and the 60-second hold. Earlier measurements on a Mac Studio showed Parakeet alone at about 1.3 GB, and MLX's buffer cache adding 0.9 to 2.8 GB on top. That is why calls and dictation share one model and the cache limit is 0.

## Network boundary

HTTP binds to `127.0.0.1`, but calls are not loopback-only: WebRTC opened UDP LAN host sockets and mDNS on port 5353 (O), and macOS asked to let the Python process through the firewall. Dictation uses the local HTTP upload path; calls use WebRTC.

## What has been checked

Mac path, before the move to orb development (O; synthetic audio and a fake chat, no real Amp writes or microphone):

| Requirement | Executed check and result |
| --- | --- |
| Dictation preserves drafts and never sends | Chromium's real MediaRecorder, decode/resample and WAV path with synthetic input; append, retry, Escape discard and disabled Send passed with zero chat sends. Nine controller tests cover ownership, cancellation, double Stop and the ten-minute boundary. |
| Same destination and one creation | Bridge tests cover chat/Puck routing, one normal Space post, no warm turn, typed-first and speech-first creation races, archive errors and no agent cancellation on hang-up. |
| Large typed attachments and draft recovery | A 400 KB file crossed HTTP into the real Python call and fake chat. Success cleared the acknowledged draft; failure after early binding retained the file, later edits and error in the destination. Repeated after Settings navigation and return to New Chat. Destination controls were disabled while unbound. |
| Calls produce speech without speaking code | Real WebRTC, Parakeet and Kokoro with synthesized input and fake agent output. Three transcribed phrases reached the fake chat; spoken output retained both prose sentences and replaced its code block with “Code in the chat.” No real Amp chat was used. |
| Navigation and call controls | Browser checks passed floating End, microphone exclusion, Escape preserving the call and switch confirmation. Rendered light/dark composers, recording, retry, switch dialog and Settings were inspected; the floating bar does not cover Settings controls. |
| Memory and retention | The running helper on 4318 returned the exact synthetic transcript in 498 ms. Physical footprint was about 2.01 GB after transcription and 1.95 GB while retained; cache remained 0. Status polling every ten seconds did not keep it alive: ready at 50 seconds, off at 60 and 70 seconds. |

Not verified (I): a real microphone and speakers in the installed Mac app, delivery to a real Amp chat by voice, speech quality, echo cancellation and barge-in on speakers. The Mac voice code has not been re-checked on a Mac since development moved to an orb. In the browser, Chrome's on-device dictation worked in one session on the owner's Mac (O); the full composer and calls with a real microphone are not verified. Capability map rows for voice stay Built / No until they are.

## Later

- Vocabulary as a find-and-replace list from `amp config vocabulary`.
- Live words while dictating, which needs a streaming model.
- A list of keyboard shortcuts.
- Talk about one ask on Home.
