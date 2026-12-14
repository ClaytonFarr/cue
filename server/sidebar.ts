import fs from 'node:fs';
import path from 'node:path';
import { amp as cli, currentUserId } from './amp/cli.ts';
import { PATHS } from './config.ts';
import { amp } from './amp/internal.ts';
import { generatedCuePrompt, noteThreads } from './amp/history.ts';
import { collectFamilyFacts, inspectFamily, sharingConflict } from './cue-family.ts';
import { explicitStart } from './cue-start.ts';
import type { ThreadSocket } from './amp/threadSocket.ts';
import type { CueReport } from './cue-producer.ts';
import type { CueSource } from './cue-store.ts';

/**
 * The sidebar (docs/build-plan.md, "Sidebar"): Puck, Pinned, Projects (their Spaces and the chats not in a
 * Space), Spaces with no project, Recent (chats with no project). A Space's child threads show only inside it.
 */

export type Item = {
  id: string;
  ownerId?: string;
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
  /** The owner's last message to it (Amp's `meta.lastUserMessageAt` when `lastUserMessageBy` is the owner), else null. */
  answeredAt?: string | null;
  /** When the agent last stopped (`meta.lastKnownAgentState.updatedAt`): its turn ended (idle) or it stopped with an error. */
  finishedAt?: string | null;
  /** The message ID of the turn Amp last saw finish (`meta.lastKnownAgentState` while idle); a new ID means a new finished turn. */
  finished?: string | null;
  archived: boolean;
  /** Commits Amp links to the work (`linkedCommitCount`). Amp's list has no pull request field (O 2026-12-08, 34 threads). */
  commits?: number;
  /** Navigation parent, not evidence of reporting or direction authority. */
  startedBy?: string | null;
  /** Metadata only. Dispatch also requires an owner start and unchanged history. */
  standalone?: boolean;
  privateVisibility?: boolean;
  /** Observations for local review, not a recipient list. */
  related?: string[];
  handAdded?: boolean;
  sharing?: boolean;
  family?: ReturnType<typeof inspectFamily>;
  /** The Space a pinned child thread belongs to, for Pinned's hover card. */
  spaceName?: string;
  /** In a Space's Chats: 1 when the row belongs under the nearest row above it with depth 0, which started it. */
  depth?: number;
};

export type Project = { id: string; name: string; namespace: string; repo: string | null; spaces: Item[]; chats: Item[] };

type LiveThread = Pick<ThreadSocket, 'threadId' | 'resumed' | 'log'>;

