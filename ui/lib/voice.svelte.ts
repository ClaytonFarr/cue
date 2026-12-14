import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { PipecatClient } from '@pipecat-ai/client-js';
import { api, BASE, BROWSER_SPEECH, store } from './api.ts';
import { speechMeter as browserMeter } from './browser-speech.svelte.ts';
import { confirmAction } from './dialog.svelte.ts';
import { wire, type Attachment } from './files.ts';
import { coordinatorCall } from './coordinator-call.ts';
import type { CoordinatorControls } from './coordinator-controls.ts';
import type { StageChoice } from './cue-screen.ts';

/**
 * One same-destination call at a time, shared across views (docs/voice-input-design.md).
 * The audio goes over WebRTC to the local voice process; the signalling goes through the client
 * server (`/api/voice/offer`). The voice process sends the call state and each spoken line on the data channel.
 */

export type CallState = 'idle' | 'preparing' | 'connecting' | 'listening' | 'hearing' | 'speaking' | 'working' | 'error';
export type Line = { who: 'you' | 'puck'; text: string; at: number };
export type Mode = 'condensed' | 'verbatim';
/** `show`: the source report. Talk chooses one block from it. */
export type Ask = { id?: string; project: { id: string | null; name: string } | null; title: string; question?: string; show?: string;
  binding?: string; message?: string; revision?: string };
export type CallTarget = ({ kind: 'puck' | 'chat' | 'space' | 'new'; thread: string | null } |
  { kind: 'coordinator'; thread: null; ask: Ask | null; binding: string; onDraft: (askId: string | null, text: string, binding: string) => void }) & {
  title: string; newChat?: { where: string; dir?: string; project?: string; model?: string; effort?: string; fast?: boolean };
  /** The project it belongs to, for Talk mode's colour and label, when the Work list does not name it. */
  project?: { id: string; name: string };
  /** Cue's first spoken line (Talk on Home: what is on deck); Puck's chat sees it with the first turn. */
  opening?: string;
  /** Home's asks in order, for Talk mode's header and colour: the first is in focus, and the talk moves it. */
  asks?: Ask[];
  /** What is on deck (Home's asks), sent with the first spoken turn of a call Cue opened. */
  deck?: string };
export const callLabels: Record<CallState, string> = { idle: '', preparing: 'Getting ready', connecting: 'Connecting', listening: 'Listening', hearing: 'Hearing you', speaking: 'Speaking', working: 'Working', error: 'Call failed' };

export const call = $state({
  state: 'idle' as CallState,
  error: null as string | null,
  /** The destination chat (set on first input for a new conversation). */
  thread: null as string | null,
  target: null as CallTarget | null,
  typedDraft: null as { text: string; files: Attachment[] } | null,
  shortening: false,
  mode: 'verbatim' as Mode,
  macVoice: store.get('voice:kokoro') === 'am_michael' ? 'am_michael' : 'af_heart',
  route: null as string | null,
  lines: [] as Line[],
  mics: [] as MediaDeviceInfo[],
  speakers: [] as MediaDeviceInfo[],
  mic: store.get('voice:mic') ?? '',
  speaker: store.get('voice:speaker') ?? '',
  /** Whether the engine lets the page pick the speaker (WebKit: only with setSinkId). */
  speakerPick: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
  muted: false,
  /** While preparing: the first call downloads the speech models once. */
  downloading: false,
  /** The first download's bytes so far and in all, from the helper; null when it does not know. */
  download: null as { bytes: number; total: number } | null,
  /** This start downloaded the models, so loading them takes longer than usual (about 15 s, not 3 s). */
  firstRun: false,
  /** The mic step of a start: none (the app already had it), asking (macOS's prompt is up) or allowed. */
  micPrompt: 'none' as 'none' | 'asking' | 'allowed',
  /** Talk mode, the full-window view of the call (ui/components/TalkMode.svelte). Every call opens it; Minimize keeps the call. */
  focus: false,
  /** The ask the call is on, the one thing Talk mode's header, the call bar, Home and the page agree on. In Cue it is
   *  the page he is on (an ask, or Home's null); the talk moves it by opening that ask (CueView). Elsewhere the talk
   *  sets it itself. */
  onAsk: null as Ask | null,
  // Manual chip choices (including hiding the block) outlive the modal, not the call.
  stageChoices: new SvelteMap<string, StageChoice>(),
  controls: null as CoordinatorControls | null,
  suspended: false,
});

