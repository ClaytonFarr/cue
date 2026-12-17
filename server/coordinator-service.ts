import { CoordinatorJournal } from './coordinator-journal.ts';
import { CoordinatorOperations } from './coordinator-operations.ts';
import { coordinatorIdentity } from './coordinator-identity.ts';
import { VERIFIED_AUTH, accountToken, accountUserId, onAccountAuthStop } from './account-auth.ts';
import { BASE, PATHS } from './config.ts';
import fs from 'node:fs';
import path from 'node:path';
import { checkDialog, CUE_BACKGROUND, dialogState, pendingDialog, puckConversation, sidebar } from './sidebar.ts';
import { allMessages, findHistoryMessage, lastReply, ownWords } from './amp/history.ts';
import { amp as cli, threadCommands as threads } from './amp/cli.ts';
import { amp } from './amp/internal.ts';
import { messageId } from './amp/threadSocket.ts';
import { cueCatchUp, CUE_FIRST_DAYS, type CueCaughtUp, type CueSaid } from './cue-producer.ts';
import { CueClock } from './cue-clock.ts';
import { events } from './deploy.ts';
import { startPuck } from './amp/internal.ts';
import { threadSocket } from './amp/threadSocket.ts';
import Database from 'better-sqlite3';
import { CueStore, cueSourceHash } from './cue-store.ts';
import { blockHashes, CueService } from './cue-service.ts';
import { CueDirections } from './cue-direction.ts';
import { puckAsker } from './puck-ask.ts';
import { trial, readOnly } from './trial.ts';
import { routeMessage } from './cue-route.ts';
import { routingAgent } from './model-setup.ts';
import { askDiscussion } from './ask-discussion.ts';

let root: CoordinatorOperations | undefined;
let knowledge: CueService | undefined;

/** The last good check of each source: the hash of its exact text and when. Never the text itself. */
const sourceCache = new Map<string, { hash: string; at: number; blocks?: string[] }>();
/**
 * One read of a thread's history serves every source in it, and every step of a send, for 15 seconds: the evidence
 * check, then each operation's source check on discover, dispatch and attempt. Amp limits full reads of one thread (O
 * 2026-12-08, the first live send: "Too many full reads of this thread. Try again in a minute." after about six reads
 * of one source thread), and several asks often come from one thread. Receipts, which look for a message just sent,
 * never use it.
 */