/** Neither a waiting flag nor an absent snapshot proves an opening or closure. */
export function cueDialogs(socket?: LiveThread) {
  const pending = new Map<string, { question: string; detail: string; spokenDetail: string; content: unknown[] }>();
  const closed = new Set<string>();
  // A changed question may still need review, but a closure cannot identify
  // which version it settled until a fresh snapshot resolves the conflict.
  const ambiguous = new Set<string>();
  const valid = (id: unknown): id is string => typeof id === 'string' && !!id.trim() && id.length <= 300;
  let preceding: { message: string; text: string } | undefined;
  const add = (r: any, context?: typeof preceding) => {
    if (!valid(r?.requestId)) return;
    closed.delete(r.requestId);
    pending.delete(r.requestId);
    if (r.status !== 'pending') return;
    const options = r.params?.options;
    const question = [options?.title, options?.message].find(t => typeof t === 'string' && t.trim());
    const labels = r.method === 'ui.confirm' ? ['Yes', 'No'] : r.method === 'ui.select' ? options?.options : null;
    const choices = Array.isArray(labels) && labels.length && labels.every(label => typeof label === 'string' && label.trim())
      ? `Choices: ${labels.map(label => `“${label}”`).join(', ')}` : '';
    const parts = [typeof options?.message === 'string' && options.message !== question && options.message.trim(),
      choices, r.method === 'ui.select' && options?.allowOther === true && 'You can also write another answer.'].filter(Boolean);
    const detail = [...parts, context && `Before the dialog: ${context.text}`].filter(Boolean).join('\n');
    pending.set(r.requestId, { question: question?.trim() || 'Review the dialog in the original chat.', detail, spokenDetail: parts.join(' '),
      content: [r.requestId, r.method, options, ...(context ? [context] : [])] });
  };
  if (socket?.resumed) for (const { method, params } of socket.log) {
    if (method === 'thread_truncated') { pending.clear(); closed.clear(); preceding = undefined; }
    if (method === 'delta' || method === 'tool_progress') preceding = undefined;
    if (method === 'message_added') {
      // Context only: the last visible preamble, never a tool/request identity or an answer.
      preceding = undefined;
      const m = params?.message, message = m?.protocolMessageID ?? m?.messageId;
      if (m?.role === 'assistant' && m.state?.type === 'complete' && valid(message) && /^M-[\w-]+$/.test(message) &&
          (m.messageId ?? message) === message && Array.isArray(m.content) && m.content.some((b: any) => b?.type === 'tool_use')) {
        const text = m.content.filter((b: any) => b?.type === 'text' && !b.hidden && typeof b.text === 'string').map((b: any) => b.text).join('\n').trim();
        if (text) preceding = { message, text };
      }
    }
    if (method !== 'plugin_message') continue;
    const { event, data } = params?.message ?? {};
    if (event === 'plugin.ui.snapshot') {
      const requests = Array.isArray(data?.requests) ? data.requests : [];
      const ids = new Set(requests.map((r: any) => r?.requestId));
      if (Array.isArray(data?.requests) && ids.size === requests.length &&
          requests.every((r: any) => valid(r?.requestId) && r.status === 'pending')) ambiguous.clear();
      else for (const key of pending.keys()) ambiguous.add(key);
      pending.clear();
      for (const r of requests) {
        if (!valid(r?.requestId)) continue;
        if (pending.has(r.requestId) || r.status !== 'pending') ambiguous.add(r.requestId);
        if (ambiguous.has(r.requestId)) { pending.delete(r.requestId); closed.delete(r.requestId); }
        else add(r);
      }
    } else if (event === 'plugin.ui.request_added') {
      const r = data?.request;
      if (valid(r?.requestId) && (pending.has(r.requestId) || r.status !== 'pending')) ambiguous.add(r.requestId);
      add(r, preceding);
    } else if (event === 'plugin.ui.request_removed' || event === 'plugin.ui.request_settled') {
      const id = data?.requestId ?? data?.request?.requestId;
      if (data?.request?.requestId != null && data.request.requestId !== id) {
        for (const key of [id, data.request.requestId]) { ambiguous.add(key); pending.delete(key); closed.delete(key); }
        continue;
      }
      if (!valid(id)) continue;
      pending.delete(id);
      if (!ambiguous.has(id)) closed.add(id);
    }
  }
  return { pending, closedDialogs: [...closed] };
}

/** A closure authorizes settlement of saved evidence, never a new request write. */
export function cueDialogSource(socket: LiveThread | undefined, source: CueSource, fresh = false) {
  if (!source.dialog || source.message || socket?.threadId !== source.thread) return;
  const { pending, closedDialogs } = cueDialogs(socket);
  const request = pending.get(source.dialog);
  if (request) return JSON.stringify(request.content);
  if (!fresh && closedDialogs.includes(source.dialog)) return { hash: source.hash };
}

const dialogWork = (w: Item, owner: string) => owner && w.standalone && w.ownerId === owner && w.kind === 'chat' &&
  w.model && !['puck', 'project-puck', 'subagent'].includes(w.model) && !w.startedBy && !w.archived;

// The helper pins one account. Keep failed and expired probes behind untried work, even if the list reorders.
let probes: { owner: string; ids: string[] } = { owner: '', ids: [] };
/** Reuse the chat's read path, not a subscription, mark-read or response. Bound new history loads per check. */
export async function discoverDialogs(work: Item[], owner: string, peek: (thread: string) => LiveThread | undefined,
  resume: (thread: string) => Promise<void>) {
  const candidates = new Set(work.filter(w => dialogWork(w, owner) && (w.state === 'running_tools' || w.state === 'streaming') && !peek(w.id)).map(w => w.id));
  const pending = probes.owner === owner ? probes.ids.filter(id => candidates.delete(id)) : [];
  pending.push(...candidates);
  const batch = pending.splice(0, 4);
  probes = { owner, ids: pending };
  await Promise.allSettled(batch.map(id => resume(id)));
  return cueDialogReports(work, owner, peek);
}

