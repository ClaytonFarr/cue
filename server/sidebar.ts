import fs from 'node:fs';
import path from 'node:path';
import { amp as cli, currentUserId } from './amp/cli.ts';
import { PATHS } from './config.ts';
import { amp } from './amp/internal.ts';
import { directTurn, discoveryHistory, noteThreads } from './amp/history.ts';
import { trial, readOnly } from './trial.ts';
import { threadSocket, type ThreadEvent, ThreadSocket } from './amp/threadSocket.ts';

/**
 * The sidebar (docs/build-plan.md, "Sidebar"): Puck, Pinned, Projects (their Spaces and the chats not in a
 * Space), Spaces with no project, Recent (chats with no project). A Space's child threads show only inside it.
 */

export type Item = {
  id: string;
  kind: 'chat' | 'space';
  title: string;
  updatedAt: string;
  unread: boolean | null;
  state: string | null;
  pinned: boolean;
  projectId: string | null;
  projectName: string | null;
  /** owner/name of the chat's repository, for the hover. */
  repo: string | null;
  model: string | null;
  status: string | null;
  /** Actual Amp status flag; absent is unknown, not a resolved question. */
  waitingOnInput: boolean | null;
  /** The status text while the work waits on the person, as Amp's app counts it: the flag set after their last message. */
  asking?: string | null;
  /** Last confirmed direct owner message when checking a wait, reply or open ask. */
  answeredAt?: string | null;
  /** When the agent last stopped (`meta.lastKnownAgentState.updatedAt`): its turn ended (idle) or it stopped with an error. */
  finishedAt?: string | null;
  /** The message ID of the turn Amp last saw finish (`meta.lastKnownAgentState` while idle); a new ID means a new finished turn. */
  finished?: string | null;
  archived: boolean;
  /** Commits Amp links to the work (`linkedCommitCount`). Amp's list has no pull request field (O 2026-12-08, 34 threads). */
  commits?: number;
  /** Navigation parent, which can change when the work moves. */
  startedBy?: string | null;
  /** Listed sender of the first turn, independent of later moves and relays. */
  starter?: { id: string; title: string };
  dialog?: 'pending' | 'unknown';
  /** The Space a pinned child thread belongs to, for Pinned's hover card. */
  spaceName?: string;
  /** In a Space's Chats: 1 when the row belongs under the nearest row above it with depth 0, which started it. */
  depth?: number;
};

export type Project = { id: string; name: string; namespace: string; repo: string | null; spaces: Item[]; chats: Item[] };

const repoName = (url: string | undefined) => (url ? url.replace(/^https?:\/\/[^/]+\/@?/, '').replace(/\.git$/, '') : null);

/** Amp's app counts a thread as waiting on the person when its waiting flag was set after their last message (O 2026-11-30). */
function asking(side: any, answer: string | null): string | null {
  const s = side?.statusMessage;
  if (s?.waitingOnInput !== true || typeof s.text !== 'string' || !s.text.trim()) return null;
  const set = Date.parse(s.updatedAt), user = Date.parse(answer ?? '');
  return Number.isNaN(user) || (!Number.isNaN(set) && set > user) ? s.text.trim() : null;
}

// Cache only the turn evidence, never message content or the current account's receipt decision.
const turns = new Map<string, { version: number; at: string; author?: string; message?: string }>();

