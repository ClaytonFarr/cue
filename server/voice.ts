import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { amp } from './amp/internal.ts';
import { messageId, threadSocket } from './amp/threadSocket.ts';
import { httpError, route } from './api.ts';
import { APP_ROOT, BASE, INSTANCE, LABEL_PREFIX, MODE, PATHS, PORT } from './config.ts';
import { readJSON, sendJSON } from './http.ts';
import { launchInstaller, speechCache, speechFiles } from './speech-install.ts';
import { jobInfo, jobPath, logFile, startJob, stopJob } from './supervisor.ts';

/**
 * Same-chat voice. Speech runs in a separate local process (Parakeet, Smart Turn and Kokoro). This file:
 * - starts that process as its own launchd job on the first call (the helper's and runner's jobs are unchanged);
 * - forwards the page's WebRTC signalling to it (`/api/voice/offer`), so the page talks only to this server;
 * - is its authenticated bridge (`/voice/puck`, protocol 2): transcripts go to the selected chat's normal
 *   agent, and only the spoken rendering changes with mode. No hidden instructions or warm-up turns.
 */

export const VOICE_PORT = Number(process.env.CUE_VOICE_PORT ?? 4319);
const LABEL = `${LABEL_PREFIX}.voice`;
/** The voice project: the live checkout's in the live app (a build folder holds no Python), else this repo's. */
const ROOT = MODE === 'live' ? PATHS.live : APP_ROOT;
const VOICE_DIR = path.join(ROOT, 'voice');
const BRIDGE = `ws://127.0.0.1:${PORT}/voice/puck`;
/** The bridge messages' version; voice/puck.py sends the same. The live app can run a newer voice/ than its server. */
const PROTOCOL = 2;
/**
 * The stamp belongs to the job's label, not to this server's home: `pnpm dev` keeps its records in ~/.cue-dev but
 * shares the usual copy's label (com.cue.voice) with the Mac app, so both must read one stamp, in ~/.cue. A test copy
 * (its own instance) and an install from before the rename have their own labels and keep the stamp in their home.
 */
const STAMP_DIR = INSTANCE || LABEL_PREFIX !== 'com.cue' ? PATHS.state : path.join(os.homedir(), '.cue', 'state');
const STAMP = path.join(STAMP_DIR, 'voice-job');
/** What the running job was started with: this server's bridge, the code's hash and the bridge key. */
type Stamp = { bridge: string; hash: string; key: string };
function stamp(): Stamp | null {
  try {
    return JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  } catch {
    return null;
  }
}

type Health = { ok: boolean; loaded: boolean; calls: number; exit_in?: number | null; memory?: unknown };
async function health(): Promise<Health | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${VOICE_PORT}/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? ((await r.json()) as Health) : null;
  } catch {
    return null;
  }
}

function uvPath() {
  for (const d of jobPath().split(':')) if (fs.existsSync(path.join(d, 'uv'))) return path.join(d, 'uv');
  return null;
}

/** A change to voice/, its lock file or the model cache restarts the job between calls. */
function codeHash() {
  const h = crypto.createHash('sha256').update(speechCache).update('\0');
  for (const f of fs.readdirSync(VOICE_DIR).filter((f) => f.endsWith('.py') || f === 'uv.lock').sort()) h.update(f).update(fs.readFileSync(path.join(VOICE_DIR, f)));
  return h.digest('hex').slice(0, 16);
}

const setupMessage = 'Install or repair speech models in Settings → Voice → Speech Models.';
/** Cheap preflight only. Neither a matching size nor a previous install proves integrity. */
function modelsPresent() {
  try {
    return speechFiles.every(({ model, revision, file, size }) => {
      const stat = fs.lstatSync(path.join(speechCache, revision, path.basename(model), file));
      return stat.isFile() && stat.size === size;
    });
  } catch { return false; }
}

