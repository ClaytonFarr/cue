import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import WebSocket from 'ws';
import { wsToken } from './internal.ts';
import { trial, readOnly, denied } from '../trial.ts';
import { loadHistory } from './history.ts';
import { VERIFIED_AUTH, accountToken, confirmAccount, onAccountAuthStop } from '../account-auth.ts';

/**
 * Private route: one WebSocket per thread to Amp's thread actor (JSON-RPC 2.0).
 * See docs/amp-routes.md. Keeps the socket open with client_reauthorize
 * every 4 minutes and reconnects on close while anyone holds it.
 * History comes over HTTP, latest messages first; the socket resumes from the thread's version, as Amp's app does,
 * so a long chat does not wait for a full replay.
 */

let pkKey: string | undefined;
/** The fixed pk_ key in the Amp CLI binary. */
function publishableKey(): string {
  if (pkKey) return pkKey;
  if (process.env.CUE_PK_KEY) return (pkKey = process.env.CUE_PK_KEY);
  const bin = fs.realpathSync(execFileSync('/bin/sh', ['-lc', 'command -v amp'], { encoding: 'utf8' }).trim());
  const m = /pk_[A-Za-z0-9_]{40,}/.exec(fs.readFileSync(bin).toString('latin1'));
  if (!m) throw new Error('pk_ key not found in the Amp CLI binary');
  return (pkKey = m[0]);
}

import { messageId } from './message-id.ts';
export { messageId };

export type ThreadEvent = { method: string; params: any };
type Listener = (e: ThreadEvent) => void;

export class ThreadSocket {
  private ws?: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<Listener>();
  private reauth?: NodeJS.Timeout;
  private holds = 0;
  private closing = false;
  private opening?: Promise<void>;
  private unsubscribeAuth?: () => void;
  /** Events since the last client_resume, so a late subscriber can rebuild state. */
  log: ThreadEvent[] = [];
  resumed = false;
  /** While connecting: what to show now (the last log, or the latest messages), or null. */
  preview: ThreadEvent[] | null = null;
  agentState: string | null = null;
  /** A Space's chat feed (`space_chat`): the posts people see in Amp's Space view. Amp sends it on connect, before the history is in. */
  spaceChat: ThreadEvent | null = null;

  constructor(readonly threadId: string, private readonly probeVersion?: number) {}