const reads = new Map<string, { at: number; messages: Promise<any[]> }>();
const RECHECK_MS = 15_000;
function sourceHistory(thread: string, fresh = false) {
  const hit = reads.get(thread);
  if (!fresh && hit && Date.now() - hit.at < RECHECK_MS) return hit.messages;
  const mine = { at: Date.now(), messages: allMessages(thread) };
  reads.set(thread, mine);
  const drop = () => { if (reads.get(thread) === mine) reads.delete(thread); };
  mine.messages.then(() => setTimeout(drop, RECHECK_MS).unref?.(), drop);
  return mine.messages;
}
async function sourceMessage(thread: string, message: string) {
  const find = (ms: any[]) => ms.find(m => (m.role === 'user' || m.role === 'assistant') && (m.protocolMessageID ?? m.messageId) === message);
  const hit = reads.get(thread);
  const found = find(await sourceHistory(thread));
  // A cached read may predate this message or its completion.
  if (hit && hit === reads.get(thread) && (!found || (found.role === 'assistant' && found.state?.type !== 'complete'))) return find(await sourceHistory(thread, true));
  return found;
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
      if (typeof v?.hash === 'string' && Number.isFinite(v.at) && Date.now() - v.at < 30 * 86_400_000) sourceCache.set(key, { hash: v.hash, blocks: Array.isArray(v.blocks) ? v.blocks : undefined, at: Math.min(v.at, Date.now() - SOURCE_FRESH_MS) });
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
      // Every Cue read checks every saved source: a source never checked waits for Amp; a checked one (in this run or,
      // through the saved checks, an earlier one) answers from its last good check, re-checked behind the read once it is a minute old. A failed re-check (Amp
      // sometimes rejects bursts of page reads) keeps the last good one, so one bad call cannot fail the whole page
      // (O 2026-12-08: 16 of 20 reads failed with "request rejected"). Only Amp's answer that the message is gone or refused counts.
      const key = `${source.thread}/${source.message}`, known = sourceCache.get(key);
      const check = async () => {
        try {
          const message = await sourceMessage(source.thread, source.message);
          const body = message ? JSON.stringify(message.content) : undefined;
          if (body === undefined) sourceCache.delete(key); else sourceCache.set(key, { hash: cueSourceHash(body), blocks: blockHashes(message.content), at: Date.now() });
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
        return known;
      }
      return check();
    },
    visit: async thread => Boolean(await puckConversation(thread, ownerId)),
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
async function dialogBlocked(id: string) {
  const blocked = await checkDialog(id) !== undefined;
  if (blocked) {
    throw Object.assign(Error('Check for a dialog before answering. Open in Amp. Your draft is kept.'), { status: 409, code: 'CHECK_DIALOG' });
  }
  return blocked;
}

async function currentReply(thread: string, hash: string) {
  // Use the cached length only as an index. A new prompt or a truncated history must fail this fresh read.
  const count = (await sourceHistory(thread)).length;
  if (!count) return null;
  const tail = await amp.messagesPage(thread, count - 1, 2);
  if (tail.messages.length !== 1 || tail.nextMessageIndex !== null) return null;
  const last = tail.messages[0];
  if (last?.role !== 'assistant' || last.state?.type !== 'complete' || last.state.stopReason !== 'end_turn'
    || cueSourceHash(JSON.stringify(last.content)) !== hash) return null;
  return last;
}

export function cueDirections() {
  return directions ??= new CueDirections(cueKnowledge(), { operations: cueSending,
    current: async source => {
      const last = await currentReply(source.thread, source.hash);
      return (last?.protocolMessageID ?? last?.messageId) === source.message;
    },
    history: async id => (await workThread(id, accountUserId())) ? sourceHistory(id) : [],
    open: async (id, fresh) => {
      if ((await workThread(id, accountUserId(), fresh))?.archived !== false) return false;
      if (fresh) await dialogBlocked(id);
      return true;
    } });
}
/**
 * A work conversation the account owns, archived or not; never Puck or a Space. Like source checks, one lookup serves
 * for 15 seconds: discovery checks every journal row, and the checks just before and after a leg's claim then make no
 * new Amp call, so a failing call cannot strike between the claim and the send (where it would leave the leg
 * unconfirmed with nothing sent).
 */
type Work = { agentMode: string; archived: boolean; title?: string };
const works = new Map<string, { at: number; found: Promise<Work | null> }>();
/** The last lookup that found the work, kept past 15 s: sending takes the agent mode from it instead of a new call. */
const knownWork = new Map<string, Work>();
function workThread(id: string, ownerId: string, fresh = false) {
  const key = `${ownerId}/${id}`, hit = works.get(key);
  if (!fresh && hit && Date.now() - hit.at < RECHECK_MS) return hit.found;
  const found = amp.threads({ limit: 1, threadIDs: [id], includeArchived: true }).then(({ threads }) => {
    const t = threads.find(t => t.id === id);
    const work = t && t.creatorUserID === ownerId && t.agentMode && !['puck', 'project-puck'].includes(t.agentMode) ? { agentMode: t.agentMode as string, archived: Boolean(t.archived), title: t.title || undefined } : null;
    if (work) knownWork.set(key, work); else knownWork.delete(key);
    return work;
  });
  works.set(key, { at: Date.now(), found });
  found.catch(() => works.delete(key));
  return found;
}
function cueSending() {
  if (sending !== undefined) return sending;
  if (readOnly || (process.env.CUE_SENDING ?? process.env.CUE_CUE_SENDING) === '0') return sending = null;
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
    // No new lookup here: the recipient was authorized just before the claim, and any failure from now on leaves the
    // leg unconfirmed. The agent mode is the one that lookup found.
    send: async (id, messageId, text) => {
      const t = knownWork.get(`${ownerId}/${id}`);
      if (!t) throw Object.assign(new Error('This work is unavailable'), { status: 404 });
      await threadSocket(id).call(async s => {
        const log = s.log;
        if (await dialogState(s) !== undefined || log !== s.log || pendingDialog(log) !== false) throw Error('Dialog status changed before dispatch');
        return s.sendBlocks([{ type: 'text', text }], s.mode() ?? t.agentMode, { messageId });
      });
    },
    // Amp may not list a message the moment it is accepted (O 2026-12-08: both legs of the first live send read as
    // missing right after sending, then present). Two looks, not more: each is a full read of the work, which Amp limits.
    receipt: async (id, messageId) => {
      for (const wait of [5000, 15000]) {
        await new Promise(res => setTimeout(res, wait));
        try { if ((await findHistoryMessage(id, messageId))?.role === 'user') return true; } catch {}
      }
      return false;
    },
    // Not sent only on proof: the queue on a resumed socket (its snapshot may follow the resume reply by a moment; no
    // snapshot refuses), then every history page; any failed read throws. Any match in the history counts as present.
    absence: async (id, messageId) => {
      const queue = await threadSocket(id).call(async s => {
        for (let i = 0; i < 10 && s.queueState(messageId) === null; i++) await new Promise(r => setTimeout(r, 300));
        return s.queueState(messageId);
      });
      if (queue === null) throw Object.assign(new Error('Cue could not read that work’s queue; nothing was changed'), { status: 503 });
      if (queue !== 'none') return 'queued';
      return (await findHistoryMessage(id, messageId)) ? 'present' : 'absent';
    },
  }, { profile: 'cue-direction' });
  onAccountAuthStop(() => sending?.close());
  process.once('exit', () => sending?.close());
  return sending;
}