let starting: Promise<void> | null = null;
let startError: string | null = null;
/** Only explicit setup installs models. Check them before starting a crash-restarting job. */
function ensureJob() {
  starting ??= (async () => {
    startError = null;
    if (!modelsPresent()) throw new Error(setupMessage);
    // The running job is reused while it serves this server and runs this code; a deploy that changed voice/
    // restarts it on the next call (never during one: a call holds no restart).
    if (!fs.existsSync(path.join(VOICE_DIR, 'server.py'))) throw new Error(`No voice project at ${VOICE_DIR}`);
    const h = await health();
    const was = stamp();
    const hash = codeHash();
    const ours = was?.bridge === BRIDGE;
    if (ours && was.hash === hash && (h || (await jobInfo(LABEL)).pid)) return; // running, or still loading its models
    if (h?.calls) {
      // Never restart during a call. Dev and live share the job: a call on the other server's bridge blocks this one.
      if (!ours) throw new Error('A call from another copy of the client is using the voice process. End it, then call again.');
      return; // the same server, older code: restart on a later call
    }
    const uv = uvPath();
    if (!uv) throw new Error('uv is not installed: brew install uv, or see https://docs.astral.sh/uv/');
    // Verify is read-only, including on a fresh machine. The loaders check again at use.
    const check = launchInstaller(ROOT, speechCache, jobPath(), 'verify');
    check.stdout.resume();
    const [code] = await once(check, 'close').catch(() => [null]);
    if (code !== 0) throw new Error(setupMessage);
    fs.mkdirSync(STAMP_DIR, { recursive: true });
    // bootout returns before the old process exits, and bootstrap fails while it is still loaded ("5: Input/output error").
    if ((await jobInfo(LABEL)).loaded) {
      // Another window or copy may have started a call during the checksum pass.
      if ((await health())?.calls) throw new Error('Voice is in a call. End it before restarting voice.');
      await stopJob(LABEL);
      for (let i = 0; i < 100 && (await jobInfo(LABEL)).loaded; i++) await new Promise((r) => setTimeout(r, 100));
    }
    const key = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(STAMP, JSON.stringify({ bridge: BRIDGE, hash, key } satisfies Stamp), { mode: 0o600 });
    fs.chmodSync(STAMP, 0o600); // the mode above applies only to a new file
    await startJob({
      label: LABEL,
      program: uv,
      args: ['run', '--frozen', '--project', VOICE_DIR, 'python', 'server.py', '--port', String(VOICE_PORT), '--bridge', BRIDGE],
      cwd: VOICE_DIR,
      env: { CUE_VOICE_KEY: key, PATH: jobPath(), HOME: process.env.HOME ?? '', CUE_HOME: PATHS.home, PYTHONUNBUFFERED: '1',
        CUE_SPEECH_MODEL_DIR: speechCache, HF_HUB_OFFLINE: '1' },
      keepAlive: 'crash',
    });
  })()
    .catch((e) => {
      startError = e.message;
    })
    .finally(() => (starting = null));
  return starting;
}

/** off: not started. starting: the job runs but the models are loading. ready. error: with the log's last lines. */
async function status(passive = false) {
  // While ensureJob runs, the old process can still answer: it may be about to restart.
  if (starting) return { state: 'starting' as const };
  // Settings owns verification status; a previous failed start may predate a repair.
  if (startError && !(passive && startError === setupMessage)) return { state: 'error' as const, error: startError, message: startError };
  const h = await health();
  if (h?.loaded) return { state: 'ready' as const, calls: h.calls, exitIn: h.exit_in ?? null, memory: h.memory };
  const job = await jobInfo(LABEL);
  if (job.pid) return { state: 'starting' as const };
  if (job.loaded && job.lastExit) {
    const tail = fs.existsSync(logFile(LABEL)) ? fs.readFileSync(logFile(LABEL), 'utf8').trim().split('\n').slice(-3).join('\n') : '';
    return { state: 'error' as const, error: `The voice process stopped (exit ${job.lastExit}). ${tail}` };
  }
  return { state: 'off' as const };
}

