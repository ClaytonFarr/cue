import { CoordinatorJournal } from './coordinator-journal.ts';
import { CueWorker } from './cue-worker.ts';
import { verifiedOpening } from './cue-start.ts';
import { CoordinatorOperations, cueMessageMatch } from './coordinator-operations.ts';
import { coordinatorIdentity } from './coordinator-identity.ts';
import { VERIFIED_AUTH, accountToken, accountUserId, onAccountAuthStop } from './account-auth.ts';
import { BASE, PATHS } from './config.ts';
import fs from 'node:fs';
import path from 'node:path';
import { CUE_BACKGROUND, discoverDialogs, cueDialogs, cueDialogSource, privateWorker, puckConversation, sidebar } from './sidebar.ts';
import { allMessages, cueReply, findHistoryMessage, puckReply, ownerDialog, ownerPrompted, ownWords, type DirectionEvidence } from './amp/history.ts';
import { amp as cli } from './amp/cli.ts';
import { amp } from './amp/internal.ts';
import { messageId } from './amp/threadSocket.ts';
import { cueCatchUp, CUE_FIRST_DAYS, type CueCaughtUp, type CueSaid } from './cue-producer.ts';
import { startPuck } from './amp/internal.ts';
import { existingThreadSocket, threadSocket } from './amp/threadSocket.ts';
import Database from 'better-sqlite3';
import { CueStore, cueSourceHash } from './cue-store.ts';
import { CueService, discussionReads } from './cue-service.ts';
import { CueDirections } from './cue-direction.ts';
import { puckAsker } from './puck-ask.ts';
import { CueLoop, CueUrgency, ranked } from './cue-loop.ts';
import { cueTransport, history, watchMovement } from './cue-transport.ts';
import { agentSettings, directAgentAvailable, directProvider, interactiveJobs, startReading, discussionStatus, endDiscussion, excludedDiscussion, finishReading } from './cue-discussion-service.ts';
import { followups, outsideSidebar } from './cue-followups.ts';
import { modelJobs } from './model-jobs.ts';
import { EventEmitter } from 'node:events';

let root: CoordinatorOperations | undefined;
let knowledge: CueService | undefined;

/** The last good check of each source: the hash of its exact text and when. Never the text itself. */
const sourceCache = new Map<string, { hash: string; at: number }>();
/**
 * One read of a thread's history serves every source in it, and every step of a send, for 15 seconds: the evidence
 * check, then each operation's source check on discover, dispatch and attempt. Amp limits full reads of one thread (O
 * 2026-12-08, the first live send: "Too many full reads of this thread. Try again in a minute." after about six reads
 * of one source thread), and several asks often come from one thread. Receipts, which look for a message just sent,
 * never use it.
 */
const reads = new Map<string, { at: number; messages: Promise<any[]> }>();
const RECHECK_MS = 15_000;
function cacheHistory(thread: string, messages: Promise<any[]>) {
  const mine = { at: Date.now(), messages };
  reads.set(thread, mine);
  // Kept only for its 15 seconds: a whole history is large.
  const drop = () => { if (reads.get(thread) === mine) reads.delete(thread); };
  mine.messages.then(() => setTimeout(drop, RECHECK_MS).unref?.(), drop);
  return mine;
}
async function sourceMessage(thread: string, message: string) {
  const read = () => cacheHistory(thread, allMessages(thread));
  const find = (ms: any[]) => ms.find(m => (m.role === 'user' || m.role === 'assistant') && (m.protocolMessageID ?? m.messageId) === message);
  const hit = reads.get(thread);
  if (discussionReads.getStore()?.delete(thread) || !hit || Date.now() - hit.at >= RECHECK_MS) return find(await read().messages);
  // A read started before this message finished may lack it, or hold it unfinished: read the thread once more.
  const found = find(await hit.messages);
  return found && (found.role !== 'assistant' || found.state?.type === 'complete') ? found : find(await read().messages);
}
/** A source rechecked within a minute is reused: the page refreshes every 15 seconds and a saved message rarely changes. */
const SOURCE_FRESH_MS = 60_000;
/**
 * An older check still answers a plain read at once, and the source is re-checked behind it, one source at a time
 * (Amp rejects bursts of page reads). Re-checking every source in line made a reload after a minute away wait 18.6 s
 * for Home's asks (O 2026-12-08, the owner's account). A source Amp reports gone drops out of the next read.
 */
