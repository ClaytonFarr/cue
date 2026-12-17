import { amp } from './internal.ts';

/**
 * A chat's history over HTTP (`getThreadMessagesPage`), latest messages first, so the socket can resume from
 * the thread's version instead of replaying everything (docs/capability-map.md, Threads, "Loading a chat fast").
 * Events have the shape of client_resume's replay: `message_added` with the message's protocol ID.
 */

export type HistoryEvent = { method: string; params: any };
export type History = { version: number; events: HistoryEvent[] };

const PAGE = 500; // Amp's maximum page size
const RELAY_BACK = 400;
const TAIL = 40;

/** Message counts and versions from listSidebarRecentThreads, which the sidebar fetches every 15 s. */
const hints = new Map<string, { count: number; version: number }>();
export function noteThreads(list: any[]) {
  for (const t of list) if (typeof t?.messageCount === 'number' && typeof t?.v === 'number') hints.set(t.id, { count: t.messageCount, version: t.v });
}

const exists = (id: string, i: number) => amp.messagesPage(id, i, 1).then((r) => r.messages.length > 0);

// A new chat often has no sidebar count. One page can answer the whole question.
async function recent(id: string) {
  const count = hints.get(id)?.count;
  if (count !== undefined) return { count };
  const page = await amp.messagesPage(id, 0, 200);
  if (!page.messages.length || page.nextMessageIndex === null) return { count: page.messages.length, messages: page.messages };
  // Long chat without a count: locate the tail without a burst or downloading the middle.
  let lo = page.nextMessageIndex, hi = lo * 2;
  while (hi <= 12800 && await exists(id, hi)) { lo = hi; hi *= 2; }
  while (hi <= 12800 && hi - lo > 50) {
    const mid = Math.floor((lo + hi) / 2);
    if (await exists(id, mid)) lo = mid;
    else hi = mid;
  }
  return { count: lo };
}

function toEvents(messages: any[]): HistoryEvent[] {
  // Compaction summaries (role "info") are not in the replay either.
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ method: 'message_added', params: { message: { ...m, messageId: m.protocolMessageID ?? m.messageId } } }));
}

/** Pages from `from` to the end. */
async function rest(id: string, from: number) {
  const out: any[] = [];
  for (let i: number | null = from; i !== null; ) {
    const r = await amp.messagesPage(id, i, PAGE);
    out.push(...r.messages);
    i = r.messages.length ? r.nextMessageIndex : null;
  }
  return out;
}

/** Every message of a thread, oldest first: one full read. */
export const allMessages = (id: string) => rest(id, 0);

// In-memory worker cursors. Keep one overlapping message: a streaming reply can finish
// without advancing the count, and a rewind can replace the message at that position.
const snapshots = new Map<string, { version?: number; messages: any[] }>();
const updating = new Map<string, Promise<any[]>>();
const messageID = (m: any) => m?.protocolMessageID ?? m?.messageId;
export async function discoveryHistory(id: string, version?: number): Promise<any[]> {
  const pending = updating.get(id);
  if (pending) {
    const result = await pending;
    if (version === undefined || snapshots.get(id)?.version === version) return result;
  }
  const prior = snapshots.get(id);
  if (version !== undefined && version > 0 && prior?.version === version) return prior.messages;
  const refresh = async () => {
    const from = Math.max(0, (prior?.messages.length ?? 0) - 1);
    const tail = await rest(id, from);
    const anchor = messageID(prior?.messages[from]);
    const messages = !from ? tail : anchor && messageID(tail[0]) === anchor
      ? [...prior!.messages.slice(0, from), ...tail] : await allMessages(id);
    snapshots.delete(id);
    if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(id, { version, messages });
    return messages;
  };
  const request = refresh();
  updating.set(id, request);
  try { return await request; } finally { updating.delete(id); }
}

// Long threads may have only a tail, not a full snapshot. Keep positions, not bodies.
const positions = new Map<string, number>();
function remember(id: string, message: string, index: number) {
  if (positions.size >= 2048) positions.delete(positions.keys().next().value!);
  positions.set(`${id}/${message}`, index);
}