  /** Opens the socket if needed and resolves once client_resume has replayed. */
  open(): Promise<void> {
    if (readOnly) denied();
    if (VERIFIED_AUTH) {
      try { accountToken(); } catch (e) { return Promise.reject(e); }
      this.unsubscribeAuth ??= onAccountAuthStop(() => {
        this.closing = true;
        clearInterval(this.reauth);
        clearTimeout(this.idleTimer);
        this.log = [];
        this.preview = this.spaceChat = null;
        this.agentState = null;
        lastLogs.clear();
        for (const p of this.pending.values()) p.reject(new Error('socket closed: account unavailable'));
        this.pending.clear();
        this.ws?.terminate();
      });
    }
    if (this.resumed && this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    this.opening ??= this.connect().finally(() => (this.opening = undefined));
    return this.opening;
  }

  private async connect() {
    // A reconnect keeps showing the log it had; a new open shows the last log, if any.
    this.preview = this.log.length ? this.log : (lastLogs.get(this.threadId) ?? null);
    if (this.preview) this.emit({ method: 'cue_preview', params: {} });
    // A disposable dialog probe needs only the snapshot after resume, never a chat transcript.
    const history = this.probeVersion !== undefined ? { version: this.probeVersion, events: [] } : loadHistory(this.threadId, (tail) => {
      if (this.preview) return;
      this.preview = tail;
      this.emit({ method: 'cue_preview', params: {} });
    }).catch((e) => (console.error(`history ${this.threadId}:`, e.message), null));
    let tok: string;
    try {
      tok = await wsToken(this.threadId);
    } catch (e: any) {
      // An archived thread has no live socket (409 THREAD_ARCHIVED): show its history, read-only.
      if (!/THREAD_ARCHIVED/.test(e.message ?? '')) throw e;
      const h = await history;
      if (VERIFIED_AUTH) accountToken();
      this.emit({ method: 'cue_reset', params: {} });
      this.log = h ? [...h.events] : [];
      this.resumed = true;
      this.preview = null;
      this.emit({ method: 'cue_resumed', params: { archived: true } });
      return;
    }
    const conn = encodeURIComponent(
      JSON.stringify({
        wsToken: tok,
        clientApplication: { type: 'cli', name: 'cue', version: '0.1' },
        interactiveClient: true,
        transport: 'json-rpc',
      }),
    );
    const url =
      `wss://ampcode.com/actors/gateway/threadActor/websocket/?rvt-namespace=default&rvt-method=get` +
      `&rvt-key=${this.threadId}&rvt-token=${publishableKey()}&rvt-skip-ready-wait=true`;
    if (VERIFIED_AUTH) accountToken();
    const ws = new WebSocket(url, ['rivet', 'rivet_encoding.bare', 'rivet_skip_ready_wait', `rivet_conn_params.${conn}`]);
    this.ws = ws;
    this.closing = false;
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    if (VERIFIED_AUTH) accountToken();
    ws.on('message', (d) => this.onMessage(d.toString()));
    ws.on('close', (code) => this.onClose(code));
    ws.on('error', () => {});
    this.reauth = setInterval(() => this.reauthorize().catch(async () => {
      // Drop this socket (a held one reconnects with a fresh token); stop the account only if it was really refused.
      if (VERIFIED_AUTH) { this.ws?.terminate(); await confirmAccount('chat socket renewal failed'); }
    }), 4 * 60 * 1000);
    // Amp sends nothing before client_resume, so no event is lost while the history loads.
    const h = await history;
    if (VERIFIED_AUTH) accountToken();
    this.emit({ method: 'cue_reset', params: {} });
    // Without the history (an HTTP error), fall back to the full replay.
    this.log = h ? [...h.events] : [];
    if (this.spaceChat) this.log.push(this.spaceChat);
    const r = await this.request('client_resume', { version: h?.version ?? 0 });
    if (VERIFIED_AUTH) accountToken();
    this.resumed = true;
    this.preview = null;
    this.emit({ method: 'cue_resumed', params: r });
  }

  private async reauthorize() {
    await this.request('client_reauthorize', { wsToken: await wsToken(this.threadId) });
  }

  private onMessage(raw: string) {
    if (VERIFIED_AUTH) { try { accountToken(); } catch { return; } }
    if (raw === 'pong' || raw === 'ping') return;
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    // The resume replay (and some state) arrives as a plain array of {type, ...} events.
    if (Array.isArray(m)) {
      for (const e of m) if (e?.type) this.onEvent(e.type, e);
      return;
    }
    if (m.id !== undefined && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(VERIFIED_AUTH ? "Amp didn't accept that just now." : JSON.stringify(m.error)));
      else p.resolve(m.result);
      return;
    }
    if (m.method) this.onEvent(m.method, m.params);
  }

  private onEvent(method: string, params: any) {
    if (method === 'agent_state') this.agentState = params?.state ?? null;
    if (method === 'space_chat') this.spaceChat = { method, params };
    this.emit({ method, params });
  }

  private onClose(code: number) {
    clearInterval(this.reauth);
    this.resumed = false;
    for (const p of this.pending.values()) p.reject(new Error(`socket closed (${code})`));
    this.pending.clear();
    this.emit({ method: 'cue_closed', params: { code } });
    this.ws = undefined;
    if (!this.closing && this.holds > 0) setTimeout(() => this.holds > 0 && this.open().catch(() => this.onClose(0)), 1500);
  }

