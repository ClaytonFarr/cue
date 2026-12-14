import { BASE, wsUrl } from './api.ts';
import { sampleOn, sampleThread } from './sample-data.ts';
import type { ActiveError } from './usage.ts';

/** One chat's live state, rebuilt from Amp's thread events (relayed by the server). */

export type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: any; [k: string]: any };
/**
 * auto: sent by Puck, an automation or a plugin, not typed by a person (Amp leaves these out of the outline).
 * meta: Amp's message meta, which says what sent it (fromPuck, fromSubagentToolUseID, automationType, generatedByPlugin).
 */
export type Message = { id: string; role: 'user' | 'assistant'; content: Block[]; streaming?: boolean; createdAt?: string; interrupted?: boolean; from?: string; auto?: boolean; meta?: Record<string, any> };
export type Dialog = { requestId: string; revision: string; method: string; title: string; message?: string; options: string[]; allowOther: boolean; requireHuman: boolean };
/** A queued message. steer: Amp sends it into the running turn at the next step. textOnly: safe to edit as text. */
export type Queued = { id: string; text: string; steer: boolean; textOnly: boolean };
/** One post in a Space's chat feed (Amp's `space_chat`): the agent's `post` tool posts and people's own posts. */
export type SpacePost = { messageId: string; author: { type: string; userId?: string }; content: Block[]; createdAt?: string; editedAt?: string; reactions?: Record<string, string[]> };
export type ToolResult = { status: string; result?: any; error?: any };
const connectedReaders = new Set<ThreadState>();

export class ThreadState {
  messages = $state<Message[]>([]);
  results = $state<Record<string, ToolResult>>({});
  state = $state<string | null>(null);
  agentMode = $state<string | null>(null);
  /** The chat's model and reasoning effort, from agent_state. */
  threadModel = $state<{ model: string; reasoningEffort?: string } | null>(null);
  /** The model that wrote the latest reply (its `usage.model`, without the provider), such as `claude-opus-5-5`. */
  ranOn = $state<string | null>(null);
  /** Thread features such as `fast` (speed), from thread_features. */
  features = $state<string[]>([]);
  title = $state('');
  dialogs = $state<Dialog[]>([]);
  /** A Space's feed, or null for a chat (or before Amp sends it). */
  spaceChat = $state<SpacePost[] | null>(null);
  queued = $state<Queued[]>([]);
  connected = $state(false);
  /** True once there is something to show: the latest messages, or this chat as last seen. */
  loaded = $state(false);
  /** True once the server has sent the chat's full, current history. */
  complete = $state(false);
  archived = $state(false);
  error = $state<string | null>(null);
  errorStatus = $state<number | null>(null);
  /** Amp's active error for the chat (`error_set`), such as running out of credits; `error_cleared` ends it. */
  activeError = $state<ActiveError | null>(null);
  /** Increments on every turn end (agent goes idle after working). */
  turnsEnded = $state(0);

  private ws?: WebSocket;
  private stopped = false;

  constructor(readonly id: string) {}

  get working() {
    return this.state !== null && this.state !== 'idle';
  }