// Local opt-in only. The Python process checks the same file independently before rendering.
function shorteningEnabled() {
  try {
    const flag = path.join(PATHS.home, 'claude-speech');
    return fs.statSync(flag).isFile() && ['1', '1\n'].includes(fs.readFileSync(flag, 'utf8'));
  } catch { return false; }
}

route('GET', '/voice/status', async () => ({ ...await status(true), shortening: shorteningEnabled() }));
/** Browsers mark cross-site requests: another site's page must not start the voice process or a call. */
function sameSite(req: http.IncomingMessage) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw httpError(403, 'Only for the client page');
  if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw httpError(403, 'Only for the client page');
}
route('POST', '/voice/start', async (req) => {
  sameSite(req);
  // Hover must not bootstrap Python or initiate setup.
  const body: any = await readJSON(req).catch(() => ({}));
  if (!modelsPresent()) return { state: 'error', error: setupMessage, message: setupMessage };
  if (body?.prewarm && !fs.existsSync(path.join(VOICE_DIR, '.venv'))) return status();
  void ensureJob();
  return status();
});

route('POST', '/voice/warm', async (req, res) => {
  sameSite(req);
  await ensureJob();
  const state = await status();
  if (state.state !== 'ready') return state;
  try {
    const r = await fetch(`http://127.0.0.1:${VOICE_PORT}/warm`, { method: 'POST', signal: AbortSignal.timeout(2000) });
    const data = await r.json();
    sendJSON(res, r.status, { ...data, state: data.loaded ? 'ready' : 'starting', shortening: shorteningEnabled() });
  } catch {
    return { state: 'starting' };
  }
});
route('POST', '/voice/stop', async (req) => {
  sameSite(req);
  if (starting) await starting;
  await stopJob(LABEL);
  startError = null;
  return { state: 'off' };
});
export const WAV_MAX = 19_200_000 + 65_536; // ten minutes PCM plus bounded WAV metadata
export async function transcribeVoice(req: http.IncomingMessage, res: http.ServerResponse,
  deps = { ensureJob, status, fetch: globalThis.fetch }) {
  sameSite(req);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > WAV_MAX) throw httpError(413, 'Recording exceeds ten minutes');
    chunks.push(Buffer.from(chunk));
  }
  const wav = Buffer.concat(chunks);
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw httpError(400, 'Expected WAV audio');
  await deps.ensureJob();
  const state = await deps.status();
  if (state.state !== 'ready') return sendJSON(res, 503, state);
  try {
    const r = await deps.fetch(`http://127.0.0.1:${VOICE_PORT}/transcribe`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav, signal: AbortSignal.timeout(120_000) });
    sendJSON(res, r.status, await r.json());
  } catch {
    sendJSON(res, 503, { state: 'starting', error: 'Voice unavailable; keep the recording and retry' });
  }
}
route('POST', '/voice/transcribe', (req, res) => transcribeVoice(req, res));

// JSON/base64 attachments are not audio: keep their bound independent of the ten-minute PCM cap.
export const TYPED_MAX = 64 * 1024 * 1024;
export async function typedVoice(req: http.IncomingMessage, res: http.ServerResponse,
  deps = { fetch: globalThis.fetch, key: () => stamp()?.key }) {
  sameSite(req);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > TYPED_MAX) throw httpError(413, 'Typed attachments exceed 64 MiB');
    chunks.push(Buffer.from(chunk));
  }
  const body = Buffer.concat(chunks);
  let data: any;
  try { data = JSON.parse(body.toString('utf8')); }
  catch { throw httpError(400, 'Expected a JSON typed message'); }
  if (typeof data?.session !== 'string' || data.session.length < 16) throw httpError(400, 'Call session is required');
  const key = deps.key();
  if (!key) throw httpError(409, 'No active voice call');
  try {
    const r = await deps.fetch(`http://127.0.0.1:${VOICE_PORT}/typed`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Voice-Key': key }, body,
    });
    sendJSON(res, r.status, await r.json());
  } catch {
    sendJSON(res, 503, { error: 'Voice send acknowledgement unavailable. Check the chat before retrying.' });
  }
}
route('POST', '/voice/typed', (req, res) => typedVoice(req, res));