const rechecking = new Set<string>();
let recheckQueue: Promise<unknown> = Promise.resolve();
/**
 * The last good checks are kept across helper restarts, per owner, so the first read after a restart or deploy answers
 * at once and re-checks behind it, instead of checking every source in line (about 18 s on the owner's account, O
 * 2026-12-08). Only hashes and times are kept; a check older than 30 days is dropped, and every
 * saved check is re-checked behind the first read that uses it. A source that re-check finds gone drops out.
 */
const checksFile = (ownerId: string) => path.join(PATHS.state, `cue-source-checks-${ownerId}.json`);
function loadChecks(ownerId: string) {
  try {
    const saved = JSON.parse(fs.readFileSync(checksFile(ownerId), 'utf8'));
    for (const [key, v] of Object.entries<any>(saved)) {
      if (typeof v?.hash === 'string' && Number.isFinite(v.at) && Date.now() - v.at < 30 * 86_400_000) sourceCache.set(key, { hash: v.hash, at: Math.min(v.at, Date.now() - SOURCE_FRESH_MS) });
    }
  } catch { /* None saved yet, or unreadable: sources are checked in line, as on a first start. */ }
}
let saving: ReturnType<typeof setTimeout> | undefined;
function saveChecks(ownerId: string) {
  clearTimeout(saving);
  saving = setTimeout(() => {
    try {
      const file = checksFile(ownerId);
      fs.mkdirSync(PATHS.state, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(sourceCache)), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    } catch { /* The checks still serve this run; the next start checks in line. */ }
  }, 1000);
  saving.unref?.();
}

/** Local knowledge has no dispatch dependency and is available only under a verified helper identity. */
export function cueKnowledge() {
  if (!VERIFIED_AUTH) throw Object.assign(new Error('Cue scope is not verified'), { status: 503 });
  accountToken();
  if (knowledge) return knowledge;
  // A broken install (better-sqlite3 did not build) is not a damaged record: say so, before any file is written,
  // so the page points to the install rather than to Try Again.
  try { new Database(':memory:').close(); }
  catch (e: any) { throw Object.assign(new Error(`Cue's database module did not install: ${String(e?.message ?? e).split('\n')[0]}`), { status: 503, code: 'CUE_NOT_INSTALLED' }); }
  const ownerId = accountUserId();
  loadChecks(ownerId);
  knowledge = new CueService(new CueStore(PATHS.state, { ownerId, kind: 'personal', helperId: coordinatorIdentity(PATHS.state), base: BASE }), {
    check: () => { accountToken(); if (accountUserId() !== ownerId) throw Object.assign(new Error('Cue scope changed'), { status: 403 }); },
    source: async (source, fresh) => {
      if (source.dialog && !source.message) {
        const socket = existingThreadSocket(source.thread);
        if (fresh && (!socket?.resumed || !ownerDialog(ownerId, socket.log, source.dialog))) return;
        return cueDialogSource(socket, source, fresh);
      }
      // Every Cue read checks every saved source: a source never checked waits for Amp; a checked one (in this run or,
      // through the saved checks, an earlier one) answers from its last good check, re-checked behind the read once it is a minute old. A failed re-check (Amp
      // sometimes rejects bursts of page reads) keeps the last good one, so one bad call cannot fail the whole page
      // (O 2026-12-08: 16 of 20 reads failed with "request rejected"). Only Amp's answer that the message is gone or refused counts.
      const key = `${source.thread}/${source.message}`, known = sourceCache.get(key);
      const check = async () => {
        try {
          const message = await sourceMessage(source.thread, source.message);
          const body = message ? JSON.stringify(message.content) : undefined;
          if (body === undefined) sourceCache.delete(key); else sourceCache.set(key, { hash: cueSourceHash(body), at: Date.now() });
          saveChecks(ownerId);
          return body;
        } catch (e: any) {
          if (e.status === 404) { sourceCache.delete(key); saveChecks(ownerId); return undefined; }
          throw e;
        }
      };
      // A fresh read skips the cache and its last-good fallback (a failed read refuses the send), but shares a check up
      // to 15 seconds old (sourceMessage).
      if (!fresh && known) {
        if (Date.now() - known.at >= SOURCE_FRESH_MS && !rechecking.has(key)) {
          rechecking.add(key);
          // A gone source drops out (check returns undefined); a refused re-check keeps the last good check, saved or not,
          // and is tried again a minute later. Dropping it sent the next read to check in line, and Amp's refusal then
          // failed the whole page (O 2026-12-08: "getThreadMessagesPage: 200 request rejected" on Home).
          recheckQueue = recheckQueue.then(check).catch(e => console.error(`cue: source re-check refused: ${e.status ?? ''}`)).finally(() => rechecking.delete(key));
        }
        return { hash: known.hash };
      }
      return check();
    },
    visit: async thread => !excludedDiscussion(thread) && Boolean(await puckConversation(thread, ownerId)),
    resolved: endDiscussion,
  });
  onAccountAuthStop(() => knowledge?.close());
  process.once('exit', () => knowledge?.close());
  return knowledge;
}