  connect() {
    connectedReaders.add(this);
    this.stopped = false;
    // Sample Data: a sample chat's history comes from the page; any other chat reads nothing.
    if (sampleOn()) {
      this.reset();
      for (const e of sampleThread(this.id) ?? []) this.apply(e.method, e.params);
      this.loaded = this.complete = this.connected = true;
      return;
    }
    const ws = new WebSocket(wsUrl(`ws?thread=${this.id}`));
    this.ws = ws;
    ws.onopen = () => { if (!this.stopped && this.ws === ws) this.connected = true; };
    ws.onmessage = (m) => {
      if (this.stopped || this.ws !== ws) return;
      const msg = JSON.parse(m.data);
      if (msg.type === 'events') {
        // On a reconnect (such as after a server restart), keep the history on screen until the full log arrives:
        // the preview holds only the latest messages, so it would drop older turns and close their folds.
        if (msg.partial && this.loaded && this.messages.length) return;
        this.reset();
        for (const e of msg.events) this.apply(e.method, e.params);
        this.loaded = true;
        this.complete = !msg.partial;
      } else if (msg.type === 'event') this.apply(msg.event.method, msg.event.params);
      // The server reconnects to Amp: keep showing what we have until its fresh history arrives.
      else if (msg.type === 'reset') this.complete = false;
      else if (msg.type === 'error') {
        this.errorStatus = typeof msg.status === 'number' ? msg.status : null;
        this.error = msg.error;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      this.complete = false;
      if (!this.stopped) setTimeout(() => { if (!this.stopped && this.ws === ws) this.connect(); }, 1500);
    };
  }

  close() {
    connectedReaders.delete(this);
    this.stopped = true;
    this.connected = false;
    this.complete = false;
    this.ws?.close();
  }

  purge() {
    this.close();
    this.reset();
    this.title = '';
    this.state = this.agentMode = this.threadModel = this.ranOn = null;
    this.features = [];
    this.loaded = false;
  }

  private reset() {
    this.messages = [];
    this.archived = false;
    this.results = {};
    this.dialogs = [];
    this.spaceChat = null;
    this.queued = [];
    this.error = null;
    this.errorStatus = null;
    this.activeError = null;
  }

  private upsert(m: Message) {
    const i = this.messages.findIndex((x) => x.id === m.id);
    if (i >= 0) this.messages[i] = m;
    else this.messages.push(m);
  }

  apply(method: string, p: any) {
    switch (method) {
      case 'cue_resumed':
        this.archived = Boolean(p.archived);
        return;
      case 'message_added': {
        const m = p.message;
        if (m.role === 'assistant' && m.usage?.model) this.ranOn = m.usage.model;
        const toolResults = (m.content ?? []).filter((b: Block) => b.type === 'tool_result');
        for (const b of toolResults) this.results[b.toolUseID] = b.run ?? { status: 'done' };
        const rest = (m.content ?? []).filter((b: Block) => b.type !== 'tool_result');
        if (m.role === 'user' && rest.length === 0) {
          // An interrupt during a tool call: Amp marks the tool's result cancelled, not the turn.
          const last = this.messages.at(-1);
          if (last?.role === 'assistant' && toolResults.some((b: Block) => b.run?.status === 'cancelled')) last.interrupted = true;
          return;
        }
        this.upsert({
          id: m.messageId ?? `${m.role}-${this.messages.length}`,
          role: m.role,
          content: rest,
          createdAt: m.createdAt,
          interrupted: m.state?.type === 'cancelled',
          // Sent by another thread (a Space or an agent), not typed by a person.
          from: m.meta?.fromExecutorThreadID,
          auto: Boolean(m.meta?.fromPuck || m.meta?.fromAutomation || m.meta?.generatedByPlugin),
          meta: m.meta,
        });
        return;
      }
      case 'delta': {
        let m = this.messages.find((x) => x.id === p.messageId);
        if (!m) {
          this.messages.push({ id: p.messageId, role: 'assistant', content: [], streaming: true });
          m = this.messages[this.messages.length - 1];
        }
        for (const b of p.blocks ?? []) {
          const i = p.blockIndex ?? 0;
          const cur = m.content[i];
          // Text and thinking stream as appended chunks; tool input arrives whole each time.
          if (cur && (b.type === 'text' || b.type === 'thinking') && cur.type === b.type) {
            if (b.type === 'text') cur.text = (cur.text ?? '') + (b.text ?? '');
            else cur.thinking = (cur.thinking ?? '') + (b.thinking ?? '');
          } else m.content[i] = { ...b };
        }
        if (p.state === 'complete') m.streaming = false;
        return;
      }
      case 'tool_progress': {
        const v = p.progress?.value;
        if (p.progress?.type === 'snapshot' && v) this.results[p.toolCallId] = v;
        return;
      }
      case 'agent_state': {
        const was = this.state;
        this.state = p.state;
        if (p.agentMode) this.agentMode = p.agentMode;
        if (p.threadModel) this.threadModel = p.threadModel;
        if (p.state === 'idle' && was && was !== 'idle') this.turnsEnded++;
        return;
      }
      // An earlier message was edited: Amp drops it and everything after it, then adds the new one.
      case 'thread_truncated': {
        this.dialogs = [];
        const i = this.messages.findIndex((x) => x.id === p.truncateFromMessage);
        if (i >= 0) this.messages = this.messages.slice(0, i);
        return;
      }
      case 'edit_rejected':
        this.error = p.message ?? 'Edit rejected';
        return;
      case 'error_set':
        this.activeError = p.error ?? null;
        return;
      case 'error_cleared':
      case 'cancelled':
        this.activeError = null;
        return;
      case 'thread_features':
        this.features = p.features ?? [];
        return;
      case 'space_chat':
      {
        // Merge by ID, so a later event with only new or edited posts keeps the rest.
        const byId = new Map((this.spaceChat ?? []).map((x) => [x.messageId, x]));
        for (const x of p.messages ?? []) byId.set(x.messageId, x);
        this.spaceChat = [...byId.values()].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
      }
        return;
      case 'thread_title':
        this.title = p.title ?? '';
        return;
      case 'queued_messages':
        this.queued = (p.messages ?? []).map(queuedOf).filter(Boolean) as Queued[];
        return;
      case 'queued_message_added': {
        const q = queuedOf(p.message);
        if (q && !this.queued.some((x) => x.id === q.id)) this.queued.push(q);
        return;
      }
      case 'queued_message_dequeued':
      case 'queued_message_removed':
        this.queued = this.queued.filter((q) => q.id !== p.queuedMessageId);
        return;
      case 'plugin_message': {
        const ev = p.message?.event;
        const data = p.message?.data;
        if (ev === 'plugin.ui.snapshot') {
          const requests = Array.isArray(data?.requests) ? data.requests : [];
          const unique = new Map<string, Dialog | null>();
          for (const r of requests) {
            if (!r?.requestId) continue;
            unique.set(r.requestId, unique.has(r.requestId) || r.status !== 'pending' ? null : dialogOf(r));
          }
          this.dialogs = [...unique.values()].filter(d => d !== null);
        } else if (ev === 'plugin.ui.request_added' && data?.request?.status === 'pending') {
          const d = dialogOf(data.request);
          const index = this.dialogs.findIndex(x => x.requestId === d.requestId);
          if (index < 0) this.dialogs.push(d);
          else this.dialogs[index] = d;
        } else if (ev === 'plugin.ui.request_settled' || ev === 'plugin.ui.request_removed') {
          this.dialogs = this.dialogs.filter(x => x.requestId !== data?.requestId && x.requestId !== data?.request?.requestId);
        }
        return;
      }
    }
  }
}

/**
 * Recently opened chats stay in memory, so opening one again shows it at once while the server sends its current
 * state (which replaces it). Each holds no socket while closed.
 */
const recent = new Map<string, ThreadState>();
export function threadState(id: string) {
  const s = recent.get(id) ?? new ThreadState(id);
  recent.delete(id);
  recent.set(id, s);
  if (recent.size > 10) recent.delete(recent.keys().next().value!);
  return s;
}

/** Hover prefetch: after a short rest on a row, the server starts loading that chat. Each chat at most every 20 s. */
let pending: ReturnType<typeof setTimeout> | undefined;
const fetched = new Map<string, number>();
export function purgeThreadCaches() {
  clearTimeout(pending);
  for (const state of new Set([...connectedReaders, ...recent.values()])) state.purge();
  recent.clear();
  fetched.clear();
}
export function prefetch(id: string) {
  clearTimeout(pending);
  if (sampleOn()) return;
  pending = setTimeout(() => {
    if (Date.now() - (fetched.get(id) ?? 0) < 20_000) return;
    fetched.set(id, Date.now());
    fetch(`${BASE}api/chats/${id}/prefetch`, { method: 'POST' }).catch(() => {});
  }, 120);
}

function queuedOf(m: any): Queued | null {
  const q = m?.queuedMessage ?? m;
  const id = q?.messageId ?? m?.batchId;
  if (!id) return null;
  const content = q.content ?? [];
  const text = content.map((b: any) => b.text ?? '').join('\n');
  return { id, text, steer: Boolean(m?.steer), textOnly: content.every((b: any) => b.type === 'text') };
}

function dialogOf(r: any): Dialog {
  const o = r.params?.options ?? {};
  return {
    requestId: r.requestId,
    revision: JSON.stringify([r.method, r.params?.options]),
    method: r.method,
    title: o.title ?? o.message ?? 'Question',
    message: o.title ? o.message : undefined,
    options: o.options ?? [],
    allowOther: Boolean(o.allowOther),
    requireHuman: Boolean(o.requireHuman),
  };
}