/** A cursor locates a source, never authorizes it. Always read the actual message again. */
export async function sourceAt(id: string, message: string) {
  const index = positions.get(`${id}/${message}`) ?? snapshots.get(id)?.messages.findIndex(m => messageID(m) === message) ?? -1;
  if (index < 0) return findHistoryMessage(id, message);
  const m = (await amp.messagesPage(id, index, 1)).messages[0];
  return messageID(m) === message && (m.role === 'user' || m.role === 'assistant') ? m : undefined;
}

export function discoveryCount(id: string) { return hints.get(id)?.count ?? snapshots.get(id)?.messages.length; }

/** Exact authorized page lookup, independent of replay suppression during a streaming reply. */
export async function findHistoryMessage(id: string, messageId: string) {
  for (let i: number | null = 0; i !== null; ) {
    const page = await amp.messagesPage(id, i, PAGE);
    const message = page.messages.find(m => (m.role === 'user' || m.role === 'assistant') && (m.protocolMessageID ?? m.messageId) === messageId);
    if (message) {
      remember(id, messageId, i + page.messages.indexOf(message));
      return message;
    }
    i = page.messages.length ? page.nextMessageIndex : null;
  }
  return undefined;
}

// A relay can carry the owner's ID. Check the sending turn, not the thread's origin or activity time.
export function directTurn(m: any) {
  const meta = m.meta;
  return m.role === 'user' && Number.isFinite(meta?.sentAt) && !meta.fromToolUseID && !meta.fromExecutorThreadID
    && !meta.fromSubagentToolUseID && !meta.fromAutomation && !meta.fromThreadOutsideSpace;
}

/**
 * What the owner wrote themselves in a thread after `since` (ms): user messages with their `meta.fromUserID` and no
 * `fromToolUseID` or `fromExecutorThreadID`, which mark a message another thread sent (O 2026-12-09). Read back from the
 * end only as far as `since`, at most WORDS_BACK messages, then forward from where the last read ended: each thread
 * costs a few pages once, then one page per change (`activity`, the caller's change time for it).
 */