/**
 * Direction to work threads (live sending approved 2026-12-08). On unless CUE_SENDING=0. Each leg is an
 * operation in its own journal under the helper's state; it goes only to a work conversation the account owns
 * (never Puck, a Space or an archived one), as a user message with the journal's message ID, and counts as received
 * only once that message is in the work's history. The words go as written; no model plans them.
 */
let directions: CueDirections | undefined;
let sending: CoordinatorOperations | null | undefined;
let transport: ReturnType<typeof cueTransport> | undefined;
// This binds a Cue delivery, never an outside author's words. The scoped
// journal owns the random ID and the immutable decision leg owns the text.
function knownDirection(thread: string, row: any): DirectionEvidence {
  const id = row?.protocolMessageID ?? row?.messageId;
  if (row?.role !== 'user' || !/^M-[A-Za-z0-9]{22}$/.test(id)) return;
  const op = cueSending()?.claimedDirection(thread, id);
  if (!op) return;
  const words = cueKnowledge().directionText(op.id, thread);
  if (!words || !cueMessageMatch(row, accountUserId(), id, words)) return 'conflict';
  return op.state === 'received' ? 'received' : 'claimed';
}
const delivery = () => transport ??= cueTransport(accountUserId(), knownDirection);
export function cueDirections() {
  return directions ??= new CueDirections(cueKnowledge(), { operations: cueSending,
    changed: () => cueEvents.emit('change'),
    ready: delivery().ready,
    open: async (id, fresh) => {
      const owner = accountUserId();
      if (fresh) return Boolean(await privateWorker(id, owner));
      return (await workThread(id, owner))?.archived === false;
    } });
}
/**
 * A work conversation the account owns, archived or not; never Puck or a Space. Like source checks, one lookup serves
 * for 15 seconds: discovery checks every journal row, and the checks just before and after a leg's claim then make no
 * new Amp call, so a failing call cannot strike between the claim and the send (where it would leave the leg
 * unconfirmed with nothing sent).
 */