let client: PipecatClient | null = null;
let coordinator: ReturnType<typeof coordinatorCall> | null = null;

/** Keep Home (null) distinct from Work or evidence that cannot safely receive a turn. */
export function suspendCoordinator() {
  if (!coordinator || call.target?.kind !== 'coordinator') return;
  call.suspended = true;
  call.controls = null;
  call.lines = [];
  call.onAsk = null;
  untrack(() => coordinator?.suspend());
}

export function setCoordinatorAsk(ask: Ask | null, controls: CoordinatorControls) {
  if (!coordinator || call.target?.kind !== 'coordinator') return;
  if (!controls.binding || (ask && (!ask.id || ask.binding !== controls.binding))) return suspendCoordinator();
  untrack(() => coordinator?.select(ask?.id ?? null, controls.binding));
  call.suspended = false;
  call.onAsk = ask;
  call.target.ask = ask;
  call.target.binding = controls.binding;
  call.controls = controls;
}

/** Capture before awaiting Discuss. Not a send, and never forwarded to Work. */
export function coordinatorReply(askId: string | null, binding: string | null) {
  return { playback: coordinator?.playback, speak: coordinator?.reply(askId, binding ?? '') ?? (() => {}) };
}

/** Where Talk mode's Puck flies in from: the call bar's Puck, measured as it is clicked (the bar is gone by then). */
export const flyFrom: { rect: DOMRect | null } = { rect: null };
/** Home shows the minimized call under its own Puck: the corner bar stays away while it does (Clayton, 2026-12-09). */
export const dock = $state({ home: false });
let session: string | null = null;
let onCallThread: (id: string) => void = () => {};
/** A returning composer takes ownership of the pending destination's draft handoff. */
export function followCallThread(target: CallTarget, onthread: (id: string) => void) {
  if (inCall() && !call.thread && !target.thread && call.target?.kind === target.kind) onCallThread = onthread;
}
export function bindThread(id: string) {
  if (call.target?.kind === 'coordinator' || id === call.thread) return;
  call.thread = id;
  if (call.target) call.target = { ...call.target, thread: id, kind: call.target.kind === 'new' ? 'chat' : call.target.kind };
  onCallThread(id);
}
export async function sendTypedToCall(text: string, files: Attachment[]) {
  if (call.target?.kind === 'coordinator') throw new Error('Use Discuss or Send in Cue');
  if (BROWSER_SPEECH) return void (await (await browserCall()).sendTypedToBrowserCall(text, files));
  if (!client?.connected || !session) throw new Error('Wait for the call to connect');
  const currentSession = session;
  const id = crypto.randomUUID();
  call.typedDraft = { text, files: [...files] };
  try {
    const result = await api<{ requestId: string; thread: string; error?: string }>('voice/typed',
      { session: currentSession, requestId: id, text, attachments: wire(files) });
    if (result.error) throw new Error(result.error);
    if (result.requestId !== id || !result.thread) throw new Error('Invalid voice send acknowledgement');
    if (session !== currentSession) throw new Error('The call changed before acknowledgement. Check the chat before retrying.');
    bindThread(result.thread);
  } finally {
    call.typedDraft = null;
  }
}
/** The browser's local call (browser-call.svelte.ts), loaded with the first call. */
const browserCall = () => import('./browser-call.svelte.ts').catch(() => {
  // A failed module fetch (such as a 502 during a helper restart) stays failed until the page reloads.
  throw new Error('Cue could not load the call. Reload the page, then try again.');
});
/** Each call start and each hang-up counts up, so a start that was hung up on stops at its next step. */
let gen = 0;
/** Puck's voice: the transport hands over the remote track; the page plays it, so the page picks the speaker. */
let audio: HTMLAudioElement | null = null;
let cuePlayback = false;
/** Puck's loudness for Talk mode's motion. The context is made during the click that starts the call, since WebKit
 *  keeps a context made later suspended. It only measures: the audio element plays the voice. */