// Check only timestamps that could hide a wait or reply, or settle an existing ask.
async function answeredAt(t: any, side: any, open: boolean, receipts?: ReadonlyMap<string, string>): Promise<string | null> {
  const at = side?.meta?.lastUserMessageAt, by = side?.meta?.lastUserMessageBy;
  const owner = t.creatorUserID ?? side?.creatorUserID;
  if (typeof at !== 'string' || !owner || (by ? by !== owner : !receipts?.size)) return null;
  if (trial) return at; // Already checked against direct turns and received message IDs.
  const time = Date.parse(at), last = side.meta.lastKnownAgentState;
  if (!open && !(side.statusMessage?.waitingOnInput && time >= Date.parse(side.statusMessage.updatedAt))
    && !(['idle', 'error'].includes(last?.state) && time >= Date.parse(last.updatedAt))) return null;
  let turn = turns.get(t.id);
  if (!turn || turn.at !== at || turn.version !== side.v) {
    const from = Math.max(0, (side.messageCount ?? 0) - 40);
    const page = await amp.messagesPage(t.id, from, 40).catch(() => null);
    if (!page || page.nextMessageIndex !== null) return null;
    const matches = page.messages.filter(m => m.role === 'user' && m.meta?.sentAt === time);
    if (!matches.length) return null;
    const m = matches[0];
    turn = { version: side.v, at };
    if (matches.length === 1 && directTurn(m)) {
      turn.author = m.meta.fromUserID;
      turn.message = m.protocolMessageID ?? m.messageId;
    }
    if (Number.isInteger(side.v)) turns.set(t.id, turn);
  }
  if (turn.author) return by === owner && turn.author === owner ? at : null;
  return turn.message && receipts?.get(turn.message) === t.id ? at : null;
}

export function pendingDialog(log: ThreadEvent[]) {
  const pending = new Set<string>();
  for (const { method, params } of log) {
    if (method !== 'plugin_message') continue;
    const { event, data } = params.message ?? {};
    if (event === 'plugin.ui.snapshot') {
      if (!Array.isArray(data?.requests)) return undefined;
      pending.clear();
    }
    if (event === 'plugin.ui.snapshot' || event === 'plugin.ui.request_added') {
      for (const r of event === 'plugin.ui.snapshot' ? data.requests : [data?.request]) {
        if (!r?.requestId || !r.status) return undefined;
        if (r.status === 'pending') pending.add(r.requestId);
      }
    } else if (event === 'plugin.ui.request_settled' || event === 'plugin.ui.request_removed') pending.delete(data?.requestId ?? data?.request?.requestId);
  }
  return pending.size > 0;
}

/** Amp may send the snapshot after the resume acknowledgement, especially on cold starts. */
export async function dialogState(socket: Pick<ThreadSocket, 'log' | 'subscribe'>): Promise<Item['dialog']> {
  const snapshot = (e: ThreadEvent) => e.method === 'plugin_message' && e.params.message?.event === 'plugin.ui.snapshot';
  if (!socket.log.some(snapshot) && !pendingDialog(socket.log)) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timeout); unsubscribe(); resolve(); };
      const timeout = setTimeout(done, 2000);
      const unsubscribe = socket.subscribe(e => { if (snapshot(e) || e.method === 'cue_closed' || pendingDialog([e])) done(); });
    });
  }
  const pending = pendingDialog(socket.log);
  if (pending) return 'pending';
  return pending === false && socket.log.some(snapshot) ? undefined : 'unknown';
}

export async function checkDialog(id: string, probeVersion?: number): Promise<Item['dialog']> {
  if (readOnly) return 'unknown';
  const socket = probeVersion === undefined ? threadSocket(id) : new ThreadSocket(id, probeVersion);
  try { return await socket.call(dialogState); }
  catch { return 'unknown'; }
  finally { if (probeVersion !== undefined) socket.close(); }
}

