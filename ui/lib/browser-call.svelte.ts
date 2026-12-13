import { untrack } from 'svelte';
import { api } from './api.ts';
import { confirmAction } from './dialog.svelte.ts';
import { wire, type Attachment } from './files.ts';
import { markdown } from './markdown.ts';
import { ThreadState, type Message } from './thread.svelte.ts';
import { bindThread, call, type CallTarget } from './voice.svelte.ts';
import type { coordinatorCall } from './coordinator-call.ts';
import { availability, browserSpeech, localRecognition, speak, speechEngine, spokenText, stopSpeech, type Recognition } from './browser-speech.svelte.ts';
import { transcribe } from './browser-stt.svelte.ts';
import { dbfs, openMic, type Mic } from './mic.ts';
import { TurnTaker } from './turn-taking.ts';
import { TURN_BYTES, mb, turnModelsCached } from './voice-models.ts';

/**
 * The browser's hands-free call, all on this device (docs/voice-input-design.md): the mic goes to Silero VAD and
 * Smart Turn (turn.worker.ts) and the Mac call's turn rules (turn-taking.ts); a finished turn's words come from the
 * recognizer chosen in Settings (Chrome's by default, Parakeet when turned on) and go through the chat's normal send
 * route, as typing would; the agent's final answer is read aloud with the chosen voice. Speech that starts while it
 * reads stops the reading (barge-in).
 */

/** Loudness gate in dBFS (I: not tuned on a real microphone). While the agent talks, quieter sound is echo. */
const OPEN_GATE = -Infinity, SPEAKING_GATE = -45;

class TurnWorker {
  private worker = new Worker(new URL('./turn.worker.ts', import.meta.url), { type: 'module' });
  private next = 0;
  private waiting = new Map<number, { resolve: (data: any) => void; reject: (error: Error) => void }>();
  constructor() {
    this.worker.onmessage = ({ data }) => {
      const w = this.waiting.get(data.id);
      if (!w) return;
      this.waiting.delete(data.id);
      if (data.type === 'error') w.reject(new Error(data.error)); else w.resolve(data);
    };
    this.worker.onerror = (e) => this.stop(new Error(e.message || 'The turn-taking models stopped'));
  }
  ask(message: Record<string, unknown>): Promise<any> {
    const id = ++this.next;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.worker.postMessage({ ...message, id }); });
  }
  reset() { this.worker.postMessage({ type: 'reset' }); }
  stop(error = new Error('The call ended')) {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.reject(error);
    this.waiting.clear();
  }
}

/**
 * Chrome's on-device recognizer for a call. It listens to the same echo-cancelled mic track the whole call and keeps
 * its final results; a turn's words are the finals since the last turn ended. (I: start(track) and its timing are
 * not checked on a real microphone.)
 */
class ChromeWords {
  private rec: Recognition;
  private finals: string[] = [];
  private from = 0;
  private interim = false;
  private live = true;
  private settled: (() => void)[] = [];
  constructor(private track: MediaStreamTrack, private onerror: (error: Error) => void) {
    this.rec = localRecognition().recognition;
    Object.assign(this.rec, { lang: 'en-US', continuous: true, interimResults: true });
    this.rec.onresult = (event) => {
      this.interim = false;
      for (let i = 0; i < event.results.length; i++) {
        if (event.results[i].isFinal) this.finals[this.base + i] = event.results[i][0].transcript.trim();
        else this.interim = true;
      }
      if (!this.interim) { this.settled.forEach((f) => f()); this.settled = []; }
    };
    // Any error but silence or our own abort stops recognition for good: the call ends and says why.
    this.rec.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted' || !this.live) return;
      this.stop(); this.onerror(new Error(`Chrome speech recognition stopped: ${event.error}`));
    };
    // Continuous recognition still ends on its own at times: start again, after the results it had.
    this.rec.onend = () => { if (this.live) { this.base = this.finals.length; this.interim = false; this.begin(); } };
    this.begin();
  }
  private base = 0;
  private begin() {
    try { this.rec.start(this.track); }
    catch (error) { this.stop(); this.onerror(error instanceof Error ? error : new Error(String(error))); }
  }
  /** The words since the last turn, once Chrome has finished the speech it heard (at most 1.5 s). */
  async words(): Promise<string> {
    if (this.interim) await new Promise<void>((resolve) => { this.settled.push(resolve); setTimeout(resolve, 1500); });
    return this.finals.slice(this.from).filter(Boolean).join(' ');
  }
  /** A turn ended, or the agent's speech began: later words start a new turn. */
  mark() { this.from = this.finals.length; }
  stop() {
    this.live = false;
    this.rec.onresult = this.rec.onerror = this.rec.onend = null;
    try { this.rec.abort(); } catch {}
  }
}

