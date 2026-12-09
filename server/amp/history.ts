import { amp } from './internal.ts';

/**
 * A chat's history over HTTP (`getThreadMessagesPage`), latest messages first, so the socket can resume from
 * the thread's version instead of replaying everything (docs/capability-map.md, Threads, "Loading a chat fast").
 * Events have the shape of client_resume's replay: `message_added` with the message's protocol ID.
 */

export type HistoryEvent = { method: string; params: any };
export type History = { version: number; events: HistoryEvent[] };

const PAGE = 500; // Amp's maximum page size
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

/** The newest completed assistant reply, from the tail pages only. Undefined when the thread has none yet. */
/** The newest complete reply; with `stopped`, a reply that failed counts too, so an error stop has a source. */
export async function lastReply(id: string, stopped = false) {
  const about = hints.get(id)?.count ?? (await countAbout(id));
  let tail = await rest(id, Math.max(0, about - TAIL));
  if (!tail.length && about > 0) tail = await rest(id, 0);
  const m = tail.filter((m) => m.role === 'assistant' && (m.state?.type === 'complete' || (stopped && m.state?.type === 'error'))).at(-1);
  if (!m) return undefined;
  const text = (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim();
  return { message: (m.protocolMessageID ?? m.messageId) as string, content: m.content, text };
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