type Work = { agentMode: string; archived: boolean };
const works = new Map<string, { at: number; found: Promise<Work | null> }>();
/** The last lookup that found the work, kept past 15 s: sending takes the agent mode from it instead of a new call. */
const knownWork = new Map<string, Work>();
function workThread(id: string, ownerId: string) {
  const key = `${ownerId}/${id}`, hit = works.get(key);
  if (hit && Date.now() - hit.at < RECHECK_MS) return hit.found;
  const found = amp.threads({ limit: 1, threadIDs: [id], includeArchived: true }).then(({ threads }) => {
    const t = threads.find(t => t.id === id);
    const work = t && t.creatorUserID === ownerId && t.agentMode && !['puck', 'project-puck'].includes(t.agentMode) ? { agentMode: t.agentMode as string, archived: Boolean(t.archived) } : null;
    if (work) knownWork.set(key, work); else knownWork.delete(key);
    return work;
  });
  works.set(key, { at: Date.now(), found });
  found.catch(() => works.delete(key));
  return found;
}
let worker: CueWorker | undefined;
export function cueWorker() {
  const ops = cueSending();
  if (!ops || !worker) throw Object.assign(new Error('Worker delivery is unavailable.'), { status: 503 });
  return worker;
}
function cueSending() {
  if (sending !== undefined) return sending;
  if ((process.env.CUE_SENDING ?? process.env.CUE_CUE_SENDING) === '0') return sending = null;
  const ownerId = accountUserId();
  const check = () => { accountToken(); if (accountUserId() !== ownerId) throw Object.assign(new Error('Cue scope changed'), { status: 403 }); };
  let journal: CoordinatorJournal;
  try { journal = new CoordinatorJournal(path.join(PATHS.state, 'cue-directions'), { ownerId, kind: 'personal', helperId: coordinatorIdentity(PATHS.state), base: BASE }); }
  catch { throw Object.assign(new Error('Delivery records are unavailable; sending is blocked. Your draft is kept.'), { status: 409 }); }
  sending = new CoordinatorOperations(journal, {
    check,
    // Archived work stays a known recipient: discovery re-checks every journal entry, and earlier legs to work archived
    // since must not block all sending (O 2026-12-08, after archiving the test threads). New legs to it are refused.
    recipient: async id => Boolean(await workThread(id, ownerId)),
    source: async source => Boolean(await sourceMessage(source.thread, source.message)),
  }, {
    create: async () => { throw new Error('Directions never create conversations'); },
    opening: async (id, text) => (await verifiedOpening(ownerId, id, text, 'receipt')).message,
    // No new lookup here: the recipient was authorized just before the claim, and any failure from now on leaves the
    // leg unconfirmed. The agent mode is the one that lookup found.
    send: async (id, messageId, text) => {
      const t = knownWork.get(`${ownerId}/${id}`);
      if (!t) throw Object.assign(new Error('This work is unavailable'), { status: 404 });
      await threadSocket(id).call(s => {
        check();
        delivery().checkAppend(s, messageId);
        return s.sendBlocks([{ type: 'text', text }], s.mode() ?? t.agentMode, { messageId });
      });
    },
    receipt: delivery().receipt,
    absence: delivery().absence,
  }, { profile: 'cue-direction' });
  worker = new CueWorker(ownerId, journal, sending, delivery(), check, () => cueEvents.emit('change'),
    async () => !(await cueKnowledge().read()).record.directions.length, thread => cueKnowledge().hasPendingAsk(thread));
  const stop = watchMovement(journal, () => cueEvents.emit('change'));
  const close = () => { stop(); sending?.close(); };
  onAccountAuthStop(close);
  process.once('exit', close);
  return sending;
}