let meterContext: AudioContext | null = null;
let meter: AnalyserNode | null = null;
/** His own mic's loudness, so Talk mode's dots rise with his voice whatever the turn logic reports. */
let micMeter: AnalyserNode | null = null;
let micSource: MediaStreamAudioSourceNode | null = null;
function listenTo(track: MediaStreamTrack) {
  // The transport reports the mic again on each unmute or mic change: the old meter goes.
  micSource?.disconnect(); micSource = null; micMeter = null;
  try {
    if (!meterContext) return;
    micMeter = meterContext.createAnalyser();
    micMeter.fftSize = 512;
    micSource = meterContext.createMediaStreamSource(new MediaStream([track]));
    micSource.connect(micMeter);
  } catch { micMeter = null; }
}
export const micLevel = () => speechLevel(micMeter);
function play(track: MediaStreamTrack) {
  audio ??= Object.assign(document.createElement('audio'), { autoplay: true });
  audio.muted = !!coordinator && !cuePlayback;
  audio.srcObject = new MediaStream([track]);
  if (call.speaker && call.speakerPick) (audio as any).setSinkId(call.speaker).catch(() => {});
  audio.play().catch(() => {});
  try {
    if (meterContext) {
      meter = meterContext.createAnalyser();
      // About 21 ms at 48 kHz, fine enough for the mouth's vowel reading; little smoothing, so syllables show.
      meter.fftSize = 1024;
      meter.smoothingTimeConstant = 0.3;
      meterContext.createMediaStreamSource(new MediaStream([track])).connect(meter);
    }
  } catch {
    meter = null; // Talk mode falls back to a speaking rhythm
  }
}
/** The analyser on Puck's reply, for his mouth (ui/lib/mouth.ts); null when the reply cannot be measured here. */
export const speechAnalyser = () => (BROWSER_SPEECH ? browserMeter() : meter);
const samples = new Float32Array(512);
/** 0 to 1, how loud the reply is right now; null when it cannot be measured here. */
export function speechLevel(analyser: AnalyserNode | null = BROWSER_SPEECH ? browserMeter() : meter): number | null {
  // A suspended context reads silence: Talk mode then uses its speaking rhythm instead.
  if (!analyser || analyser.context.state !== 'running') return null;
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}
let working = false;
let userTalking = false;
let botTalking = false;
// Pipecat says the bot stopped at each pause between Puck's phrases; held this long, those pauses do not flash
// "Working" while he is still answering (Clayton, 2026-12-09).
const BOT_PAUSE_MS = 900;
let botPause: ReturnType<typeof setTimeout> | undefined;

function show() {
  // Coordinator state arrives on the revision-tagged data channel, not unbound RTC events.
  if (coordinator || !client || call.state === 'error' || call.state === 'idle') return;
  call.state = userTalking ? 'hearing' : botTalking ? 'speaking' : working ? 'working' : 'listening';
}

/** Asks for the mic unless it is already allowed; the stream closes at once (the call opens its own). macOS asks
 *  once for the app, so this prompts only on the first call. */