/** One-shot Puck readings of finished work without Amp's waiting flag, each archived once it answers (server/puck-ask.ts). */
const askPuck = puckAsker({
  start: async title => { const thread = await startPuck(); await amp.update(thread, { title }).catch(() => {}); return thread; },
  last: async thread => {
    const messages = await allMessages(thread);
    if (messages.some(m => m.content?.some((b: any) => b.type === 'tool_use' || b.type === 'tool_result'))
      || messages.filter(m => m.role === 'user').length > 1) throw Error('Unexpected activity in a background reading.');
    const last = messages.at(-1);
    if (last?.role !== 'assistant' || last.state?.type !== 'complete' || last.state.stopReason !== 'end_turn') return;
    return { message: last.protocolMessageID ?? last.messageId,
      text: last.content.filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text).join('\n') };
  },
  send: (thread, prompt, signal) => threadSocket(thread).call(s => {
    signal?.throwIfAborted();
    return s.sendBlocks([{ type: 'text', text: prompt }], 'puck', { messageId: messageId() });
  }).then(() => {}),
  archive: thread => threads.archive(thread),
  unarchived: { read: () => { try { const v = JSON.parse(fs.readFileSync(readingsFile(), 'utf8')); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } },
    write: ids => { fs.mkdirSync(PATHS.state, { recursive: true, mode: 0o700 }); fs.writeFileSync(readingsFile(), JSON.stringify(ids), { mode: 0o600 }); } },
});
export async function cueRoute(input: unknown, signal: AbortSignal) {
  if (!cueSending()) throw Object.assign(Error('Sending is disabled.'), { status: 501 });
  if (!input || typeof input !== 'object' || !('ask' in input) || typeof input.ask !== 'string') throw Object.assign(Error('Invalid submission.'), { status: 409 });
  const session = await askDiscussion(input.ask, signal);
  const agent = routingAgent(prompt => askPuck(CUE_BACKGROUND, prompt, session.signal), session.signal);
  return routeMessage(input, {
    owner: accountUserId, knowledge: cueKnowledge(),
    work: async (thread, hash) => {
      const owner = accountUserId();
      const work = await workThread(thread, owner, true);
      if (!work || work.archived) return null;
      const last = await currentReply(thread, hash);
      if (!last) return null;
      const workerText = last.content.filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text).join('\n');
      return { owner, thread, title: work.title, open: true, blocked: await dialogBlocked(thread), workerText, latest: last.protocolMessageID ?? last.messageId };
    },
  }, cueDirections(), { ...agent, ...session });
}

/** Background readings not yet archived (server/puck-ask.ts), per owner. */
const readingsFile = () => path.join(PATHS.state, `cue-producer-${accountUserId()}-readings.json`);
const stateFile = (ownerId: string, name: string) => path.join(PATHS.state, `cue-producer-${ownerId}-${name}.json`);
function loadState(ownerId: string, name: string) { try { return JSON.parse(fs.readFileSync(stateFile(ownerId, name), 'utf8')); } catch { return null; } }
function saveState(ownerId: string, name: string, v: unknown) { fs.mkdirSync(PATHS.state, { recursive: true, mode: 0o700 }); fs.writeFileSync(stateFile(ownerId, name), JSON.stringify(v), { mode: 0o600 }); }