export type OwnWords = { message: string; at: number; text: string };
const WORDS_BACK = 1_000;
const words = new Map<string, { activity: number; next: number; since: number; out: OwnWords[] }>();
export async function ownWords(id: string, owner: string, since: number, activity: number): Promise<OwnWords[]> {
  const c = words.get(id);
  if (c && c.since <= since && c.activity >= activity) return c.out.filter((w) => w.at > since);
  let from: number, messages: any[] | undefined;
  const snapshot = snapshots.get(id);
  if (snapshot?.version && snapshot.version === hints.get(id)?.version && snapshot.messages.some(m => m.meta?.sentAt >= activity)) {
    messages = snapshot.messages;
    from = 0;
  } else if (c && c.since <= since) from = c.next;
  else {
    const page = await recent(id);
    messages = page.messages;
    const end = page.count;
    from = messages ? 0 : end;
    // Pages of 100 back from the end until one starts before `since`; the count can be 50 short, so the read forward still reaches the end.
    while (from > 0 && end - from < WORDS_BACK) {
      from = Math.max(0, from - 100);
      if (!from) break;
      const first = (await amp.messagesPage(id, from, 1)).messages[0];
      if (first && Date.parse(first.createdAt) <= since) break;
    }
  }
  const read = messages ?? await rest(id, from);
  const fresh = read
    .filter((m) => directTurn(m) && m.meta.fromUserID === owner)
    .map((m) => ({ message: (m.protocolMessageID ?? m.messageId) as string, at: m.meta.sentAt as number,
      text: (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim() }))
    // Cue's own prompts go out under the person's name; a reading whose title change failed must not count as their words.
    .filter((w) => w.text && !/^Cue (ask reading|answer check|discussion)\./.test(w.text));
  const kept = c && c.since <= since ? c.out : [];
  const out = [...kept, ...fresh.filter((w) => !kept.some((k) => k.message === w.message))];
  words.set(id, { activity, next: from + read.length, since: c && c.since <= since ? c.since : since, out });
  return out.filter((w) => w.at > since);
}

/**
 * The newest complete reply, from the tail pages; with `stopped`, a reply that failed counts too, so an error stop has a
 * source. Undefined when the thread has none yet. A reply to an automated event, such as a GitHub CI update, is not the
 * work's report (2026-12-09: \"The repo has no CI\" became an ask under an earlier reply's waiting flag), so the reply
 * before that event stands for the work. `relay`: the message the reply answers came from another thread.
 */
export async function lastReply(id: string, stopped = false) {
  const hint = hints.get(id);
  const { count: about, messages } = hint && (hint.count <= TAIL || snapshots.get(id)?.version === hint.version)
    ? { count: hint.count, messages: await discoveryHistory(id, hint.version) } : await recent(id);
  let start = messages ? 0 : Math.max(0, about - TAIL);
  let msgs = messages ?? await rest(id, start);
  if (!msgs.length && about > 0) msgs = await rest(id, (start = 0));
  const first = start;
  // A long tool loop can push the prompt out of the tail: read back a page at a time, at most RELAY_BACK messages.
  const more = async () => {
    if (start === 0 || first - start >= RELAY_BACK) return 0;
    const from = Math.max(0, start - 100);
    const page = (await amp.messagesPage(id, from, start - from)).messages;
    msgs = [...page, ...msgs]; start = from;
    return page.length;
  };
  const done = (m: any) => m.role === 'assistant' && (m.state?.type === 'complete' || (stopped && m.state?.type === 'error'));
  // Tool and subagent results are user messages too; the prompt is the last user message with text.
  const prompt = (m: any) => m.role === 'user' && !m.meta?.fromSubagentToolUseID && (m.content ?? []).some((b: any) => b.type === 'text' && !b.hidden);
  const event = (m: any) => m.meta?.fromAutomation === true && m.meta.automationType === 'event';
  // Absolute message indices, so reading back a page never moves one already found.
  const at$ = (i: number) => msgs[i - start];
  const before = async (to: number, ok: (m: any) => boolean) => {
    for (let i = to - 1; ; i--) {
      if (i < start && !(await more())) return -1;
      if (ok(at$(i))) return i;
    }
  };
  let at = await before(start + msgs.length, done);
  if (at < 0) return undefined;
  let asked = await before(at, prompt);
  while (!stopped && asked >= 0 && event(at$(asked))) {
    const earlier = await before(asked, done);
    if (earlier < 0) break;
    at = earlier;
    asked = await before(at, prompt);
  }
  const m = at$(at);
  remember(id, messageID(m), at);
  const text = (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim();
  const relay = asked >= 0 && Boolean(at$(asked).meta?.fromToolUseID || at$(asked).meta?.fromExecutorThreadID);
  return { message: (m.protocolMessageID ?? m.messageId) as string, content: m.content, text, ...(relay ? { relay } : {}) };
}

/**
 * Loads the history. Calls `ontail` with the latest messages as soon as they arrive, then resolves with all of them
 * and a version to resume from. The version is read first, so it is never newer than the pages.
 */
export async function loadHistory(id: string, ontail: (events: HistoryEvent[]) => void): Promise<History> {
  const hint = hints.get(id);
  const metadata = hint ? undefined : (await amp.threads({ limit: 1, threadIDs: [id], includeArchived: true })).threads.find(t => t.id === id);
  const version = hint?.version ?? metadata?.v;
  if (typeof version !== 'number') throw new Error('thread version unknown');
  const snapshot = snapshots.get(id);
  if (version > 0 && snapshot?.version === version && snapshot.messages.at(-1)?.state?.type === 'complete') {
    const events = toEvents(snapshot.messages);
    ontail(events.slice(-TAIL));
    return { version, events };
  }
  // A count from the sidebar can be 15 s old; the tail page reads to the end, so a newer message is still in it.
  // We need every page for replay anyway. Without a count, start at zero rather than probing offsets.
  const about = hint?.count ?? metadata?.messageCount ?? 0;
  let start = Math.max(0, about - TAIL);
  let tail = await rest(id, start);
  if (!tail.length && start > 0) tail = await rest(id, (start = 0)); // the chat got shorter
  ontail(toEvents(tail.slice(-TAIL)));
  const chunks = [];
  for (let i = 0; i < start; i += PAGE) chunks.push(amp.messagesPage(id, i, Math.min(PAGE, start - i)).then((r) => r.messages));
  const head = (await Promise.all(chunks)).flat();
  hints.set(id, { count: head.length + tail.length, version });
  // A reply still streaming: its text chunks could apply twice on top of the page's copy, so take the full replay.
  const last = tail.at(-1);
  if (last?.role === 'assistant' && !['complete', 'cancelled', 'error'].includes(last.state?.type)) return { version: 0, events: [] };
  return { version, events: toEvents([...head, ...tail]) };
}