function toItem(t: any, side: any | undefined, answer: string | null = null): Item {
  const mode = t.agentMode ?? side?.agentMode ?? side?.meta?.agentMode ?? null;
  const at = side?.updatedAt ?? (t.userLastInteractedAt ? new Date(t.userLastInteractedAt).toISOString() : new Date(t.created).toISOString());
  return {
    id: t.id,
    kind: mode === 'project-puck' ? 'space' : 'chat',
    title: t.title || 'Untitled',
    updatedAt: at,
    unread: typeof side?.hasUnreadMessages === 'boolean' ? side.hasUnreadMessages : null,
    state: side?.meta?.lastKnownAgentState?.state ?? null,
    pinned: Boolean(t.pinned),
    projectId: t.project?.id ?? null,
    projectName: t.project?.name ?? null,
    repo: repoName((t.env ?? side?.env)?.initial?.trees?.[0]?.repository?.url),
    model: mode === 'project-puck' ? null : mode,
    status: side?.statusMessage?.text ?? null,
    waitingOnInput: typeof side?.statusMessage?.waitingOnInput === 'boolean' ? side.statusMessage.waitingOnInput : null,
    asking: mode === 'project-puck' ? null : asking(side, answer),
    answeredAt: answer,
    finishedAt: ['idle', 'error'].includes(side?.meta?.lastKnownAgentState?.state) && typeof side.meta.lastKnownAgentState.updatedAt === 'string' ? side.meta.lastKnownAgentState.updatedAt : null,
    finished: side?.meta?.lastKnownAgentState?.state === 'idle' && typeof side.meta.lastKnownAgentState.messageID === 'string' ? side.meta.lastKnownAgentState.messageID : null,
    archived: Boolean(t.archived),
    commits: Number(side?.linkedCommitCount) || 0,
    startedBy: side?.parentThreadID ?? null,
  };
}

let projectsCache: { at: number; list: any[] } | null = null;
export async function projects(force = false): Promise<any[]> {
  // Short, like the Space lists: a project archived or renamed outside the client drops out within one sidebar refresh or two.
  if (!force && projectsCache && Date.now() - projectsCache.at < 20_000) return projectsCache.list;
  const list = JSON.parse(await cli(['projects', 'list', '--json'])).filter((p: any) => !p.archived);
  projectsCache = { at: Date.now(), list };
  return list;
}

/** Child threads of each Space, cached briefly: one metadata call per Space. */
const childCache = new Map<string, { at: number; ids: string[] }>();
async function children(space: string): Promise<string[]> {
  const c = childCache.get(space);
  if (c && Date.now() - c.at < 20_000) return c.ids;
  const ids = (await amp.startedThreads(space).catch(() => [])).map((t) => t.threadID);
  childCache.set(space, { at: Date.now(), ids });
  return ids;
}

/**
 * Which Space each listed thread belongs to, by Amp's rule (its web sidebar, 2026-11-30): from a thread, go to its
 * parent, else the nearest of its source threads that is in the list, else its `joinedSpaceThreadID`, and repeat until a
 * Space. A parent the user set is the only link. So a thread a Space's thread started belongs to the Space too.
 */
function family(side: { recentThreads: any[]; sourceThreadAncestors?: Record<string, string[]> }) {
  const byId = new Map(side.recentThreads.map((t) => [t.id, t]));
  const parent = new Map<string, string>();
  for (const t of side.recentThreads) {
    const own = t.parentSetByUser === true;
    const sources = own ? [] : (side.sourceThreadAncestors?.[t.id] ?? [t.origin?.sourceThreadID]);
    const p = [t.parentThreadID, ...sources].find((id) => id && byId.has(id)) ?? (own ? undefined : t.joinedSpaceThreadID);
    if (p && byId.has(p)) parent.set(t.id, p);
  }
  const space = new Map<string, string>();
  for (const t of side.recentThreads) {
    const seen = new Set<string>();
    // A Space belongs to itself, so the walk starts at the thread.
    for (let id: string | undefined = t.id; id && !seen.has(id); id = parent.get(id)) {
      const a = byId.get(id);
      if ((a.agentMode ?? a.meta?.agentMode) === 'project-puck') {
        if (id !== t.id) space.set(t.id, id);
        break;
      }
      seen.add(id);
    }
  }
  return { parent, space, title: (id: string) => byId.get(id)?.title as string | undefined };
}