/** The verified helper owns the clock. Pages observe progress and can still request Try Now. */
export const cueClock = new CueClock(() => {
  void Promise.resolve().then(() => cueDirections().check()).catch(e => console.error('cue delivery check:', e.status));
  void Promise.resolve().then(() => cueCatchUpNow()).catch(() => {});
});
let lastCheck: { ok: boolean; at: number; waiting?: boolean } | null = null;
export const cueProgress = () => ({ first: cueFirstLook(), running: Boolean(catching), sync: lastCheck });
let catching: Promise<CueCaughtUp> | null = null;
/** A failure saved by an earlier run says nothing about this one: the first check after a start reads again at once. */
let retestedSaved = false;
/** A new account starts at onboarding. An existing profile keeps its watch and pending decisions. */
export function cueFirstLook() { return !loadState(accountUserId(), 'watch'); }
/** now: the person pressed Try Now, so a reading is due even inside the longer gap that follows a failed one. */
export function cueCatchUpNow(now = false): Promise<CueCaughtUp> {
  const service = cueKnowledge();
  const ownerId = accountUserId();
  // One sidebar read serves both the settle check and the work list.
  // Try Now while another catch-up runs: that one may wait out the gap, so read again once it ends.
  if (now && catching) return catching.catch(() => {}).then(() => cueCatchUpNow(true));
  const backoff = loadState(ownerId, 'throttle');
  if (!catching && backoff?.until > Date.now()) {
    lastCheck = { ok: false, at: Date.now() };
    return Promise.reject(Object.assign(Error('Amp limited history reads. Cue will retry automatically.'), { status: 429 }));
  }
  // A retest that failed before it reached a reading (such as a sidebar error while the helper starts) stays due.
  const before = loadState(ownerId, 'watch');
  let startedAt = loadState(ownerId, 'started-at');
  if (!before && startedAt === null) {
    startedAt = Date.now();
    saveState(ownerId, 'started-at', startedAt);
  }
  const retest = !catching && !retestedSaved && (before?.failures ?? 0) > 0;
  if (!catching) retestedSaved = true;
  let listed: ReturnType<typeof sidebar> | undefined;
  // The receipt and in-flight checks must see the same delivery snapshot.
  let delivery: ReturnType<CoordinatorOperations['discover']> | undefined;
  const discover = () => (delivery ??= cueSending()?.discover());
  const list = async (open?: string[]) => {
    if (!trial && !open?.length) return sidebar();
    const receipts = new Map<string, string>();
    try {
      for (const op of (await discover())?.operations ?? []) {
        if (op.state === 'received' && op.recipient) receipts.set(op.messageId, op.recipient);
      }
    } catch { /* Without receipts Cue can still notice asks, but cannot infer an author. */ }
    return sidebar(receipts, new Set(open));
  };
  const items = (open?: string[]) => (listed ??= list(open));
  if (catching) return catching;
  catching = cueCatchUp(service, {
    startedAt: startedAt ?? undefined,
    flagsOnly: readOnly,
    onFlag: () => events.emit('cue'),
    look: async threads => {
      const { work } = await items(threads);
      const { threads: found } = await amp.threads({ limit: threads.length, threadIDs: threads, includeArchived: true });
      return new Map(threads.map(id => {
        const t = found.find(t => t.id === id), w = work.find(w => w.id === id);
        // A thread missing from one reply is unknown, not gone: deleted work already reads as unavailable.
        const gone = Boolean(t && (t.archived || t.creatorUserID !== ownerId));
        return [id, { gone, answeredAt: w?.answeredAt ?? null, latest: w?.finished && w.finishedAt ? { message: w.finished, at: w.finishedAt } : null }];
      }));
    },
    inFlight: async () => new Set((await discover())?.operations.filter(o => ['reserved', 'dispatching', 'unconfirmed'].includes(o.state)).map(o => o.id)),
    work: async () => {
      const { work } = await items();
      // A finished turn: idle, with the ID of the turn Amp last saw finish; the update time only when that is unknown.
      // An agent that stopped with an error needs the person (decided 2026-12-08): a flagged ask, no reading. Each stop
      // is its own signal, so the same error does not ask twice and a later stop asks again.
      // A stop older than the first look's window is left alone, so old stops don't all arrive at once.
      const since = Date.now() - CUE_FIRST_DAYS * 86_400_000;
      return work.filter(w => w.kind === 'chat' && w.model !== 'puck' && !w.archived && (w.state === 'idle' || w.state === null || (w.state === 'error' && Date.parse(w.finishedAt ?? w.updatedAt) >= since)))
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
      since = Math.max(since, startedAt ?? 0);
      const [{ threads }, pucks] = await Promise.all([amp.threads({ limit: 100, includeArchived: true }),
        cli(['threads', 'search', 'puck:true', '--json', '--limit', '100']).then(o => JSON.parse(o) as { id: string; title: string; updatedAt: string }[])]);
      const found = new Map<string, { title: string; activity: number }>();
      for (const t of threads) if (t.creatorUserID === ownerId && t.title !== CUE_BACKGROUND && t.userLastInteractedAt > since) found.set(t.id, { title: t.title || 'Untitled', activity: t.userLastInteractedAt });
      for (const t of pucks) if (t.title !== CUE_BACKGROUND && Date.parse(t.updatedAt) > since) found.set(t.id, { title: t.title || 'Puck', activity: Date.parse(t.updatedAt) });
      const newest = [...found].sort((a, b) => b[1].activity - a[1].activity);
      const out: CueSaid[] = [];
      for (let i = 0; i < newest.length; i += 6) {
        const part = newest.slice(i, i + 6);
        (await Promise.all(part.map(([id, t]) => ownWords(id, ownerId, since, t.activity)))).forEach((ws, k) => out.push(...ws.map(w => ({ thread: part[k][0], title: part[k][1].title, ...w }))));
      }
      return out;
    },
    report: lastReply,
    interpret: prompt => askPuck(CUE_BACKGROUND, prompt),
    // Only legs the work received; a direction view that fails shows Puck none rather than unsent words.
    delivered: async () => {
      try { return new Set((await cueSending()?.discover())?.operations.filter(o => o.state === 'received').map(o => o.id)); }
      catch { return new Set<string>(); }
    },
    state: { read: () => loadState(ownerId, 'watch'), write: v => saveState(ownerId, 'watch', v) },
    ...(now || retest || backoff ? { gapMs: 0 } : {}),
  }).then(result => {
    if (backoff) {
      fs.rmSync(stateFile(ownerId, 'throttle'), { force: true });
      console.error(`cue catch-up: resumed, checked ${result.checked} threads`);
    }
    lastCheck = { ok: !result.failures, at: Date.now(), waiting: Boolean(result.waiting) };
    return result;
  }).catch(e => {
    if (e.ampCode === 'rate-limit-exceeded') {
      const wait = Math.min(300_000, (backoff?.wait ?? 30_000) * 2);
      saveState(ownerId, 'throttle', { wait, until: Date.now() + wait });
      console.error(`cue catch-up: throttled, waiting at least ${wait / 1000}s`);
    } else if (backoff) fs.rmSync(stateFile(ownerId, 'throttle'), { force: true });
    lastCheck = { ok: false, at: Date.now() };
    console.error(`cue catch-up: ${e.status ?? ''} ${e.message}`); throw e;
  }).finally(() => {
    catching = null;
    events.emit('cue');
    if (retest && loadState(ownerId, 'watch')?.lastReadAt === before?.lastReadAt) retestedSaved = false;
  });
  events.emit('cue');
  return catching;
}

/** Opt-in local reservations only. No caller exposes dispatch until the remaining acceptance gates close. */
export function coordinatorOperations() {
  if (!VERIFIED_AUTH) throw Object.assign(new Error('Coordinator scope is not verified'), {status:503});
  accountToken();
  if (readOnly || process.env.CUE_COORDINATOR_OPERATIONS !== '1') throw Object.assign(new Error('Coordinator operation recovery is not enabled'), {status:501});
  if (root) return root;
  const ownerId = accountUserId();
  let journal: CoordinatorJournal;
  try { journal = new CoordinatorJournal(PATHS.state, {ownerId, kind:'personal', helperId:coordinatorIdentity(PATHS.state), base:BASE}); }
  catch { throw Object.assign(new Error('Coordinator recovery storage is unavailable; sending is blocked'), {status:409}); }
  const check = () => { accountToken(); if (accountUserId() !== ownerId) throw Object.assign(new Error('Coordinator scope changed'), {status:403}); };
  const recipient = async (id: string) => Boolean(await puckConversation(id, ownerId));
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