async function micAllowed() {
  // Named mics mean the page already has the permission (labels need it), so a warm call opens no extra stream.
  try { if ((await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === 'audioinput' && d.label)) return; } catch {}
  try { if ((await navigator.permissions.query({ name: 'microphone' as PermissionName })).state === 'granted') return; } catch {}
  // The step shows only when the mic takes a moment, which is macOS's prompt: a permission the page simply could
  // not see (WebKit after a relaunch) opens at once and shows no checklist.
  const asking = setTimeout(() => (call.micPrompt = 'asking'), 400);
  try {
    (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
    if (call.micPrompt === 'asking') call.micPrompt = 'allowed';
  } catch (e: any) {
    if (e?.name !== 'NotAllowedError') throw e;
    throw new Error('Cue cannot use the microphone. Allow it in System Settings › Privacy & Security › Microphone, then call again.');
  } finally {
    clearTimeout(asking);
  }
}

/** Lists mics and speakers. Labels need the mic permission, so a list before the first call may be unnamed. */
export async function loadDevices() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    call.mics = all.filter((d) => d.kind === 'audioinput' && d.deviceId);
    call.speakers = all.filter((d) => d.kind === 'audiooutput' && d.deviceId);
  } catch {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts a call at this destination; a new conversation is created only on its first input. */
export async function startCall(target: CallTarget, onthread: (id: string) => void = () => {}) {
  if (target.kind === 'coordinator' && (!target.binding || (target.ask && (!target.ask.id || target.ask.binding !== target.binding)))) return;
  if (!BROWSER_SPEECH && !meterContext) try { meterContext = new AudioContext(); } catch {}
  void meterContext?.resume().catch(() => {});
  if (inCall()) {
    if (call.thread === target.thread && call.target?.kind === target.kind) {
      return void (call.focus = true);
    }
    if (!(await confirmAction({ title: 'Switch Calls?', body: `End the call with ${call.target?.title ?? 'this chat'} and call ${target.title}?`, action: 'End and Call', danger: true }))) return;
    await endCall();
  }
  const thread = target.thread;
  call.stageChoices.clear();
  call.suspended = false;
  call.controls = null;
  cuePlayback = false;
  call.onAsk = target.kind === 'coordinator' ? target.ask : null;
  coordinator?.close();
  const cue = coordinator = target.kind === 'coordinator' ? coordinatorCall(target.ask?.id ?? null, target.binding, target.onDraft) : null;
  if (target.kind === 'coordinator' && target.opening) cue?.reply(target.ask?.id ?? null, target.binding)(target.opening);
  const my = ++gen;
  const callSession = crypto.randomUUID();
  const voice = call.macVoice;
  session = callSession;
  onCallThread = onthread;
  const gone = () => my !== gen;
  let c: PipecatClient | null = null;
  call.error = null;
  call.lines = [];
  call.thread = thread;
  call.target = { ...target };
  call.state = 'preparing';
  call.downloading = call.firstRun = false;
  call.download = null;
  call.micPrompt = 'none';
  call.focus = true;
  working = userTalking = botTalking = false;
  clearTimeout(botPause);
  // How long each step of the start took, for the call log (voice/evals/call_timings.py).
  const t0 = performance.now(), start: Record<string, number | boolean> = {};
  const mark = (k: string) => (start[k] = Math.round(performance.now() - t0) / 1000);
  if (BROWSER_SPEECH) {
    try {
      if (!(await (await browserCall()).startBrowserCall(target, gone, cue)) && !gone()) await endCall();
    } catch (e: any) {
      if (gone()) return;
      cue?.close();
      call.controls = null;
      call.state = 'error';
      call.error = e?.message ?? String(e);
    }
    return;
  }
  try {
    // The voice process starts on the first call; its first start loads the models. It exits 5 s after the last
    // contact when no call runs (voice/server.py), so this runs again just before the offer.
    const ready = async () => {
      let s = await api<{ state: string; error?: string; downloading?: boolean; bytes?: number; total?: number; shortening?: boolean }>('voice/warm', {});
      for (let i = 0; s.state !== 'ready'; i++) {
        if (refused) throw refused;
        call.downloading = Boolean(s.downloading);
        call.download = s.downloading && s.total ? { bytes: s.bytes ?? 0, total: s.total } : null;
        if (s.downloading) start.downloaded = call.firstRun = true;
        if (s.state === 'error') throw new Error(s.error ?? 'The voice process failed to start');
        if (i > 3600) throw new Error('The voice process did not start in 15 minutes');
        await sleep(250); // the models load in about 3.5 s; a 1 s poll added up to 1 s
        if (gone()) return false;
        s = await api('voice/warm', {});
        // The process exited (such as its idle exit) between the start and this check: start it again.
        if (s.state === 'off') s = await api('voice/start', {});
      }
      if (!gone()) applyShortening(s.shortening === true);
      return !gone();
    };
    // The mic prompt and Pipecat's code come while the models start, not after them (2026-12-09: on Clayton's
    // first call the prompt appeared only once the models were ready, then the call waited again).
    const allowed = micAllowed().then(() => mark('mic_s'));
    const modules = Promise.all([import('@pipecat-ai/client-js'), import('@pipecat-ai/small-webrtc-transport')])
      .then((m) => (mark('modules_s'), m));
    let refused: Error | null = null; // a refused mic ends the start at once, not after the models load
    allowed.catch((e) => (refused = e)); modules.catch(() => {});
    if (!(await ready())) return;
    mark('voice_ready_s');
    call.downloading = false;
    call.state = 'connecting';
    await allowed;
    const [{ PipecatClient }, { SmallWebRTCTransport }] = await modules;
    if (gone()) return;
    const transport = new SmallWebRTCTransport({ waitForICEGathering: false });
    c = new PipecatClient({
      transport,
      enableMic: true,
      enableCam: false,
      callbacks: {
        onServerMessage: (m: any) => {
          if (gone()) return;
          if (m?.type === 'voice-error') {
            call.state = 'error';
            call.error = m.error || 'The call failed';
            void endCall();
            return;
          }
          if (cue) {
            const state = cue.message(m);
            if (state === 'interrupted') {
              cuePlayback = false;
              if (audio) audio.muted = true;
            }
            if (state === 'speaking' || state === 'listening' || state === 'hearing') call.state = state;
          } else if (m?.type === 'voice-state') {
            call.mode = call.shortening && m.mode === 'condensed' ? 'condensed' : 'verbatim';
            call.route = m.route;
            working = m.state === 'working';
            if (m.thread && m.thread !== call.thread) {
              bindThread(m.thread);
            }
            show();
          } else if (m?.type === 'voice-line') {
            call.lines = [...call.lines.slice(-49), { who: m.who, text: m.text, at: m.at * 1000 }];
          }
        },
        onUserStartedSpeaking: () => ((userTalking = true), show()),
        onUserStoppedSpeaking: () => ((userTalking = false), show()),
        onBotStartedSpeaking: () => { clearTimeout(botPause); botTalking = true; show(); },
        onBotStoppedSpeaking: () => { clearTimeout(botPause); botPause = setTimeout(() => { botTalking = false; show(); }, BOT_PAUSE_MS); },
        onTrackStarted: (track: MediaStreamTrack, p?: { local?: boolean }) => {
          if (gone()) return;
          if (track.kind === 'audio') { if (p?.local) listenTo(track); else play(track); }
        },
        // While connecting, a failed connect rejects below and shows the reason.
        onDisconnected: () => {
          if (client !== c || gone()) return;
          call.state = 'error';
          call.error = 'The call disconnected. Call again to reconnect.';
          void endCall();
        },
      },
    });
    client = c;
    await c.initDevices();
    mark('devices_s');
    if (gone()) throw new Error('ended');
    // A mic prompt can outlast the voice process's 5 s hold: make sure it still runs (a health check holds it again).
    if (!(await ready())) throw new Error('ended');
    if (call.mic) c.updateMic(call.mic);
    await c.connect({
      webrtcRequestParams: {
        endpoint: `${BASE}api/voice/offer`,
        requestData: cue ? { kind: 'coordinator' } : { ...target, session: callSession, mode: call.mode, voice, route: 'auto', output: speakerLabel() },
      },
    } as any);
    if (gone()) throw new Error('ended');
    mark('listening_s');
    call.state = 'listening';
    cue?.connect((text, epoch, revision) => {
      cuePlayback = true;
      if (audio) audio.muted = false;
      c?.sendClientMessage('cue-speak', { text, epoch, revision, voice });
    }, (revision, suspended) => {
      // Silence buffered WebRTC audio immediately; only a new bound reply can unmute it.
      cuePlayback = false;
      if (audio) audio.muted = true;
      call.state = 'listening';
      c?.sendClientMessage('cue-focus', { revision });
      c?.enableMic(!suspended && !call.muted);
    });
    show();
    await loadDevices();
    // For the session log: the devices this call really uses.
    const track = (c.tracks() as any)?.local?.audio as MediaStreamTrack | undefined;
    c.sendClientMessage('devices', { mic: track?.label ?? null, micState: track?.readyState ?? null, micMuted: track?.muted ?? null, speaker: speakerLabel(), agent: navigator.userAgent, start });
  } catch (e: any) {
    await c?.disconnect().catch(() => {});
    if (gone()) return; // hung up while starting: endCall already set the state
    client = null;
    cue?.close();
    call.controls = null;
    call.state = 'error';
    call.error = e?.message ?? String(e);
  }
}

function speakerLabel() {
  return call.speakers.find((d) => d.deviceId === call.speaker)?.label ?? null;
}

export async function endCall() {
  gen++;
  coordinator?.close();
  coordinator = null;
  call.stageChoices.clear();
  call.controls = null;
  call.suspended = false;
  if (audio) audio.srcObject = null;
  clearTimeout(botPause);
  session = null;
  const c = client;
  client = null;
  if (call.state !== 'error') call.state = 'idle', call.focus = false;
  call.muted = false;
  call.micPrompt = 'none';
  meter = null; micMeter = null; micSource?.disconnect(); micSource = null;
  void meterContext?.suspend().catch(() => {}); // startCall resumes it
  if (BROWSER_SPEECH) await browserCall().then((b) => b.endBrowserCall(), () => {});
  await c?.disconnect().catch(() => {});
}

/** A refused account must leave no call destination, transcript or authored payload in shared UI state. */
export function purgeCall() {
  void endCall();
  onCallThread = () => {};
  call.thread = call.target = call.typedDraft = null;
  call.onAsk = null;
  call.lines = [];
  call.error = null;
  call.route = null;
  call.state = 'idle';
  call.focus = false;
}

export function applyShortening(enabled: boolean) {
  call.shortening = enabled;
  call.mode = enabled && store.get('voice:mode') === 'condensed' ? 'condensed' : 'verbatim';
  coordinator?.setPlayback(call.mode);
}

export function setMode(mode: Mode) {
  if (!call.shortening) return;
  call.mode = mode;
  coordinator?.setPlayback(mode);
  store.set('voice:mode', mode);
  // Before the call is connected, the mode goes with the offer instead.
  if (client?.connected) client.sendClientMessage('set-mode', { mode });
}

export function setMacVoice(id: string) {
  call.macVoice = id === 'am_michael' ? id : 'af_heart';
  store.set('voice:kokoro', call.macVoice);
}

export function setMic(id: string) {
  call.mic = id;
  store.set('voice:mic', id);
  client?.updateMic(id);
}

export function setSpeaker(id: string) {
  call.speaker = id;
  store.set('voice:speaker', id);
  if (call.speakerPick && audio) (audio as any).setSinkId(id).catch(() => {});
}

export function toggleMute() {
  call.muted = !call.muted;
  client?.enableMic(!call.muted && !call.suspended);
  if (BROWSER_SPEECH) void browserCall().then((b) => b.muteBrowserCall(call.muted), () => {});
}

export const inCall = () => call.state !== 'idle' && call.state !== 'error';
let prewarmed = 0;
/** The pointer reached the mic or Talk: load the Mac speech models now, so the click starts at once. Not the first download. */
export function prewarmVoice() {
  if (BROWSER_SPEECH || inCall() || Date.now() - prewarmed < 30_000) return;
  prewarmed = Date.now();
  void api('voice/start', { prewarm: true }).catch(() => {});
}
/** The call's state in a few words, the same in Talk mode, the floating bar and the composer. */
export const callStatus = () => call.error || (call.suspended ? 'Paused' : call.muted ? 'Muted' : call.micPrompt === 'asking' ? 'Allow the microphone' : call.state === 'preparing' && call.downloading ? 'Downloading speech models' : callLabels[call.state]);
const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The ask the talk is on, for Talk mode, the call bar and Home: none at first, so Puck orients before any topic shows
 * (Clayton, 2026-12-09). The newest line that names an ask under discussion puts it in focus. No model reads the talk:
 * a plain match on Home's own words.
 * - An ask is named by its whole title, or by a capitalized title word (a name such as "Mercury" or "IDeaS") said
 *   with the same capitals mid-sentence, or by its project when that project has only this ask.
 * - In Puck's lines a name that follows "next", "then", "after that" and the like is upcoming, not under
 *   discussion (O, Clayton's call at 12:28 on 2026-12-09: Puck talked about Mercury, said he would cover IDeaS next,
 *   and the header jumped to IDeaS). His own lines move the focus wherever they point.
 * - Of several asks in one line, the first one named wins; the ask already in focus stays when the line names it.
 * - Cue's own opening, which lists the deck, never sets a focus. */
// The last ask the talk named, kept per call: the lines keep only the last 50, and an old mention must not fall out.
// Each line is decided once (its key): scanning again must not re-apply "move off the kept ask" and flip between two asks.
let lastFocus: { target: CallTarget | null; ask: Ask | null; key: string } = { target: null, ask: null, key: '' };
const UPCOMING = /\b(next|then|after that|afterwards|later|after this|also|another|second|move on to|come back to|we can get to|get to)\W+(?:\w+\W+){0,4}$/i;
function mentions(text: string, ask: Ask, asks: Ask[]): number[] {
  const at: number[] = [], low = text.toLowerCase();
  const title = ask.title.trim();
  const tp = plain(title);
  if (tp.length > 2) { const re = new RegExp(`\\b${tp.split(' ').map(esc).join('\\W+')}\\b`, 'gi'); for (const m of text.matchAll(re)) at.push(m.index ?? 0); }
  for (const w of title.split(/\s+/)) {
    const word = w.replace(/[^\p{L}\p{N}]/gu, '');
    // A name: capitalized, at least 4 letters, and not a plain word of another ask's title.
    if (word.length < 4 || APP_WORDS.test(word) || !/^\p{Lu}/u.test(word) || asks.some((o) => o !== ask && o.title.toLowerCase().includes(word.toLowerCase()))) continue;
    for (const m of text.matchAll(new RegExp(`\\b${esc(word)}\\b`, 'g'))) {
      const i = m.index ?? 0;
      // Mid-sentence only: at a sentence start any word has a capital.
      if (i > 0 && !/[.!?]\s*$/.test(text.slice(0, i)) && !/^\s*$/.test(text.slice(0, i))) at.push(i);
    }
  }
  // A project names its one ask only when the line names no ask by title ("In Cue, the Mercury examples" is Mercury).
  const project = ask.project?.name;
  const named = (o: Ask) => o !== ask && plain(o.title).length > 2 && ` ${plain(text)} `.includes(` ${plain(o.title)} `);
  if (!at.length && !asks.some(named) && project && plain(project).length > 2 && !APP_WORDS.test(plain(project)) && asks.filter((o) => o.project?.name === project).length === 1)
    for (const m of low.matchAll(new RegExp(`\\b${plain(project).split(' ').map(esc).join('\\W+')}\\b`, 'g'))) at.push(m.index ?? 0);
  return at.sort((a, b) => a - b);
}
// Cue's own words, which Puck says all the time: never a name for an ask.
const APP_WORDS = /^(talk|home|puck|cue|work|space|chat|amp)$/i;
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function talkAsk() {
  const asks = call.target?.asks ?? [];
  const opening = plain(call.target?.opening ?? '');
  const kept = lastFocus.target === call.target ? lastFocus.ask : null;
  for (let n = call.lines.length - 1; n >= 0; n--) {
    const line = call.lines[n], p = plain(line.text), key = `${line.at}:${line.who}:${line.text}`;
    if (kept && key === lastFocus.key) return kept;
    if (line.who === 'puck' && opening && p && ` ${opening} `.includes(` ${p} `)) continue;
    const found = asks.map((a) => ({ a, at: mentions(line.text, a, asks).filter((i) => line.who === 'you' || !UPCOMING.test(line.text.slice(0, i))) }))
      .filter((f) => f.at.length).sort((x, y) => x.at[0] - y.at[0]);
    if (!found.length) continue;
    // His own words move the focus to a newly named ask; Puck's keep the ask in focus when they name it.
    const ask = line.who === 'you' ? (found.find((f) => f.a !== kept) ?? found[0]).a : kept && found.some((f) => f.a === kept) ? kept : found[0].a;
    lastFocus = { target: call.target, ask, key };
    return ask;
  }
  return kept;
}

/** The ask the call is on (call.onAsk). */
export const callFocus = () => call.onAsk;
/** Who acts when the talk turns to an ask: Cue opens it (and its page then sets call.onAsk); with no host the talk
 *  sets call.onAsk itself. A host may decline, so the header never shows an ask the page does not. */
let focusHost: ((ask: Ask) => void) | null = null;
export function setFocusHost(host: ((ask: Ask) => void) | null) { focusHost = host; }
// Only a change in what the talk names acts: going back to Home is not undone by an older line.
let proposed: { target: CallTarget | null; ask: Ask | null } = { target: null, ask: null };
$effect.root(() => {
  $effect(() => {
    if (call.target?.kind === 'coordinator') return;
    const ask = talkAsk(), target = call.target;
    if (!ask || (proposed.target === target && proposed.ask === ask)) return;
    proposed = { target, ask };
    untrack(() => (focusHost ? focusHost(ask) : (call.onAsk = ask)));
  });
});