/** Independent of finished turns: a dialog may be the very first thing a running chat asks. */
export function cueDialogReports(work: Item[], owner: string, peek: (thread: string) => LiveThread | undefined): CueReport[] {
  const reports: CueReport[] = [];
  for (const w of work) {
    if (!dialogWork(w, owner)) continue;
    const socket = peek(w.id);
    if (socket?.threadId !== w.id) continue;
    for (const [dialog, { question, detail, content }] of cueDialogs(socket).pending) {
      reports.push({ thread: w.id, title: w.title, project: w.projectName ? { id: w.projectId, name: w.projectName } : null,
        dialog, message: '', content, asking: question, text: detail || question });
    }
  }
  return reports;
}

const repoName = (url: string | undefined) => (url ? url.replace(/^https?:\/\/[^/]+\/@?/, '').replace(/\.git$/, '') : null);

/** Amp's app counts a thread as waiting on the person when its waiting flag was set after their last message (O 2026-11-30). */
function asking(side: any): string | null {
  const s = side?.statusMessage;
  const last = side?.meta?.lastUserMessageAt;
  if (s?.waitingOnInput !== true || typeof s.updatedAt !== 'string' || typeof last !== 'string' ||
      !(Date.parse(s.updatedAt) > Date.parse(last))) return null;
  return (typeof s.text === 'string' && s.text.trim()) || 'Waiting for input';
}

/**
 * The owner's last message to the thread. Amp records who sent the last message (`meta.lastUserMessageBy`) beside its
 * time, so in a shared thread or Space the time can be someone else's (I; on the owner's account all 29 listed authors
 * were the owner, O 2026-12-08). Another person's message must not settle the owner's ask or hide a reply, so the time
 * counts only when its author is the thread's creator, whose threads are the only ones Cue lists; otherwise unknown.
 */
function answeredAt(t: any, side: any): string | null {
  const at = side?.meta?.lastUserMessageAt, by = side?.meta?.lastUserMessageBy;
  return typeof at === 'string' && typeof by === 'string' && by === (t.creatorUserID ?? side?.creatorUserID) ? at : null;
}