  private emit(e: ThreadEvent) {
    if (VERIFIED_AUTH) { try { accountToken(); } catch { return; } }
    if (!e.method.startsWith('cue_') || e.method === 'cue_resumed') this.log.push(e);
    for (const l of this.listeners) l(e);
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<any> {
    if (readOnly) denied();
    if (VERIFIED_AUTH) {
      try { accountToken(); } catch (e) { return Promise.reject(e); }
    }
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('socket not open'));
    trial?.socket(this.threadId, method);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: timeout`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** Keep the socket open (and reconnecting) until release. */
  hold() {
    this.holds++;
    clearTimeout(this.idleTimer);
    return () => {
      this.holds--;
      if (this.holds <= 0) {
        if (VERIFIED_AUTH && this.closing) this.close();
        else this.idleTimer = setTimeout(() => this.close(), 60_000);
      }
    };
  }
  private idleTimer?: NodeJS.Timeout;

  close() {
    if (this.holds > 0) return;
    this.closing = true;
    clearInterval(this.reauth);
    if (VERIFIED_AUTH) clearTimeout(this.idleTimer);
    this.unsubscribeAuth?.();
    this.unsubscribeAuth = undefined;
    this.ws?.close();
    if (this.probeVersion !== undefined) return;
    sockets.delete(this.threadId);
    if (this.resumed) remember(this.threadId, this.log);
  }

  /** The chat's agent mode, from its latest agent_state. */
  mode(): string | null {
    for (let i = this.log.length - 1; i >= 0; i--) {
      const e = this.log[i];
      if (e.method === 'agent_state' && e.params?.agentMode) return e.params.agentMode;
    }
    return null;
  }

  /**
   * Runs a command with the socket open. When the socket drops (for example close code 1011),
   * reconnects and tries again, up to twice, so callers don't see the drop.
   */
  async call<T>(fn: (s: ThreadSocket) => Promise<T>): Promise<T> {
    const release = this.hold();
    try {
      for (let i = 0; ; i++) {
        try {
          await this.open();
          return await fn(this);
        } catch (e: any) {
          // A timeout/disconnect cannot tell us whether a mutation already ran.
          if (VERIFIED_AUTH) throw e;
          if (i >= 2 || !/socket (closed|not open)|timeout/.test(e.message ?? '')) throw e;
          await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
        }
      }
    } finally {
      release();
    }
  }

  // Commands (docs/capability-map.md, Threads).
  send(text: string, agentMode: string, extra: Record<string, unknown> = {}) {
    return this.request('client_append_user_msg', { messageId: messageId(), agentMode, content: [{ type: 'text', text }], ...extra });
  }
  sendContent(content: unknown[], agentMode: string) {
    return this.request('client_append_user_msg', { messageId: messageId(), agentMode, content });
  }
  /** A message with any content blocks; `meta.modelSwitch` changes the chat's model and effort from this message on. */
  sendBlocks(content: unknown[], agentMode: string, o: { messageId?: string; meta?: Record<string, unknown> } = {}) {
    return this.request('client_append_user_msg', { messageId: o.messageId ?? messageId(), agentMode, content, ...(o.meta ? { meta: o.meta } : {}) });
  }

  /** Completion only wakes the history reader. It never proves which prompt Puck answered. */
  async sendPuck(text: string, id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    let wake!: () => void;
    const finished = new Promise<void>(resolve => { wake = resolve; });
    const unsubscribe = this.subscribe(({ method, params }) => {
      if (method === 'cue_closed' || (method === 'delta' && params.state === 'complete') ||
          (method === 'message_added' && params.message?.role === 'assistant' && params.message.state?.type === 'complete')) wake();
    });
    const timer = setTimeout(wake, 30_000);
    signal?.addEventListener('abort', wake, { once: true });
    try {
      await this.sendBlocks([{ type: 'text', text }], 'puck', { messageId: id });
      await finished;
    } finally {
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener('abort', wake);
    }
  }
  /** Post to a Space's chat as yourself: text, or content blocks (text and images, as a message takes). */
  postSpace(content: string | unknown[], mid = messageId()) {
    return this.request('client_post_space_chat_message', { messageId: mid, content: typeof content === 'string' ? [{ type: 'text', text: content }] : content });
  }
  /** The chat's model and effort, from its latest agent_state. */
  threadModel(): { model: string; reasoningEffort?: string } | null {
    for (let i = this.log.length - 1; i >= 0; i--) {
      const e = this.log[i];
      if (e.method === 'agent_state' && e.params?.threadModel) return e.params.threadModel;
    }
    return null;
  }
  cancel() {
    return this.request('client_cancel', {});
  }
  /**
   * Where one message stands in the thread's queue, from the events since this socket resumed: 'queued' while waiting,
   * 'moving' once Amp took it out of the queue for a turn or added it (it may not be listed in the history yet), 'none'
   * if it was never queued here or the person removed it. Null when no queue snapshot (`queued_messages`) has arrived
   * since resume: the queue is then unknown. Amp sends that snapshot when a work thread resumes (O 2026-12-08).
   */
  queueState(messageId: string): 'queued' | 'moving' | 'none' | null {
    const idOf = (m: any) => (m?.queuedMessage ?? m)?.messageId ?? m?.batchId;
    let snapshot = false, state: 'queued' | 'moving' | 'none' = 'none';
    for (const e of this.log) {
      if (e.method === 'queued_messages') {
        snapshot = true;
        if ((e.params?.messages ?? []).some((m: any) => idOf(m) === messageId)) state = 'queued';
        else if (state === 'queued') state = 'moving';
      } else if (e.method === 'queued_message_added' && idOf(e.params?.message) === messageId) state = 'queued';
      else if (e.method === 'queued_message_dequeued' && e.params?.queuedMessageId === messageId) state = 'moving';
      else if (e.method === 'queued_message_removed' && e.params?.queuedMessageId === messageId) state = 'none';
      else if (e.method === 'message_added' && (e.params?.message?.messageId ?? e.params?.message?.protocolMessageID) === messageId) state = 'moving';
    }
    return snapshot ? state : null;
  }
  /** Send a queued message into the running turn at its next step (Amp's steer). */
  steerQueued(queuedMessageId: string) {
    return this.request('client_steer_queued_msg', { queuedMessageId });
  }
  /** Replace an earlier user message: Amp cuts the thread from it (`thread_truncated`), adds the new text, and the agent runs again. */
  editMessage(id: string, text: string, agentMode: string) {
    const editId = 'E-' + messageId().slice(2);
    return this.request('client_edit_message', { messageId: id, replacementMessageId: messageId(), editId, content: [{ type: 'text', text }], agentMode });
  }
  /** The full new order of the queued messages. */
  reorderQueued(queuedMessageIds: string[]) {
    return this.request('client_reorder_queued_msgs', { queuedMessageIds });
  }
  removeQueued(queuedMessageId: string) {
    return this.request('client_remove_queued_msg', { queuedMessageId });
  }
}

/** The last full log of recently closed chats, shown at once on the next open while the fresh one loads. */
const lastLogs = new Map<string, ThreadEvent[]>();
function remember(id: string, log: ThreadEvent[]) {
  lastLogs.delete(id);
  lastLogs.set(id, log);
  if (lastLogs.size > 12) lastLogs.delete(lastLogs.keys().next().value!);
}

const sockets = new Map<string, ThreadSocket>();
if (VERIFIED_AUTH) onAccountAuthStop(() => { lastLogs.clear(); sockets.clear(); });
export function threadSocket(threadId: string) {
  let s = sockets.get(threadId);
  if (!s) sockets.set(threadId, (s = new ThreadSocket(threadId)));
  return s;
}