class Session {
  mic: Mic | null = null;
  frames = Promise.resolve();
  thread: ThreadState | null = null;
  unwatch: (() => void) | null = null;
  /** The words of the last turn sent; its answer is read aloud when the agent finishes. Reactive: the watcher reads it. */
  pending = $state<string | null>(null);
  hearing = false;
  speaking = false;
  taker!: TurnTaker;
  chrome: ChromeWords | null = null;
  /** User messages already in the chat when the pending turn was sent: its answer follows a newer one. */
  seen = new Set<string>();
  /** The first turn's create request; later turns wait for it, so one call makes one chat. */
  creating: Promise<void> | null = null;
  engine: 'parakeet' | 'chrome' = 'chrome';
  /** Cue's opening line, until the first spoken turn carries it to Puck. */
  opening: string | null = null;
  deck: string | undefined;
  revision = 0;
  constructor(readonly models: TurnWorker, readonly cue: ReturnType<typeof coordinatorCall> | null) {}
}
let session: Session | null = null;

function show(s: Session) {
  if (s !== session || !['listening', 'hearing', 'speaking', 'working'].includes(call.state)) return;
  call.state = s.hearing ? 'hearing' : s.speaking ? 'speaking' : s.pending ? 'working' : 'listening';
}

/**
 * Starts the call; false when the person declined the download. Downloads only after a dialog that names each
 * model's size. `gone` turns true when the call is hung up while it starts.
 */
export async function startBrowserCall(target: CallTarget, gone: () => boolean, cue: ReturnType<typeof coordinatorCall> | null): Promise<boolean> {
  if ((target.kind === 'coordinator') !== Boolean(cue)) throw new Error('Invalid call target');
  const engine = await speechEngine();
  if (engine === 'chrome') {
    const { Ctor } = localRecognition();
    const pack = await availability(Ctor);
    if (pack !== 'available') throw new Error(pack === 'unavailable' ? 'This browser has no built-in dictation. Choose More Accurate in Settings › Voice › Dictation.'
      : 'Talk needs dictation. Turn on Built-In in Settings › Voice › Dictation.');
  }
  if (gone()) return true;
  if (!(await turnModelsCached()) && !(await confirmAction({ title: 'Download Turn-Taking Models?',
    body: `Calls run on this device. The first call downloads ${mb(TURN_BYTES)} to hear when you finish speaking.`, action: 'Download and Call' }))) return false;
  if (gone()) return true;
  const models = new TurnWorker();
  try {
    await models.ask({ type: 'load' });
    if (gone()) return models.stop(), true;
    const s = new Session(models, cue);
    const makeTaker = (draft = cue?.browserDraft()) => new TurnTaker({
      smartTurn: (audio) => models.ask({ type: 'turn', audio }).then((d) => d.probability),
      transcribe: (audio) => s.chrome ? s.chrome.words() : transcribe(audio),
    }, {
      onspeech: () => {
        s.hearing = true;
        cue?.interrupt();
        if (s.speaking && browserSpeech.key === 'call') stopSpeech();
        show(s);
      },
      onquiet: () => { s.hearing = false; show(s); },
      onturn: (text) => {
        s.hearing = false;
        s.chrome?.mark();
        if (draft) { draft(text); show(s); }
        else say(s, text, [], true).catch((e) => failTurn(s, e));
      },
      onerror: (e) => { s.hearing = false; failTurn(s, e); },
    });
    s.taker = makeTaker();
    session = s;
    if (call.thread) watch(s, call.thread);
    s.mic = await openMic((frame) => feed(s, frame), { deviceId: call.mic || undefined, echoCancellation: true });
    if (s !== session) { s.mic.stop(); return true; }
    if (engine === 'chrome' && !call.muted && !cue?.suspended) s.chrome = new ChromeWords(s.mic.track, (e) => failCall(s, e));
    if (s !== session) return true;
    s.engine = engine;
    s.mic.enabled = !call.muted && !cue?.suspended;
    call.state = 'listening';
    if (cue) {
      cue.connect(text => void reply(s, text), (_, suspended) => {
        if (s !== session || !s.mic) return;
        s.revision++;
        s.taker.reset(); s.models.reset(); s.hearing = false;
        s.taker = makeTaker();
        if (browserSpeech.key === 'call') stopSpeech();
        s.speaking = false;
        s.chrome?.stop(); s.chrome = null;
        s.mic.enabled = !suspended && !call.muted;
        if (s.mic.enabled && engine === 'chrome') s.chrome = new ChromeWords(s.mic.track, (e) => failCall(s, e));
        show(s);
        cue.browserQuiet(!suspended);
      });
      cue.browserQuiet(!cue.suspended && !s.speaking);
    } else if (target.opening) { s.opening = target.opening; s.deck = target.deck; void reply(s, target.opening); }
    return true;
  } catch (error) {
    if (session?.models === models) endBrowserCall(); else models.stop();
    throw error;
  }
}