let me: string | null | undefined;
/** The Space each thread in the last sidebar read belongs to, by ID: a schedule on a Space's thread shows on the Space too. */
let lastSpaceIds: Map<string, string> | null = null;
let firstRead: Promise<unknown> | null = null;
/** Each automation's Space, from one sidebar read: the last one, else a single shared read. */
export async function spaceIds() {
  if (!lastSpaceIds) await (firstRead ??= sidebar().finally(() => (firstRead = null)));
  return lastSpaceIds ?? new Map<string, string>();
}

/**
 * Callers at the same moment share one read: Home asks for the sidebar and the coordinator's work together on load.
 * After a write (a pin, a rename) a read starts fresh, so it never returns the list from before the change.
 */
let reading: ReturnType<typeof readSidebar> | null = null;
export function sidebar(receipts?: ReadonlyMap<string, string>, open?: ReadonlySet<string>) {
  if (!trial && (open?.size || receipts?.size)) return readSidebar(receipts, open);
  // Refresh the scoped worker list once per helper check, not per page request.
  if (trial && receipts) reading = null;
  const mine = (reading ??= readSidebar(receipts).finally(() => { if (!trial && reading === mine) reading = null; }));
  return mine;
}
export function sidebarChanged() { if (!trial) reading = null; }

// An exported Cue send can lack an author. Only a received message for this exact worker can stand in for it.
export function trialAnswerAt(messages: any[], owner: string, worker: string, receipts?: ReadonlyMap<string, string>) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!directTurn(m)) continue;
    if (m.meta.fromUserID ? m.meta.fromUserID === owner : receipts?.get(m.protocolMessageID ?? m.messageId) === worker) return new Date(m.meta.sentAt).toISOString();
  }
}

async function listedItems(threads: any[], sideById: Map<string, any>, open?: ReadonlySet<string>, receipts?: ReadonlyMap<string, string>) {
  return Promise.all(threads.map(async t => {
    const side = sideById.get(t.id);
    return toItem(t, side, await answeredAt(t, side, open?.has(t.id) ?? false, receipts));
  }));
}

// The scoped list omits status. Only a successful status publication in this turn
// supplies a flag. A request in prose, a failed tool or an older turn cannot set it.
function publishedStatus(messages: any[]) {
  const results = new Map();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && m.content?.some((b: any) => b.type === 'text')) return;
    for (const b of (m.content ?? []).slice().reverse()) {
      if (m.role === 'user' && b.type === 'tool_result' && b.run?.status === 'done') results.set(b.toolUseID, b.run.result?.status);
      if (m.role !== 'assistant' || b.type !== 'tool_use' || b.name !== 'set_thread_status') continue;
      if (!b.id || typeof b.input?.status !== 'string' || results.get(b.id) !== b.input.status) return;
      return { text: b.input.status, waitingOnInput: b.input.waiting_on_input === true, updatedAt: m.createdAt };
    }
  }
}