/** WebRTC signalling, forwarded as is: POST is the offer (the answer comes back), PATCH adds ICE candidates. */
async function forward(req: http.IncomingMessage, res: http.ServerResponse) {
  sameSite(req);
  const body = await readJSON(req);
  // Coordinator signalling names only the local pipeline. No chat, session, draft or evidence crosses this boundary.
  if (req.method === 'POST') {
    const data = body?.requestData;
    if (body?.request_data !== undefined || !['coordinator', 'puck', 'chat', 'space', 'new'].includes(data?.kind)) {
      throw httpError(400, 'Expected an explicit voice target');
    }
    if (data.kind === 'coordinator' && Object.keys(data).length !== 1) throw httpError(400, 'Invalid coordinator offer');
    if (data.kind !== 'coordinator' && !shorteningEnabled()) data.mode = 'verbatim';
  }
  try {
    const r = await fetch(`http://127.0.0.1:${VOICE_PORT}/offer`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    sendJSON(res, r.status, await r.json().catch(() => ({})));
  } catch {
    sendJSON(res, 503, { error: 'The voice process is not running' });
  }
}
route('POST', '/voice/offer', forward);
route('PATCH', '/voice/offer', forward);

// --- The Puck bridge -----------------------------------------------------------------------------------------

/** Added after the first spoken turn of each call, in the message itself, so the agent knows it is on a call and
 *  that its answer is heard, not read (2026-12-09: Puck said "I can't hear you" and that no call was running). Amp
 *  shows it in the chat; typed input in a call never gets it. */
export const VOICE_NOTE = '(Said on a voice call in Cue. Your reply is read aloud to me.)';
/** The first turn's note on a call Cue opened (Talk on Home): what Cue already said, so Puck follows on from it. */
export const openedNote = (opening: string, deck?: string) => `(Said on a voice call in Cue, started from Home. Cue opened with: "${opening}"${deck ? ` On deck, in Home's order:\n${deck}\n` : ' '}Your reply is read aloud to me.)`;

export class Bridge {
  private id = '';
  private target: any = null;
  private sending = Promise.resolve();
  private typedResults = new Map<string, unknown>();
  private busy = false;
  private seen = new Set<string>();
  private blocks = new Map<string, string>();
  private emitted = new Map<string, number>();
  private ended = new Set<string>();
  private any = false;
  private release: (() => void) | null = null;
  private unsub: (() => void) | null = null;
  private closed = false;

  /** A Space's feed: its agent answers with posts, which members see; its own transcript is not the answer. */
  private posts = new Map<string, any>();
  private seenPosts = new Set<string>();
  private spokenUntil = 0;
  private resyncing = false;
  /** Only finish a turn after observing agent activity and posting its message. */
  private sent = false;
  private running = false;
  /** The call's first spoken turn has carried VOICE_NOTE. */
  private noted = false;

  constructor(private ws: WebSocket, private deps = { threadSocket, metadata: amp.metadata, api: localApi }) {
    ws.on('message', (d) => {
      let m: any;
      try {
        m = JSON.parse(d.toString());
      } catch {
        return this.out({ type: 'error', error: 'The bridge takes JSON messages' });
      }
      this.sending = this.sending.then(() => this.onMessage(m)).catch((e) => this.fail(m?.type, e));
    });
    ws.on('error', () => {}); // a bad frame closes the socket; without a listener it would end the server
    ws.on('close', () => void this.sending.finally(() => this.finish()));
  }

  private out(o: unknown) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(o));
  }
  /** A failed hello gets only the error (Python resets and tries again); a failed turn also ends. */
  private fail(type: string, e: any) {
    this.out({ type: 'error', error: String(e?.message ?? e) });
    if (e?.fatal) {
      void this.finish().then(() => this.ws.close());
      return;
    }
    if (type === 'hello') return;
    this.busy = false;
    this.out({ type: 'done' });
  }

  private async onMessage(m: any) {
    if (this.closed) return;
    if (m.type === 'typed') {
      if (this.typedResults.has(m.requestId)) return this.out(this.typedResults.get(m.requestId));
      try {
        if (typeof m.requestId !== 'string' || !m.requestId) throw new Error('A requestId is required');
        await this.onMessage({ ...m, type: 'say', typed: true });
        if (this.closed) throw new Error('The call ended before acknowledgement');
        const result = { type: 'typed-result', requestId: m.requestId, thread: this.id };
        this.typedResults.set(m.requestId, result);
        this.out(result);
      } catch (error: any) {
        this.out({ type: 'typed-result', requestId: m.requestId, thread: this.id || null, error: error.message ?? String(error) });
        if (error.fatal) this.fail('typed', error);
      }
      return;
    }
    if (m.type === 'close') {
      // Also during hello: finish() copes with no chat yet, and hello tears down at its next step.
      await this.finish();
      this.ws.close();
    } else if (m.type === 'hello') {
      if (m.protocol !== PROTOCOL) throw new Error(`The voice process speaks bridge version ${m.protocol}, this server ${PROTOCOL}. Update the client, then call again.`);
      if (this.target) throw new Error('Already connected');
      if (!['puck', 'chat', 'space', 'new'].includes(m.kind)) throw new Error('Invalid call target');
      if (m.opening !== undefined && (typeof m.opening !== 'string' || m.opening.length > 600)) throw new Error('Invalid opening');
      if (m.deck !== undefined && (typeof m.deck !== 'string' || m.deck.length > 4000)) throw new Error('Invalid deck');
      if (m.thread && !/^T-[\w-]+$/.test(m.thread)) throw new Error('Invalid thread');
      if (!m.thread && !['new', 'puck'].includes(m.kind)) throw new Error('A thread is required');
      this.target = m;
      if (m.thread) await this.attach(m.thread);
      if (this.closed) return;
      this.out({ type: 'ready', thread: this.id || null });
    } else if (!this.target) {
      throw new Error('Send hello first');
    } else if (m.type === 'say') {
      if (typeof m.text !== 'string' || (!m.text.trim() && !(m.typed && m.attachments?.length))) throw new Error('Empty message');
      // After the words, so a new chat's title (its first line) stays his.
      const note = !m.typed && !this.noted;
      const text = note ? `${m.text}\n\n${this.target.opening ? openedNote(this.target.opening, this.target.deck) : VOICE_NOTE}` : m.text;
      if (!this.id) {
        const created = await this.deps.api(this.target.kind === 'puck' ? '/puck' : '/chats', { ...this.target.newChat, attachments: m.typed ? (m.attachments ?? []) : [], text });
        if (note) this.noted = true;
        if (this.closed) return;
        this.busy = true;
        this.sent = this.running = true;
        await this.attach(created.id, true);
        if (this.closed) return;
        this.out({ type: 'thread', thread: this.id });
        if (this.deps.threadSocket(this.id).agentState === 'idle') this.done();
        return;
      }
      const s = this.deps.threadSocket(this.id);
      if (!this.busy) {
        this.seen = new Set(s.log.map((e) => e.params?.messageId ?? e.params?.message?.messageId).filter(Boolean));
        // Every feed event since connect: the latest one alone can hold only the newest posts.
        for (const e of [...s.log, ...(s.spaceChat ? [s.spaceChat] : [])]) if (e.method === 'space_chat') this.feed(e.params, false);
        this.seenPosts = new Set(this.posts.keys());
        this.blocks.clear(); this.emitted.clear(); this.ended.clear();
        this.any = false;
        this.sent = this.running = false;
      }
      this.busy = true;
      const meta: any = await this.deps.metadata(this.id);
      if (meta?.archived) throw Object.assign(new Error('The chat was archived'), { fatal: true });
      const mode = s.mode() ?? meta?.agentMode ?? meta?.meta?.agentMode ?? 'smart';
      const settings = await this.deps.api('/composer-settings');
      if (m.typed) {
        await this.deps.api(`/chats/${this.id}/send`, { text: m.text, attachments: m.attachments ?? [], steer: settings.sendBehavior === 'steer' });
        this.sent = true;
        if (this.running && s.agentState === 'idle') this.done();
        return;
      }
      const id = messageId();
      await s.call(async (x) => {
        // Exactly the normal Space composer path: one member-visible post, never an additional
        // append into the agent-only transcript. Replies are still observed on this same socket.
        if (mode === 'project-puck') return x.postSpace(text, id);
        await x.sendBlocks([{ type: 'text', text }], mode, { messageId: id });
        if (settings.sendBehavior === 'steer') await x.steerQueued(id).catch(() => {});
      });
      if (note) this.noted = true;
      this.sent = true;
      if (this.running && s.agentState === 'idle') this.done();
    } else if (m.type === 'cancel' && this.busy) {
      await this.deps.threadSocket(this.id).cancel();
    }
  }

  private async attach(id: string, replay = false) {
    this.id = id;
    const meta: any = await this.deps.metadata(id);
    if (meta?.archived) throw Object.assign(new Error('The chat was archived'), { fatal: true });
    const s = this.deps.threadSocket(id);
    this.release = s.hold();
    let attached = false;
    // Observe archive signals during open as well as subsequent reconnects, even while listening.
    this.unsub = s.subscribe((e) => {
      if (e.method === 'cue_resumed' && e.params?.archived) this.onEvent(e);
      else if (attached && (s.resumed || e.method === 'cue_reset')) this.onEvent(e);
    });
    await s.open();
    if (this.closed) return this.teardown();
    if (replay) for (const e of s.log) {
      // Creation already sent the first request: recover its answer even if it completed before attach.
      if (e.method === 'delta' || e.method === 'message_added') this.onEvent(e);
    }
    attached = true;
  }

  /** Rebuilds each text block as the UI does and sends only new text; message ends mark progress lines. */
  private onEvent(e: { method: string; params: any }) {
    if (this.closed) return;
    if (e.method === 'cue_resumed' && e.params?.archived) {
      this.fail('archive', Object.assign(new Error('The chat was archived'), { fatal: true }));
      return;
    }
    if (this.space() && e.method === 'space_chat') return this.feed(e.params, true);
    // A reconnect gets the feed before cue_reset, while the subscription drops events: read it again, new posts only.
    if (this.space() && e.method === 'cue_resumed') { const f = this.deps.threadSocket(this.id).spaceChat; if (f) this.feed(f.params, true); }
    if (!this.busy) return;
    const p = e.params ?? {};
    // A reconnect replays the thread between cue_reset and cue_resumed. The replay is skipped: text already spoken
    // is not spoken again, and text that streamed during the gap is lost (I: the replay's shape is not checked).
    if (e.method === 'cue_reset') this.resyncing = true;
    else if (e.method === 'cue_resumed') {
      this.resyncing = false;
      // The turn ended while the socket was down. Only a turn that was posted and seen running can end.
      if (this.sent && this.running && this.deps.threadSocket(this.id).agentState === 'idle') this.done();
    } else if (this.resyncing) return;
    else if (this.space() && (e.method === 'message_added' || e.method === 'delta')) return;
    else if (e.method === 'message_added') {
      const m = p.message;
      if (m?.role !== 'assistant' || this.seen.has(m.messageId) || this.ended.has(m.messageId)) return;
      for (const [i, b] of (m.content ?? []).entries()) {
        if (b.type !== 'text') continue;
        const key = `${m.messageId}:${i}`;
        const emitted = this.emitted.get(key) ?? 0;
        this.blocks.set(key, b.text ?? '');
        if ((b.text ?? '').length > emitted) {
          this.out({ type: 'text', text: b.text.slice(emitted), messageId: m.messageId });
          this.emitted.set(key, b.text.length);
        }
      }
      if (['complete', 'tool_use'].includes(m.state?.type)) {
        this.ended.add(m.messageId);
        this.out({ type: 'message_end', messageId: m.messageId, tools: m.state.type === 'tool_use' });
      }
    }
    else if (e.method === 'delta') this.onDelta(p);
    else if (e.method === 'agent_state') {
      if (p.state !== 'idle') this.running = true;
      else if (this.sent && this.running) this.done();
    }
  }

  private onDelta(p: any) {
    if (this.seen.has(p.messageId)) return;
    // A message ends with "tool_use" (progress before a tool call) or "complete" (the answer). Those end deltas
    // can repeat the whole message, so text is taken only from "generating" deltas.
    for (const b of p.state === 'generating' ? (p.blocks ?? []) : []) {
      if (b.type !== 'text') continue;
      const key = `${p.messageId}:${p.blockIndex ?? 0}`;
      const text = (this.blocks.get(key) ?? '') + (b.text ?? '');
      this.blocks.set(key, text);
      const done = this.emitted.get(key) ?? 0;
      if (text.length > done) {
        this.out({ type: 'text', text: (done === 0 && this.any ? ' ' : '') + text.slice(done), messageId: p.messageId });
        this.emitted.set(key, text.length);
        this.any = true;
      }
    }
    if ((p.state === 'tool_use' || p.state === 'complete') && !this.ended.has(p.messageId)) {
      this.ended.add(p.messageId);
      this.out({ type: 'message_end', messageId: p.messageId, tools: p.state === 'tool_use' });
    }
  }

  private space() { return this.target?.kind === 'space'; }

  /** Merges a `space_chat` event (it can carry only new or edited posts) and speaks each new agent post once, while a
   *  turn is open or up to 30 s after it ended, in case the post arrives just after the agent goes idle. */
  private feed(p: any, speak: boolean) {
    for (const post of p?.messages ?? []) {
      if (!post?.messageId) continue;
      const known = this.posts.has(post.messageId);
      this.posts.set(post.messageId, post);
      if (!speak || known || this.seenPosts.has(post.messageId) || post.author?.type !== 'agent') continue;
      if (!this.busy && Date.now() > this.spokenUntil) continue;
      this.seenPosts.add(post.messageId);
      const text = (post.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text ?? '').join('\n\n').trim();
      if (!text) continue;
      this.out({ type: 'text', text, messageId: post.messageId });
      // A post is already the agent's answer to members: read as written, never condensed again.
      this.out({ type: 'message_end', messageId: post.messageId, tools: false, verbatim: true });
    }
  }

  private done() {
    this.spokenUntil = Date.now() + 30_000;
    this.busy = false;
    this.out({ type: 'done' });
  }

  /** Ending audio only releases observation; ordinary agent work belongs to the chat. */
  private async finish() {
    if (this.closed) return;
    this.closed = true;
    if (this.id) await this.teardown(); // else a hello still running tears down when its step ends
  }

  private torn = false;
  private async teardown() {
    // Each step of hello may call this again after it holds the socket, so the hold is released on every call.
    const [unsub, release] = [this.unsub, this.release];
    this.unsub = this.release = null;
    unsub?.();
    if (this.torn) return release?.();
    this.torn = true;
    release?.();
  }
}

export const voiceWss = new WebSocketServer({ noServer: true });
let active: WebSocket | null = null;
voiceWss.on('connection', (ws) => {
  if (active) return ws.close(1008, 'A call is already connected');
  active = ws;
  ws.once('close', () => { if (active === ws) active = null; });
  new Bridge(ws);
});

/** Reuse the existing creation and composer-settings routes, including every folder/model policy. */
async function localApi(endpoint: string, body?: unknown): Promise<any> {
  const r = await fetch(`http://127.0.0.1:${PORT}${BASE}api${endpoint}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `Chat request failed (${r.status})`);
  return data;
}
/** Only the voice job may connect: from this machine, with no Origin header (a page always sends one), and with the
 *  key it was started with, so another local process or account cannot drive Puck with the token. */
export function voiceUpgradeAllowed(req: http.IncomingMessage) {
  const key = new URL(req.url ?? '/', 'http://x').searchParams.get('key');
  const want = stamp()?.key;
  return !req.headers.origin && !!want && !!key && key.length === want.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want)) && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
}