function feed(s: Session, frame: Float32Array) {
  const revision = s.revision;
  s.frames = s.frames.then(async () => {
    if (s !== session || !s.mic?.enabled || revision !== s.revision) return;
    const { probability } = await s.models.ask({ type: 'vad', samples: frame });
    if (s !== session || !s.mic?.enabled || revision !== s.revision) return;
    s.taker.push(frame, probability, dbfs(frame));
    s.cue?.browserQuiet(!s.taker.active && !s.speaking);
  }).catch((error) => failCall(s, error));
}

/** The call cannot go on (the turn models or the recognizer stopped): it ends and shows why. */
function failCall(s: Session, error: unknown) {
  if (s !== session) return;
  endBrowserCall();
  call.muted = false;
  call.state = 'error';
  call.error = error instanceof Error ? error.message : String(error);
}

/** One turn failed (a send or a transcription): the call keeps listening and says why. */
function failTurn(s: Session, error: unknown) {
  if (s !== session) return;
  s.pending = null;
  call.lines = [...call.lines.slice(-49), { who: 'puck', text: `(${error instanceof Error ? error.message : String(error)})`, at: Date.now() }];
  show(s);
}

/** Sends one turn through the chat's normal routes; a new conversation is created by its first turn. */
async function say(s: Session, spoken: string, attachments: Attachment[] = [], byVoice = false) {
  if (s.cue) throw new Error('Use Discuss or Send in Cue');
  if (spoken) call.lines = [...call.lines.slice(-49), { who: 'you', text: spoken, at: Date.now() }];
  let text = spoken;
  // Taken now, so a second turn during the first one's send does not carry it again; a failed send puts it back.
  const opening = byVoice ? s.opening : null;
  if (opening) { text = `${spoken}\n\n${openedNote(opening, s.deck)}`; s.opening = null; }
  try {
    await send(s, spoken, text, attachments);
  } catch (e) {
    if (opening && s === session && !s.opening) s.opening = opening;
    throw e;
  }
}

async function send(s: Session, spoken: string, text: string, attachments: Attachment[]) {
  if (s.creating) await s.creating.catch(() => {});
  // The chat's history must be here before the snapshot, or an older identical message would look new.
  for (let i = 0; s.thread && !s.thread.loaded && i < 100 && s === session; i++) await new Promise((r) => setTimeout(r, 100));
  if (s !== session) return;
  s.seen = new Set((s.thread ? said(s.thread) : []).filter((m) => m.role === 'user').map((m) => m.id));
  s.pending = spoken || null;
  show(s);
  const target = call.target!;
  if (!call.thread) {
    const body = { text, attachments: wire(attachments) };
    const creating = api<{ id: string }>(target.kind === 'puck' ? 'puck' : 'chats', target.kind === 'puck' ? body : { ...target.newChat, ...body })
      .then((created) => { if (s !== session) return; bindThread(created.id); watch(s, created.id); });
    s.creating = creating;
    try { await creating; } finally { if (s.creating === creating) s.creating = null; }
  } else {
    const settings = await api<{ sendBehavior?: string }>('composer-settings');
    if (s !== session) return;
    await api(`chats/${call.thread}/send`, { text, attachments: wire(attachments), steer: settings.sendBehavior === 'steer' });
  }
}