async function readSidebar(receipts?: ReadonlyMap<string, string>, open?: ReadonlySet<string>) {
  me ??= await currentUserId();
  const [side, listed, projs] = await Promise.all([amp.sidebar(), trial ? null : amp.threads({ limit: 200 }), projects()]);
  const threads = listed?.threads ?? side.recentThreads;
  const starters = new Map<string, string>();
  if (trial) await Promise.all(side.recentThreads.map(async t => {
    const messages = await discoveryHistory(t.id, t.v);
    const last = messages.at(-1);
    const at = me ? trialAnswerAt(messages, me, t.id, receipts) : undefined;
    if (messages[0]?.meta?.fromExecutorThreadID) starters.set(t.id, messages[0].meta.fromExecutorThreadID);
    t.parentThreadID ??= messages[0]?.meta?.fromExecutorThreadID;
    t.messageCount = messages.length;
    const state = last?.state?.type === 'error' ? 'error' : last?.state?.stopReason === 'tool_use' ? 'tool_use'
      : last?.role === 'assistant' && last.state?.type === 'complete' && last.state.stopReason === 'end_turn' ? 'idle' : 'working';
    t.statusMessage = publishedStatus(messages);
    t.meta = {
      ...t.meta, lastKnownAgentState: { state, messageID: last?.protocolMessageID ?? last?.messageId, updatedAt: last?.createdAt },
      lastUserMessageAt: at, lastUserMessageBy: at ? me : undefined,
    };
    t.updatedAt = last?.createdAt ?? t.updatedAt;
  }));
  noteThreads(side.recentThreads);
  const sideById = new Map(side.recentThreads.map((t: any) => [t.id, t]));
  const fam = family(side);
  const mine = threads.filter((t) => {
    const s: any = sideById.get(t.id);
    if (t.archived || s?.meta?.deleted) return false;
    if ((s?.labels ?? []).some((l: any) => (l.name ?? l) === 'shaper')) return false;
    return !me || !t.creatorUserID || t.creatorUserID === me;
  });
  const items = await listedItems(mine, sideById, open, receipts);
  await Promise.all(items.filter(i => i.kind === 'chat' && (i.asking || i.startedBy || fam.space.has(i.id) || open?.has(i.id))).map(async i => {
    const id = trial ? starters.get(i.id) : await sourceOf(i.id).catch(() => null);
    const starter = id && items.find(t => t.id === id);
    if (starter && starter !== i) i.starter = { id: starter.id, title: starter.title };
    else if (id && trial && trial.starts.get(i.id) === id) i.starter = { id, title: trial.spaces.get(id)! };
  }));
  // A live choice can be in tool_use without any status flag. Never infer a choice from its text.
  const busy = items.filter(i => i.kind === 'chat' && i.state === 'tool_use');
  for (let n = 0; n < busy.length; n += 6) {
    await Promise.all(busy.slice(n, n + 6).map(async i => {
      if (busy.length <= 6) i.dialog = await checkDialog(i.id);
      else {
        const version = sideById.get(i.id)?.v;
        i.dialog = Number.isSafeInteger(version) && version > 0 ? await checkDialog(i.id, version) : 'unknown';
      }
    }));
  }
  const spaces = items.filter((i) => i.kind === 'space');
  const kids = await Promise.all(spaces.map((s) => children(s.id)));
  const spaceIds = new Map([...fam.space, ...kids.flatMap((ids, n) => ids.map((id) => [id, spaces[n].id] as const))]);
  lastSpaceIds = spaceIds;
  // Work another thread or a Space started reports there, however Amp links it.
  for (const i of items) if (i.kind === 'chat') i.startedBy ??= fam.parent.get(i.id) ?? spaceIds.get(i.id) ?? null;
  const spaceOf = new Map([...spaceIds].map(([id, s]) => [id, fam.title(s) || spaces.find((x) => x.id === s)?.title || 'Untitled'] as const));
  const inSpace = new Set(spaceOf.keys());
  // A pinned chat or Space shows only in Pinned (decided 2026-11-29); its hover card says where it lives.
  const loose = items.filter((i) => i.kind === 'chat' && !inSpace.has(i.id) && !i.pinned);
  const placed = spaces.filter((s) => !s.pinned);
  const byTime = (a: Item, b: Item) => b.updatedAt.localeCompare(a.updatedAt);

  const out: Project[] = projs.map((p) => ({
    id: p.id,
    name: p.name,
    namespace: p.namespace,
    repo: repoName(p.repositoryURL),
    spaces: placed.filter((s) => s.projectId === p.id).sort(byTime),
    chats: loose.filter((c) => c.projectId === p.id).sort(byTime),
  }));
  const last = (p: Project) => [...p.spaces, ...p.chats].map((i) => i.updatedAt).sort().at(-1) ?? '';
  out.sort((a, b) => last(b).localeCompare(last(a)) || a.name.localeCompare(b.name));
  return {
    // Includes loaded Space children which navigation deliberately nests elsewhere.
    work: items,
    coverage: { loaded: items.length, limit: 200, complete: false },
    pinned: items.filter((i) => i.pinned).map((i) => (spaceOf.has(i.id) ? { ...i, spaceName: spaceOf.get(i.id) } : i)).sort(byTime),
    projects: out,
    spaces: placed.filter((s) => !s.projectId).sort(byTime),
    recent: loose.filter((c) => !c.projectId).sort(byTime),
  };
}