function toItem(t: any, side: any | undefined): Item {
  const mode = t.agentMode ?? side?.agentMode ?? side?.meta?.agentMode ?? null;
  const at = side?.updatedAt ?? (t.userLastInteractedAt ? new Date(t.userLastInteractedAt).toISOString() : new Date(t.created).toISOString());
  return {
    id: t.id,
    ownerId: t.creatorUserID,
    privateVisibility: (t.visibility ?? t.meta?.visibility) === 'private' && !sharingConflict(t),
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
    asking: asking(side),
    answeredAt: answeredAt(t, side),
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
  const ids = (await amp.startedThreads(space)).map((t) => t.threadID);
  childCache.set(space, { at: Date.now(), ids });
  return ids;
}

/** Dispatch cannot rely on navigation's cached Space lists or infer independence from a missing row.
 * The read-only preflight receives fixed stage names only, never account data. */
export async function privateWorker(id: string, ownerId: string, stage?: (code: string) => void) {
  const reject = (code: string) => { stage?.(code); return undefined; };
  stage?.('thread-read');
  const { threads } = await amp.threads({ threadIDs: [id], limit: 1 });
  const [thread] = threads;
  if (threads.length !== 1 || thread.id !== id) return reject('thread-not-unique');
  if (thread.creatorUserID !== ownerId) return reject(thread.creatorUserID == null ? 'owner-missing' : 'owner-mismatch');
  if (thread.archived !== false) return reject(thread.archived === true ? 'archived' : 'archive-state-unknown');
  const visibility = thread.visibility === undefined ? thread.meta?.visibility : thread.visibility;
  if (visibility !== 'private') return reject(visibility == null ? 'visibility-missing' : 'visibility-not-private');
  if (thread.meta?.visibility !== undefined && thread.meta.visibility !== visibility) return reject('visibility-conflict');
  if (thread.multiplayerExpiresAt != null || thread.meta?.multiplayerExpiresAt != null) return reject('multiplayer-set');
  if (sharingConflict(thread)) return reject('privacy-conflict');
  const bound = explicitStart(ownerId, id);
  if (bound || thread.multiplayerExpiresAt === undefined) {
    // Amp only permits multiplayer on non-private work. Require independent
    // current confirmation, not the visibility requested at creation.
    stage?.('privacy-read');
    const meta = await amp.metadata(id);
    if (meta?.visibility !== 'private' || sharingConflict(meta) || meta.archived ||
        (meta.id != null && meta.id !== id) || (meta.creatorUserID != null && meta.creatorUserID !== ownerId) ||
        meta.parentThreadID != null || meta.joinedSpaceThreadID != null || meta.createdByThreadID != null ||
        meta.origin?.sourceThreadID != null || meta.origin?.sourceToolUseID != null || meta.parentSetByUser ||
        meta.startedBy != null || meta.meta?.deleted) return reject('privacy-conflict');
  }
  stage?.('sidebar-read');
  const { recent, ancestors, spaces } = await amp.sidebar().then(side => {
    if (side.recentThreadsHasMore !== false) {
      stage?.(side.recentThreadsHasMore === true ? 'sidebar-partial' : 'sidebar-completeness-unknown');
      throw new Error('Incomplete sidebar relationships');
    }
    const spaces = new Set<string>();
    for (const row of side.recentThreads) {
      const mode = row.agentMode ?? row.meta?.agentMode;
      if (typeof mode !== 'string' || !mode.trim() || (row.meta?.agentMode != null && row.meta.agentMode !== mode)) {
        stage?.(typeof mode !== 'string' || !mode.trim() ? 'sidebar-mode-missing' : 'sidebar-mode-conflict');
        throw new Error('Unknown sidebar thread type');
      }
      if (mode !== 'project-puck') continue;
      if (typeof row.id !== 'string' || !row.id.startsWith('T-')) {
        stage?.('space-id-missing');
        throw new Error('Missing Space identity');
      }
      spaces.add(row.id);
    }
    return { recent: side.recentThreads.filter(t => t.id === id), ancestors: side.sourceThreadAncestors?.[id], spaces };
  });
  if (recent.length !== 1) return reject(recent.length ? 'sidebar-duplicate' : 'sidebar-absent');
  if (sharingConflict(recent[0])) return reject('privacy-conflict');
  stage?.('target-metadata');
  const item = toItem(thread, recent[0]);
  const facts = collectFamilyFacts({ ownerId, id, item, thread, recent: recent[0], ancestors });
  if (!facts.standalone) {
    if (facts.handAdded) return reject('parent-set');
    if (facts.related.length) return reject('related-thread');
    if (thread.origin?.sourceToolUseID != null || recent[0].origin?.sourceToolUseID != null) return reject('tool-origin');
    return reject('target-metadata-conflict');
  }
  stage?.('space-membership-read');
  for (const space of spaces) if ((await amp.startedThreads(space)).some(child => child.threadID === id)) return reject('space-member');
  return item;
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
  return { parent, space };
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
export function sidebar() {
  const mine = (reading ??= readSidebar().finally(() => { if (reading === mine) reading = null; }));
  return mine;
}
export function sidebarChanged() { reading = null; }

export async function readSidebar(inspection = false) {
  me ??= await currentUserId();
  const [{ threads }, side, projs] = await Promise.all([amp.threads({ limit: 200 }), amp.sidebar(), inspection ? [] : projects()]);
  noteThreads(side.recentThreads);
  const sideById = new Map(side.recentThreads.map((t: any) => [t.id, t]));
  const fam = family(side);
  // A conflicting creator in either list must not expose the other row's
  // title, project, status or pinned Space name in the personal snapshot.
  const foreign = new Set<string>();
  const owned = new Set<string>(), possibleSpaces = new Set<string>();
  for (const t of [...threads, ...side.recentThreads]) {
    if (me && t.creatorUserID != null && t.creatorUserID !== me) foreign.add(t.id);
    if (me && t.creatorUserID === me) owned.add(t.id);
    if ([t.agentMode, t.meta?.agentMode].includes('project-puck')) possibleSpaces.add(t.id);
  }
  let complete = !inspection && ![...possibleSpaces].some(id => owned.has(id) && foreign.has(id));
  let excludedForeign = 0, excludedUnknown = 0;
  const mine = threads.filter((t) => {
    const s: any = sideById.get(t.id);
    if (t.archived || s?.meta?.deleted) return false;
    if ((s?.labels ?? []).some((l: any) => (l.name ?? l) === 'shaper')) return false;
    // Skipping a potentially owned Space also skips its membership check.
    if (me && !t.creatorUserID && possibleSpaces.has(t.id)) complete = false;
    if (foreign.has(t.id)) { excludedForeign++; return false; }
    if (me && !t.creatorUserID) { excludedUnknown++; return false; }
    return true;
  });
  const items = mine.map((t) => toItem(t, sideById.get(t.id)));
  const spaces = items.filter((i) => i.kind === 'space');
  const chatIds = new Set(items.filter(i => i.kind === 'chat' && i.model && !['puck', 'subagent'].includes(i.model)).map(i => i.id));
  const loadedSpaces = new Set(spaces.map(s => s.id));
  const kids: string[][] = inspection ? [] : await Promise.all(spaces.map(s => children(s.id).catch(() => { complete = false; return []; })));
  const spaceIds = new Map([...fam.space, ...kids.flatMap((ids, n) => ids.map((id) => [id, spaces[n].id] as const))]);
  lastSpaceIds = spaceIds;
  // Keep the navigation grouping separate from the observed relationships.
  items.forEach((item, index) => {
    const { id } = item;
    if (item.kind === 'chat') item.startedBy ??= fam.parent.get(id) ?? spaceIds.get(id) ?? null;
    const facts = collectFamilyFacts({ ownerId: me ?? '', id, item, thread: mine[index], recent: sideById.get(id),
      ancestors: [...(side.sourceThreadAncestors?.[id] ?? []), ...spaces.filter((_, n) => kids[n]?.includes(id)).map(s => s.id)] });
    item.standalone = complete && facts.standalone;
    if (!inspection) {
      item.related = facts.related;
      item.handAdded = facts.handAdded;
      item.sharing = facts.sharing;
      item.family = inspectFamily(facts, [mine[index], sideById.get(id)], chatIds, loadedSpaces, foreign);
    }
  });
  const spaceOf = new Map([...spaceIds].map(([id, s]) => [id, spaces.find(x => x.id === s)?.title || 'Untitled'] as const));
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
    relationshipsComplete: complete,
    coverage: { loaded: items.length, limit: 200, complete: false, excludedForeign, excludedUnknown },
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
  const meta = (await amp.messagesPage(id, 0, 1)).messages[0]?.meta ?? {};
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
  const ids = [...new Set([...(await children(space).catch(() => [])), ...listed, ...archivedKids])];
  if (!ids.length) return [];
  const { threads } = await amp.threads({ limit: ids.length, includeArchived: true, threadIDs: ids });
  const sideById = new Map(side.recentThreads.map((t: any) => [t.id, t]));
  const rows = threads
    .map((t) => toItem(t, sideById.get(t.id)))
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
  if (!t || t.creatorUserID !== ownerId || t.agentMode !== 'puck' || t.archived || await internalChat(id, true)) return null;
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
      if (await internalChat(f.id).catch(() => true)) return null;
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
const editorFile = () => path.join(PATHS.state, 'puck-internal-chats-v2.json');
let editorChats: Record<string, boolean> | undefined;
async function internalChat(id: string, force = false): Promise<boolean> {
  editorChats ??= (() => {
    try {
      return JSON.parse(fs.readFileSync(editorFile(), 'utf8'));
    } catch {
      return {};
    }
  })();
  if (!force && id in editorChats!) return editorChats![id];
  const first = (await amp.messagesPage(id, 0, 1)).messages[0];
  // Do not cache an empty conversation before its first prompt arrives.
  if (!first) return !force;
  const text = (first.content ?? []).map((b: any) => b.text ?? '').join('\n').trim();
  return (editorChats![id] = text.includes('<sideview_editor>') || generatedCuePrompt(text));
}
function saveEditorChats() {
  fs.mkdirSync(PATHS.state, { recursive: true });
  fs.writeFileSync(editorFile(), JSON.stringify(editorChats ?? {}));
}