/** The same note as the Mac bridge's `openedNote` (server/voice.ts), so Puck follows on from Cue's opening. */
const openedNote = (opening: string, deck?: string) => `(Said on a voice call in Cue, started from Home. Cue opened with: "${opening}"${deck ? ` On deck, in Home's order:\n${deck}\n` : ' '}Your reply is read aloud to me.)`;

/** Typed while the call is on: the same send, with no spoken line. Resolves with the chat it went to. */
export async function sendTypedToBrowserCall(text: string, files: Attachment[]) {
  const s = session;
  if (!s || call.state === 'preparing') throw new Error('Wait for the call to connect');
  await say(s, text, files);
  return call.thread;
}

/**
 * What a call hears from: a chat's messages, or for a Space its feed, where your post goes and its agent answers with
 * its `post` tool (the agent's own transcript is not what members see).
 */
function said(thread: ThreadState): Message[] {
  if (call.target?.kind !== 'space') return thread.messages;
  return (thread.spaceChat ?? []).map((p) => ({ id: p.messageId, role: p.author.type === 'agent' ? 'assistant' : 'user', content: p.content }));
}

const textOf = (m: Message) => m.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n\n');

/**
 * The final answer to the pending turn, once the agent is idle: the last assistant text after the person's message,
 * the newest user message that was not in the chat before the turn was sent and starts with its words (the server
 * appends attached text files to the same block).
 */
export function answerTo(messages: Message[], pending: string, seen: Set<string>, working: boolean): string | null {
  if (working) return null;
  const said = pending.trim();
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i].role === 'user' && !seen.has(messages[i].id) && textOf(messages[i]).trim().startsWith(said))) i--;
  if (i < 0) return null;
  const answer = messages.slice(i + 1).reverse().find((m) => m.role === 'assistant' && !m.streaming && textOf(m).trim());
  return answer ? textOf(answer) : null;
}

function watch(s: Session, id: string) {
  s.unwatch?.(); s.thread?.close();
  const thread = s.thread = new ThreadState(id);
  thread.connect();
  s.unwatch = $effect.root(() => {
    $effect(() => {
      // Reads the messages deeply, so it runs again as the answer streams in.
      if (!thread.loaded || !s.pending) return;
      const answer = answerTo(said(thread), s.pending, s.seen, thread.working);
      if (answer === null) return untrack(() => show(s));
      s.pending = null;
      untrack(() => void reply(s, spokenText(answer, markdown)));
    });
  });
}

async function reply(s: Session, text: string) {
  if (s !== session || !text) return show(s);
  const revision = s.revision;
  if (!s.cue) call.lines = [...call.lines.slice(-49), { who: 'puck', text, at: Date.now() }];
  s.speaking = true; s.taker.gate = SPEAKING_GATE; show(s);
  // Words Chrome hears from the speakers while the agent talks are not the person's.
  if (!s.taker.active) s.chrome?.mark();
  await speak(text, 'call');
  if (s !== session || revision !== s.revision) return;
  if (browserSpeech.key === 'call' && browserSpeech.error) call.error = browserSpeech.error;
  s.speaking = false; s.taker.gate = OPEN_GATE;
  if (!s.taker.active) s.chrome?.mark();
  show(s);
  s.cue?.browserQuiet(!s.taker.active);
}

export function muteBrowserCall(muted: boolean) {
  const s = session;
  if (!s?.mic) return;
  if (s.cue?.suspended) muted = true;
  s.mic.enabled = !muted;
  // Chrome's recognizer stops while muted and starts fresh after, so words from either side of a mute never join a turn.
  if (muted) {
    s.taker.reset(); s.models.reset(); s.hearing = false;
    s.chrome?.stop(); s.chrome = null;
  } else if (s.engine === 'chrome' && !s.chrome) s.chrome = new ChromeWords(s.mic.track, (e) => failCall(s, e));
  show(s);
}

export function endBrowserCall() {
  const s = session;
  session = null;
  if (!s) return;
  s.cue?.close();
  s.chrome?.stop();
  s.mic?.stop();
  s.taker.reset();
  s.models.stop();
  s.unwatch?.();
  s.thread?.close();
  if (browserSpeech.key === 'call') stopSpeech();
}
