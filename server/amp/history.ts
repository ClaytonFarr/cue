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

/** Message count within `slack`: parallel 1-message probes, two rounds. */
async function countAbout(id: string): Promise<number> {
  const steps = [25, 50, 100, 200, 400, 800, 1600, 3200, 6400, 12800];
  const hit = await Promise.all(steps.map((i) => exists(id, i)));
  let lo = 0;
  let hi = Infinity;
  steps.forEach((i, k) => (hit[k] ? (lo = Math.max(lo, i)) : (hi = Math.min(hi, i))));
  if (hi === Infinity || hi - lo <= 50) return lo;
  const mid = Array.from({ length: 7 }, (_, k) => Math.round(lo + ((hi - lo) * (k + 1)) / 8));
  const hit2 = await Promise.all(mid.map((i) => exists(id, i)));
  mid.forEach((i, k) => hit2[k] && (lo = Math.max(lo, i)));
  return lo;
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

/** Exact authorized page lookup, independent of replay suppression during a streaming reply. */
export async function findHistoryMessage(id: string, messageId: string) {
  for (let i: number | null = 0; i !== null; ) {
    const page = await amp.messagesPage(id, i, PAGE);
    const message = page.messages.find(m => (m.role === 'user' || m.role === 'assistant') && (m.protocolMessageID ?? m.messageId) === messageId);
    if (message) return message;
    i = page.messages.length ? page.nextMessageIndex : null;
  }
  return undefined;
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
  let from: number;
  if (c && c.since <= since) from = c.next;
  else {
    // Most Puck chats and short threads end before message 200: one probe, then one page from the start.
    const end = hints.get(id)?.count ?? ((await exists(id, 200)) ? await countAbout(id) : 0);
    from = end;
    // Pages of 100 back from the end until one starts before `since`; the count can be 50 short, so the read forward still reaches the end.
    while (from > 0 && end - from < WORDS_BACK) {
      from = Math.max(0, from - 100);
      const first = (await amp.messagesPage(id, from, 1)).messages[0];
      if (first && Date.parse(first.createdAt) <= since) break;
    }
  }
  const read = await rest(id, from);
  const fresh = read
    .filter((m) => m.role === 'user' && m.meta?.fromUserID === owner && !m.meta.fromToolUseID && !m.meta.fromExecutorThreadID && typeof m.meta.sentAt === 'number')
    .map((m) => ({ message: (m.protocolMessageID ?? m.messageId) as string, at: m.meta.sentAt as number,
      text: (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim() }))
    // Cue's own prompts go out under the person's name; a reading whose title change failed must not count as their words.
    .filter((w) => w.text && !/^Cue (ask reading|answer check)\./.test(w.text));
  const kept = c && c.since <= since ? c.out : [];
  const out = [...kept, ...fresh.filter((w) => !kept.some((k) => k.message === w.message))];
  words.set(id, { activity, next: from + read.length, since: c && c.since <= since ? c.since : since, out });
  return out.filter((w) => w.at > since);
}

/** The newest completed assistant reply, from the tail pages only. Undefined when the thread has none yet. */
/** The newest complete reply; with `stopped`, a reply that failed counts too, so an error stop has a source. */
export async function lastReply(id: string, stopped = false) {
  const about = hints.get(id)?.count ?? (await countAbout(id));
  let start = Math.max(0, about - TAIL);
  let tail = await rest(id, start);
  if (!tail.length && about > 0) tail = await rest(id, (start = 0));
  let at = tail.length - 1;
  while (at >= 0 && !(tail[at].role === 'assistant' && (tail[at].state?.type === 'complete' || (stopped && tail[at].state?.type === 'error')))) at--;
  if (at < 0) return undefined;
  const m = tail[at];
  const text = (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim();
  // The message it answers came from another thread (an agent's relay, O 2026-12-09): the reply goes back there. That is
  // the last user message with text before it; tool and subagent results are user messages too. A long tool loop can
  // push it out of the tail, so read back a page at a time, at most RELAY_BACK messages.
  const prompt = (m: any) => m.role === 'user' && !m.meta?.fromSubagentToolUseID && (m.content ?? []).some((b: any) => b.type === 'text' && !b.hidden);
  let asked = tail.slice(0, at).filter(prompt).at(-1);
  for (let lo = start; !asked && lo > 0 && start - lo < RELAY_BACK; ) {
    const from = Math.max(0, lo - 100);
    asked = (await amp.messagesPage(id, from, lo - from)).messages.filter(prompt).at(-1);
    lo = from;
  }
  const relay = Boolean(asked?.meta?.fromToolUseID || asked?.meta?.fromExecutorThreadID);
  return { message: (m.protocolMessageID ?? m.messageId) as string, content: m.content, text, ...(relay ? { relay } : {}) };
}

/**
 * Loads the history. Calls `ontail` with the latest messages as soon as they arrive, then resolves with all of them
 * and a version to resume from. The version is read first, so it is never newer than the pages.
 */
export async function loadHistory(id: string, ontail: (events: HistoryEvent[]) => void): Promise<History> {
  const hint = hints.get(id);
  const version = hint?.version ?? (await amp.threads({ limit: 1, threadIDs: [id], includeArchived: true })).threads[0]?.v;
  if (typeof version !== 'number') throw new Error('thread version unknown');
  // A count from the sidebar can be 15 s old; the tail page reads to the end, so a newer message is still in it.
  const about = hint?.count ?? (await countAbout(id));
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