/**
 * The thread that started each chat, from its first message's `fromExecutorThreadID` (null when I started it).
 * Amp's started-threads list leaves out archived children, so this finds them. The first message never changes, so it is cached.
 */
const sourceFile = () => path.join(PATHS.state, 'thread-source.json');
let sources: Record<string, string | null> | undefined;
async function sourceOf(id: string): Promise<string | null> {
  sources ??= (() => {
    try {
      return JSON.parse(fs.readFileSync(sourceFile(), 'utf8'));
    } catch {
      return {};
    }
  })();
  if (id in sources!) return sources![id];
  const meta = (await amp.messagesPage(id, 0, 1)).messages[0]?.meta;
  if (!meta) return null;
  return (sources![id] = meta.fromExecutorThreadID ?? null);
}

/**
 * The first Space up this thread's chain of starters is `space` (for archived threads, which Amp's list leaves out).
 * Like Amp's walk, it stops at the first Space.
 */
async function startedIn(id: string, space: string, spaces: Set<string>): Promise<boolean> {
  const seen = new Set<string>();
  for (let s = await sourceOf(id); s && !seen.has(s); s = await sourceOf(s)) {
    if (spaces.has(s)) return s === space;
    seen.add(s);
  }
  return false;
}

/**
 * A Space's threads, for its internal sidebar: the threads it started and, under each, the threads started from it at
 * any depth (`depth` 1; the UI folds them, as Amp's Space panel does). Newest first, archived ones last.
 */
export async function spaceThreads(space: string) {
  const [{ threads: all }, side] = await Promise.all([amp.threads({ limit: 200, includeArchived: true }), amp.sidebar()]);
  noteThreads(side.recentThreads);
  const fam = family(side);
  const spaces = new Set([space, ...all.filter((t) => t.agentMode === 'project-puck').map((t) => t.id)]);
  const archivedKids = (
    await Promise.all(all.filter((t) => t.archived).map(async (t) => ((await startedIn(t.id, space, spaces).catch(() => false)) ? t.id : null)))
  ).filter((id): id is string => Boolean(id));
  fs.mkdirSync(PATHS.state, { recursive: true });
  fs.writeFileSync(sourceFile(), JSON.stringify(sources ?? {}));
  const listed = [...fam.space].filter(([, s]) => s === space).map(([id]) => id);
  const ids = [...new Set([...(await children(space)), ...listed, ...archivedKids])];
  if (!ids.length) return [];
  const { threads } = await amp.threads({ limit: ids.length, includeArchived: true, threadIDs: ids });
  const sideById = new Map(side.recentThreads.map((t: any) => [t.id, t]));
  const rows = (await listedItems(threads, sideById))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt.localeCompare(a.updatedAt));
  // Nest each row under its starter when both are in the same group (active or archived).
  const parentOf = (i: Item) => {
    const p = fam.parent.get(i.id) ?? sources?.[i.id] ?? undefined;
    return rows.find((r) => r.id === p && r.archived === i.archived);
  };
  const under = new Map<string, Item[]>();
  for (const r of rows) {
    const p = parentOf(r);
    if (p) under.set(p.id, [...(under.get(p.id) ?? []), r]);
  }
  const out: Item[] = [];
  const add = (r: Item, depth: number) => {
    if (out.some((o) => o.id === r.id)) return;
    out.push({ ...r, depth: Math.min(depth, 1) });
    for (const k of under.get(r.id) ?? []) add(k, depth + 1);
  };
  for (const r of rows) if (!parentOf(r)) add(r, 0);
  for (const r of rows) add(r, 0);
  return out;
}