/** One-shot Puck readings of finished work without Amp's waiting flag, each archived once it answers (server/puck-ask.ts). */
const askPuck = puckAsker({
  start: async title => {
    const thread = await startReading();
    await amp.update(thread, { title }).catch(() => {});
    return thread;
  },
  last: async (thread, submitted, prompt) => puckReply([...(await history(thread)).values()], submitted, accountUserId(), prompt),
  send: async (thread, prompt) => {
    const submitted = messageId();
    await threadSocket(thread).call(s => s.sendBlocks([{ type: 'text', text: prompt }], 'puck', { messageId: submitted }));
    return submitted;
  },
  archive: finishReading,
});
const stateFile = (ownerId: string, name: string) => path.join(PATHS.state, `cue-producer-${ownerId}-${name}.json`);
function loadState(ownerId: string, name: string) { try { return JSON.parse(fs.readFileSync(stateFile(ownerId, name), 'utf8')); } catch { return null; } }
function saveState(ownerId: string, name: string, v: unknown) {
  fs.mkdirSync(PATHS.state, { recursive: true, mode: 0o700 });
  const file = stateFile(ownerId, name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

const jobs = modelJobs({
  selected: job => agentSettings().models.find(m => m.role === job)?.selected ?? null,
  direct: job => directProvider()?.job(job),
  reading: (_, prompt) => askPuck(CUE_BACKGROUND, prompt),
});
const pins = new Set<string>();
export const cueEvents = new EventEmitter();
export const cueUrgency = new CueUrgency(() => observeUrgency(false));
const inactive = async () => new Set((await cueSending()?.discover())?.operations.filter(o => o.state === 'cancelled' || o.notSent).map(o => o.id));
const historyGaps = new Set<string>();
let statusOK: boolean | undefined, writerOK = true, checkedAt = 0;
export async function cueDeck() {
  const read = await cueKnowledge().read();
  const cancelled = read.record.directions.length ? await inactive() : undefined;
  const watch = loadState(accountUserId(), 'watch');
  const check = statusOK === undefined ? undefined : { at: checkedAt, ok: statusOK && writerOK && !watch?.failures, waiting: !!watch?.pending?.length };
  const cleanup = discussionStatus();
  const modelNotice = jobs.notice() ?? (watch?.failures || watch?.heard?.failed
    ? 'Some readings are unavailable. Cue will check again.' : null);
  const interactive = interactiveJobs();
  // Keep the live question separate from the clipped summary. A matching title
  // alone cannot select a dialog, even within a single thread.
  const dialogs = read.record.asks.flatMap(ask => {
    if (ask.pending || ask.state === 'resolved') return [];
    const sources = ask.sources.filter(s => s.dialog);
    if (sources.length !== 1) return [];
    const source = sources[0], socket = existingThreadSocket(source.thread);
    if (!socket?.resumed || socket.threadId !== source.thread || !ownerDialog(accountUserId(), socket.log, source.dialog!)) return [];
    const request = cueDialogs(socket).pending.get(source.dialog!);
    if (!request || cueSourceHash(JSON.stringify(request.content)) !== source.hash) return [];
    return [{ ask: ask.id, requestId: source.dialog!, revision: JSON.stringify(request.content.slice(1, 3)),
      question: request.question, detail: request.detail, spokenDetail: request.spokenDetail, hash: source.hash }];
  });
  return { ...ranked(read, pins, Date.now(), cancelled), dialogs, historyGaps: historyGaps.size, check, cleanup, modelNotice, directAgent: directAgentAvailable(),
    assistance: { evidence: interactive.available('evidence', 'owner'), priority: interactive.available('priority', 'owner') } };
}
export function cueFirstLook() { return !loadState(accountUserId(), 'watch'); }
async function phase(statusOnly: boolean, now = false): Promise<CueCaughtUp> {
  const service = cueKnowledge();
  const ownerId = accountUserId();
  let listed: ReturnType<typeof sidebar> | undefined;
  const items = () => (listed ??= sidebar().then(list => {
    // Navigation can show partial work, but dropping an unverified queued reading loses it permanently.
    if (!list.relationshipsComplete) throw Object.assign(new Error('Cue could not check Space membership.'), { status: 503 });
    return list;
  }));
  // Share the strict history with the following evidence write, never take
  // authorization from the display cache or a previous discovery phase.
  let current: { thread: string; messages: Promise<any[]> } | undefined;
  const turns = (thread: string) => {
    if (current?.thread !== thread) {
      const messages = history(thread).then(rows => [...rows.values()]);
      current = { thread, messages: cacheHistory(thread, messages).messages };
    }
    return current.messages;
  };
  return cueCatchUp(service, {
    statusOnly,
    inactive,
    personal: async (source, latest) => {
      if (source.dialog) {
        const socket = existingThreadSocket(source.thread);
        return !!socket?.resumed && socket.threadId === source.thread && ownerDialog(ownerId, socket.log, source.dialog);
      }
      if (!statusOnly) {
        const item = (await items()).work.find(w => w.id === source.thread);
        if (item) {
          if (!item.standalone || item.ownerId !== ownerId || (latest && item.finished && item.finished !== source.message)) return false;
        } else if (latest || !await outsideSidebar(ownerId, source.thread)) return false;
      }
      const messages = await turns(source.thread);
      const m = messages.find(m => (m.protocolMessageID ?? m.messageId) === source.message);
      if (!Array.isArray(m?.content) || cueSourceHash(JSON.stringify(m.content)) !== source.hash) return false;
      const delivery = (row: any) => knownDirection(source.thread, row);
      if (ownerPrompted(ownerId, messages, source.message, !!source.stop, latest, delivery)) return true;
      if (!statusOnly || !latest || source.stop) return false;
      const item = (await items()).work.find(w => w.id === source.thread);
      if (!item?.standalone || !item.privateVisibility || !item.asking || !item.answeredAt || item.finished !== source.message) return false;
      // A current private wait can be shown locally without assigning authorship.
      return ownerPrompted(ownerId, messages, source.message, false, true, delivery, Date.parse(item.answeredAt)) ? 'flag' : false;
    },
    dialogs: async () => discoverDialogs((await items()).work, ownerId, existingThreadSocket,
      id => threadSocket(id).call(async () => {})),
    look: async threads => {
      const { work } = await items();
      const { threads: found } = await amp.threads({ limit: threads.length, threadIDs: threads, includeArchived: true });
      return new Map(threads.map(id => {
        const t = found.find(t => t.id === id), w = work.find(w => w.id === id);
        // A thread missing from one reply is unknown, not gone: deleted work already reads as unavailable.
        const gone = Boolean(t && (t.archived || t.creatorUserID !== ownerId));
        const closedDialogs = t?.creatorUserID === ownerId ? cueDialogs(existingThreadSocket(id)).closedDialogs : [];
        return [id, { gone, closedDialogs, answeredAt: w?.answeredAt ?? null, latest: w?.finished && w.finishedAt ? { message: w.finished, at: w.finishedAt } : null }];
      }));
    },
    inFlight: async () => new Set((await cueSending()?.discover())?.operations.filter(o => ['reserved', 'dispatching', 'unconfirmed'].includes(o.state)).map(o => o.id)),
    work: async () => {
      const { work } = await items();
      pins.clear();
      for (const w of work) if (w.pinned) pins.add(w.id);
      // A finished turn: idle, with the ID of the turn Amp last saw finish; the update time only when that is unknown.
      // An agent that stopped with an error needs the person (decided 2026-12-08): a flagged ask, no reading. Each stop
      // is its own signal, so the same error does not ask twice and a later stop asks again.
      // A stop older than the first look's window is left alone, so old stops don't all arrive at once.
      const since = Date.now() - CUE_FIRST_DAYS * 86_400_000;
      return work.filter(w => w.standalone && w.ownerId === ownerId &&
        (w.state === 'idle' || w.state === null || (w.state === 'error' && Date.parse(w.finishedAt ?? w.updatedAt) >= since)))
        .map(w => {
          const stopped = w.state === 'error';
          return { thread: w.id, title: w.title, project: w.projectName ? { id: w.projectId, name: w.projectName } : null,
            signal: stopped ? `error:${w.finishedAt ?? w.updatedAt}` : w.finished ?? w.updatedAt, updatedAt: w.updatedAt,
            asking: stopped ? (w.status?.trim() ? `Its last status before it stopped: ${w.status.trim()}` : 'Amp shows the error in the work.') : w.asking ?? null, answeredAt: w.answeredAt ?? null, finishedAt: w.finishedAt ?? null, ...(stopped ? { stopped } : {}) };
        });
    },
    // The person's own words in every thread they wrote in since then, archived too: Amp's thread list leaves out Puck
    // chats, where answers are often given (O 2026-12-09), so they come from Puck search. Cue's readings are left out.
    said: async since => {
      const delivery = cueSending();
      if (!delivery) return [];
      const [{ threads }, pucks] = await Promise.all([amp.threads({ limit: 100, includeArchived: true }),
        cli(['threads', 'search', 'puck:true', '--json', '--limit', '100']).then(o => JSON.parse(o) as { id: string; title: string; updatedAt: string }[])]);
      const found = new Map<string, { title: string; activity: number }>();
      for (const t of threads) if (t.creatorUserID === ownerId && t.userLastInteractedAt > since) found.set(t.id, { title: t.title || 'Untitled', activity: t.userLastInteractedAt });
      for (const t of pucks) if (Date.parse(t.updatedAt) > since) found.set(t.id, { title: t.title || 'Puck', activity: Date.parse(t.updatedAt) });
      for (const id of found.keys()) if (excludedDiscussion(id)) found.delete(id);
      const newest = [...found].sort((a, b) => b[1].activity - a[1].activity);
      const out: (CueSaid & { first: boolean; previous?: string })[] = [];
      for (let i = 0; i < newest.length; i += 6) {
        const part = newest.slice(i, i + 6);
        (await Promise.all(part.map(([id, t]) => ownWords(id, ownerId, since, t.activity)))).forEach((ws, k) => out.push(...ws.map(w => ({ thread: part[k][0], title: part[k][1].title, ...w }))));
      }
      return delivery.outsideAnswers(out).map(({ thread, title, message, at, text }) =>
        ({ thread, title, message, at, text: text.trim() }));
    },
    report: async (thread, stopped) => {
      const reply = cueReply(await turns(thread), stopped);
      // The sidebar and history can arrive on opposite sides of a new turn.
      // Leave the signal unread rather than applying its flag to another reply.
      const finished = (await items()).work.find(w => w.id === thread)?.finished;
      if (finished && finished !== reply?.message) return;
      if (reply) await cueDirections().recover(thread).catch(() => console.error('Cue could not check the reply’s delivery record.'));
      return reply;
    },
    followups: async directions => {
      historyGaps.clear();
      return followups(ownerId, directions, (await cueSending()?.discover())?.operations ?? [], (await items()).work,
        id => historyGaps.add(id), thread => cueDirections().recover(thread));
    },
    interpret: async (prompt, job) => {
      const text = await jobs.run(job, prompt);
      if (!text) throw new Error('Cue could not read the work.');
      return text;
    },
    // Only legs the work received; a direction view that fails shows Puck none rather than unsent words.
    delivered: async () => {
      try { return service.receivedLegs(new Map((await cueSending()?.discover())?.operations.filter(o => o.state === 'received').map(o => [o.id, o.recipient]))); }
      catch { return new Set<string>(); }
    },
    state: { read: () => loadState(ownerId, 'watch'), write: v => saveState(ownerId, 'watch', v) },
    ...(now ? { batchMs: 0 } : {}),
  });
}

let checking: Promise<CueCaughtUp> | undefined, writing: Promise<CueCaughtUp> | undefined;
let loop: CueLoop | undefined;
let observed = 0;
async function observeUrgency(status: boolean): Promise<boolean> {
  // Start with completed discovery, never an intermediate writer or an individual window's read.
  if (!status && !observed) return false;
  const turn = ++observed;
  try {
    const deck = await cueDeck();
    if (turn !== observed) return false;
    cueUrgency.observe(deck, loadState(accountUserId(), 'watch')?.pending);
    return true;
  } catch { return false; } // A failed read is not an empty queue or a reason to retry a completed write.
}
async function trackedPhase(status: boolean, now = false) {
  let ok = false;
  try {
    const result = await phase(status, now);
    ok = result.skipped.length === 0;
    await observeUrgency(status);
    return result;
  } finally {
    if (status) statusOK = ok; else writerOK = ok;
    checkedAt = Date.now();
  }
}
const write = (now = false) => writing ??= trackedPhase(false, now).finally(() => { writing = undefined; cueEvents.emit('change'); });
export async function cueCatchUpNow(now = false) {
  const status = await (checking ??= trackedPhase(true).finally(() => { checking = undefined; cueEvents.emit('change'); }));
  if (!now) return status;
  const result = await write(true);
  return { ...result, first: status.first, checked: status.checked, asks: [...status.asks, ...result.asks], skipped: [...status.skipped, ...result.skipped] };
}

export function cueClock() {
  accountToken();
  if (loop) return loop;
  const saved = loadState(accountUserId(), 'interval');
  const interval = [30000, 60000, 300000].includes(saved) ? saved : cueFirstLook() ? 30000 : 60000;
  loop = new CueLoop(interval, async () => {
    await cueCatchUpNow();
    await cueDirections().resume();
  });
  let recovering = false;
  const recovery = setInterval(async () => {
    if (recovering) return;
    recovering = true;
    try { await cueDirections().recover(); }
    catch { console.error('Cue could not check delivery.'); }
    finally { recovering = false; }
  }, 1000).unref();
  // The producer persists the batch deadline and backoff independently of status checks.
  let lastAttempt = 0;
  const writer = setInterval(() => {
    const watch = loadState(accountUserId(), 'watch');
    if (!watch || writing) return;
    const now = Date.now();
    const due = Math.max((watch.pendingAt ?? 0) + 30000, (watch.lastReadAt ?? 0) + 120000 * 2 ** Math.min(watch.failures, 4));
    const answerDue = Math.max(lastAttempt + 120000, (watch.heard?.at ?? 0) + 120000 * 2 ** Math.min(watch.heard?.failed ?? 0, 4));
    if (watch.pending?.length ? now >= due : now >= answerDue && !checking) {
      lastAttempt = now;
      void write().catch(() => console.error('Cue could not read finished work.'));
    }
  }, 5000).unref();
  onAccountAuthStop(() => { loop?.stop(); clearInterval(writer); clearInterval(recovery); });
  return loop;
}

export function cueInterval(ms: number, migrate: boolean) {
  const clock = cueClock();
  const owner = accountUserId();
  if (!migrate || loadState(owner, 'interval') === null) {
    if (ms !== null) clock.setInterval(ms);
    saveState(owner, 'interval', clock.interval);
  }
  return { interval: clock.interval };
}

/** Opt-in local reservations only. No caller exposes dispatch until the remaining acceptance gates close. */
export function coordinatorOperations() {
  if (!VERIFIED_AUTH) throw Object.assign(new Error('Coordinator scope is not verified'), {status:503});
  accountToken();
  if (process.env.CUE_COORDINATOR_OPERATIONS !== '1') throw Object.assign(new Error('Coordinator operation recovery is not enabled'), {status:501});
  if (root) return root;
  const ownerId = accountUserId();
  let journal: CoordinatorJournal;
  try { journal = new CoordinatorJournal(PATHS.state, {ownerId, kind:'personal', helperId:coordinatorIdentity(PATHS.state), base:BASE}); }
  catch { throw Object.assign(new Error('Coordinator recovery storage is unavailable; sending is blocked'), {status:409}); }
  const check = () => { accountToken(); if (accountUserId() !== ownerId) throw Object.assign(new Error('Coordinator scope changed'), {status:403}); };
  const recipient = async (id: string) => !excludedDiscussion(id) && Boolean(await puckConversation(id, ownerId));
  root = new CoordinatorOperations(journal, {
    check, recipient,
    source: async source => Boolean(await findHistoryMessage(source.thread, source.message)),
  }, {
    create: () => startPuck(),
    send: (id, messageId, text) => threadSocket(id).call(socket => socket.sendBlocks([{type:'text', text}], 'puck', {messageId})).then(() => {}),
    receipt: async (id, messageId) => (await findHistoryMessage(id, messageId))?.role === 'user',
  });
  onAccountAuthStop(() => root?.close());
  process.once('exit', () => root?.close());
  return root;
}