/** Archived chats and Spaces, newest first (Settings > Archived Chats). */
export async function archived() {
  const { threads } = await amp.threads({ limit: 100, includeArchived: true });
  return threads
    .filter((t) => t.archived && t.agentMode !== 'puck')
    .map((t) => toItem(t, undefined))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The title of Cue's one-shot background Puck readings (server/puck-ask.ts). */
export const CUE_BACKGROUND = 'Cue (background)';

/**
 * Puck conversations as Amp's Puck list shows them (docs/capability-map.md, Puck): not archived, with messages
 * or pinned, and not an editor chat. Pinned first, then newest first; the UI folds ones idle for 72 hours.
 */
export type PuckConversation = { id: string; title: string; updatedAt: string; pinned: boolean };
/** Exact recovery lookup is independent of the bounded recent search, but never of current ownership. */
export async function puckConversation(id: string, ownerId: string): Promise<PuckConversation | null> {
  const { threads } = await amp.threads({ limit: 1, threadIDs: [id], includeArchived: true });
  const t = threads.find(t => t.id === id);
  if (!t || t.creatorUserID !== ownerId || t.agentMode !== 'puck' || t.archived || await isEditorChat(id, true)) return null;
  return { id, title: t.title || 'Untitled', updatedAt: t.userLastInteractedAt ? new Date(t.userLastInteractedAt).toISOString() : new Date(t.created).toISOString(), pinned: Boolean(t.pinned) };
}
export async function puckConversations(): Promise<PuckConversation[]> {
  const found: { id: string; title: string; updatedAt: string }[] = JSON.parse(await cli(['threads', 'search', 'puck:true archived:false', '--json', '--limit', '100']));
  if (!found.length) return [];
  const owner = await currentUserId();
  const { threads } = await amp.threads({ limit: found.length, threadIDs: found.map((f) => f.id) });
  const byId = new Map(threads.map((t) => [t.id, t]));
  const rows = await Promise.all(
    found.map(async (f) => {
      const t = byId.get(f.id);
      if (owner && (!t || t.creatorUserID !== owner || t.agentMode !== 'puck' || t.archived)) return null;
      const pinned = Boolean(t?.pinned);
      if (!pinned && !(t?.messageCount > 0)) return null;
      // Cue's one-shot background readings, while they run; each is archived as soon as it answers.
      if (t?.title === CUE_BACKGROUND) return null;
      if (await isEditorChat(f.id).catch(() => false)) return null;
      return { id: f.id, title: t?.title || f.title || 'Untitled', updatedAt: f.updatedAt, pinned };
    }),
  );
  saveEditorChats();
  return rows.filter((r): r is PuckConversation => r !== null).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Amp's sideview editor starts Puck chats that Amp's Puck list leaves out. The only sign we can read is the tag the
 * editor wraps the first message in. The first message never changes, so the answer is cached.
 */
const editorFile = () => path.join(PATHS.state, 'puck-editor-chats.json');
let editorChats: Record<string, boolean> | undefined;
async function isEditorChat(id: string, force = false): Promise<boolean> {
  editorChats ??= (() => {
    try {
      return JSON.parse(fs.readFileSync(editorFile(), 'utf8'));
    } catch {
      return {};
    }
  })();
  if (!force && id in editorChats!) return editorChats![id];
  const first = (await amp.messagesPage(id, 0, 1)).messages[0];
  const text = (first?.content ?? []).map((b: any) => b.text ?? '').join('\n');
  return (editorChats![id] = text.includes('<sideview_editor>'));
}
function saveEditorChats() {
  fs.mkdirSync(PATHS.state, { recursive: true });
  fs.writeFileSync(editorFile(), JSON.stringify(editorChats ?? {}));
}
