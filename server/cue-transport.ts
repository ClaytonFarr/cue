import { amp } from './amp/internal.ts';
import { plainTurn, type DirectionEvidence } from './amp/history.ts';
import { observeThreadEvents, threadSocket, type ThreadEvent, type ThreadSocket } from './amp/threadSocket.ts';
import type { CoordinatorJournal } from './coordinator-journal.ts';
import { cueMessageMatch, type OperationTransport } from './coordinator-operations.ts';
import type { CueAsk } from './cue-store.ts';
import { promptOrigin } from './cue-family.ts';
import { explicitStart, matchesOpening } from './cue-start.ts';
import { cueSourceHash } from './cue-store.ts';

type Checks = Required<Pick<OperationTransport, 'receipt' | 'absence'>> & {
  ready(thread: string, ask: Pick<CueAsk, 'state' | 'pending' | 'sources'>, predecessor: { messageId: string; text: string } | null, operationMessageId: string): Promise<boolean>;
  checkAppend(socket: ThreadSocket, messageId: string): void;
};
const incomplete = () => Object.assign(new Error('Cue could not verify this work. Nothing was sent again.'), { status: 503, code: 'CUE_INCOMPLETE_WORK' });
const idOf = (m: any) => m?.protocolMessageID ?? m?.messageId;
const queueId = (m: any) => (m?.queuedMessage ?? m)?.messageId ?? m?.batchId;
const id = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

function sightings({ method, params: p }: ThreadEvent): unknown[] {
  if (method === 'queued_messages' && Array.isArray(p?.messages)) return p.messages.map(queueId);
  if (method === 'queued_message_added') return [queueId(p?.message)];
  if (method === 'queued_message_dequeued') return [p?.queuedMessageId];
  if (method === 'message_added') return [p?.message?.protocolMessageID, p?.message?.messageId];
  return [];
}

// Idle sockets can disappear before the second absence check. Persist positive
// evidence at arrival, never absence or a receipt from the socket alone.
export function watchMovement(journal: CoordinatorJournal, changed: () => void) {
  return observeThreadEvents((thread, event) => {
    for (const message of new Set(sightings(event))) {
      if (id(message) && journal.observeMovement(thread, message)) changed();
    }
  });
}

// Unlike a display lookup, an absence needs every page through an explicit end,
// with no gaps, unidentified messages, or duplicate protocol identities.
export async function history(thread: string) {
  const messages = new Map<string, any>();
  const rowIds = new Set<number>();
  for (let start = 0; ; ) {
    const page = await amp.messagesPage(thread, start, 500);
    if (!Array.isArray(page?.messages)) throw incomplete();
    for (const m of page.messages) {
      const key = idOf(m);
      if (m?.role === 'info' && key == null) continue; // Compaction summary, not a turn.
      if (!id(key) || !['user', 'assistant', 'info'].includes(m.role) || messages.has(key)) throw incomplete();
      // HTTP can include an integer row key alongside the M- protocol ID.
      // It never substitutes for a protocol ID or reconciles two strings.
      if (m.messageId != null && m.messageId !== key) {
        if (!/^M-[\w-]+$/.test(key) || !Number.isSafeInteger(m.messageId) || rowIds.has(m.messageId)) throw incomplete();
        rowIds.add(m.messageId);
      }
      messages.set(key, m);
    }
    if (page.nextMessageIndex === null) return messages;
    if (!page.messages.length || page.nextMessageIndex !== start + page.messages.length) throw incomplete();
    start = page.nextMessageIndex;
  }
}

// Same wire shapes as ThreadSocket.queueState and ui/lib/thread.svelte.ts.
// A missing snapshot isn't an empty queue or an all-clear for a dialog.
function snapshot(socket: ThreadSocket) {
  const queued = new Set<string>(), moving = new Set<string>(), dialogs = new Set<string>();
  let queueKnown = false, dialogsKnown = false, batch = false, state: unknown;
  let latest: { key: string; content: unknown } | undefined;
  const after: any[] = [];
  const add = (m: any) => {
    const key = queueId(m);
    if (!id(key)) throw incomplete();
    if (queued.has(key)) queueKnown = false; // One removal cannot account for both entries.
    queued.add(key);
  };
  const addDialog = (r: any) => {
    if (!id(r?.requestId) || r.status !== 'pending' || dialogs.has(r.requestId)) dialogsKnown = false;
    else dialogs.add(r.requestId);
  };
  for (const { method, params: p } of socket.log) {
    if (method === 'cue_resumed' && p?.archived) throw incomplete();
    if (method === 'agent_state') state = p?.state;
    if (method === 'thread_truncated' || method === 'delta') latest = undefined;
    if (method === 'message_added') {
      const m = p?.message;
      if (!id(idOf(m))) throw incomplete();
      if (m.role === 'user') {
        moving.delete(idOf(m));
        after.push(m);
      } else if (m.role === 'assistant') {
        latest = { key: idOf(m), content: m.content };
        after.length = 0;
      }
    }
    if (method === 'queued_messages') {
      if (!Array.isArray(p?.messages)) throw incomplete();
      const previous = [...queued];
      queued.clear();
      queueKnown = true;
      p.messages.forEach(add);
      for (const key of previous) if (!queued.has(key)) moving.add(key);
      batch = p.openConversationBatchId != null;
    } else if (method === 'queued_message_added') add(p?.message);
    else if (method === 'queued_message_removed' || method === 'queued_message_dequeued') {
      if (!id(p?.queuedMessageId)) throw incomplete();
      queued.delete(p.queuedMessageId);
      if (method === 'queued_message_dequeued') moving.add(p.queuedMessageId);
      else moving.delete(p.queuedMessageId);
    } else if (method === 'plugin_message') {
      const { event, data } = p?.message ?? {};
      if (event === 'plugin.ui.snapshot') {
        dialogs.clear();
        dialogsKnown = Array.isArray(data?.requests);
        if (dialogsKnown) data.requests.forEach(addDialog);
      } else if (event === 'plugin.ui.request_added') {
        addDialog(data?.request);
      } else if (event === 'plugin.ui.request_removed' || event === 'plugin.ui.request_settled') {
        const key = data?.requestId ?? data?.request?.requestId;
        if (!id(key) || (data?.request?.requestId != null && data.request.requestId !== key)) dialogsKnown = false;
        else dialogs.delete(key);
      }
    }
  }
  if (!socket.resumed || !queueKnown || batch) throw incomplete();
  return { clear: !queued.size && !moving.size && dialogsKnown && !dialogs.size, state, latest, after };
}

/** The coordinator checks account and destination authority around these reads.
 * No mutation, retry or sleep for receipts: the journal owns the 5s/20s looks. */
export function cueTransport(ownerId: string, direction?: (thread: string, row: any) => DirectionEvidence): Checks {
  type Approval = { socket: ThreadSocket; log: ThreadSocket['log']; length: number; mode: string };
  const approvals = new Map<string, { grant?: Approval }>();
  // The helper reuses this transport across looks. Each resume replaces the log;
  // each message must independently see intervening movement exactly once.
  const observed = new WeakMap<ThreadSocket['log'], Map<string, number>>();

  function present(thread: string, messages: Map<string, any>, messageId: string, text: string) {
    if (!id(ownerId) || !id(messageId) || !id(text)) throw incomplete();
    const m = messages.get(messageId);
    if (!m) return false;
    const match = cueMessageMatch(m, ownerId, messageId, text);
    if (!match) throw incomplete();
    const claim = direction?.(thread, m);
    if (claim === 'conflict') throw incomplete();
    if (claim) return 'present';
    return match;
  }

  return {
    async ready(thread, ask, predecessor, operationMessageId) {
      approvals.delete(operationMessageId);
      if (!id(ownerId) || !id(operationMessageId) || ask.pending || ask.state === 'resolved' || !ask.sources.length ||
          ask.sources.some(s => s.dialog || s.thread !== thread)) return false;
      // A newer check supersedes even an in-flight one. Drop abandoned grants
      // after the socket's idle interval if the journal never claims the leg.
      const attempt: { grant?: Approval } = {};
      approvals.set(operationMessageId, attempt);
      setTimeout(() => {
        if (approvals.get(operationMessageId) === attempt) approvals.delete(operationMessageId);
      }, 60_000).unref();
      return threadSocket(thread).call(async socket => {
        const log = socket.log, start = log.length;
        const messages = await history(thread);
        if (socket.threadId !== thread || socket.log !== log || !socket.resumed || socket.spaceChat) return false;
        const mode = socket.mode();
        if (!id(mode) || ['puck', 'project-puck', 'subagent'].includes(mode)) return false;
        const { clear, state, latest, after } = snapshot(socket);
        if (!clear || (state !== 'idle' && !(state === 'error' && ask.sources.some(s => s.stop)))) return false;
        if (log.slice(start).some(e => ['message_added', 'thread_truncated', 'delta'].includes(e.method))) return false;
        for (const source of ask.sources) {
          const m = messages.get(source.message);
          if (m?.role !== 'assistant' || !Array.isArray(m.content) || cueSourceHash(JSON.stringify(m.content)) !== source.hash ||
              (m.state?.type !== 'complete' && !(source.stop && m.state?.type === 'error'))) return false;
        }
        // Replay can lead HTTP. Don't claim on an old answer while a newer one is landing.
        if (!latest || !ask.sources.some(s => s.message === latest.key && s.hash === cueSourceHash(JSON.stringify(latest.content)))) return false;
        const order = [...messages.values()];
        const bound = explicitStart(ownerId, thread);
        if (bound) {
          // Only the first answer to this exact start. Do not attribute the
          // opening to a human or allow an intervening prompt on either feed.
          if (!matchesOpening(bound, order[0]) || order.slice(1).some(m => m.role === 'user')) return false;
          const openers = log.filter(e => e.method === 'message_added' && e.params?.message?.role === 'user');
          if (openers.length !== 1 || !matchesOpening(bound, openers[0].params.message)) return false;
        } else {
          // The caller rechecked the private destination. An old ordinary turn
          // on both feeds need not identify its author to allow a new answer.
          const ordinary = new Set<string>();
          for (const e of log) if (e.method === 'message_added') {
            const row = e.params?.message, original = messages.get(idOf(row));
            if (plainTurn(row) && plainTurn(original) && row.meta.sentAt === original.meta.sentAt &&
                row.content[0].text === original.content[0].text) ordinary.add(idOf(row));
          }
          const conflict = (m: any) => {
            if (m?.role !== 'user') return false;
            const claim = direction?.(thread, m);
            if (claim) return claim === 'conflict';
            return !['owner', 'result'].includes(promptOrigin(ownerId, m)) && !(plainTurn(m) && ordinary.has(idOf(m)));
          };
          if ((promptOrigin(ownerId, order[0]) !== 'owner' && !ordinary.has(idOf(order[0]))) || order.some(conflict) ||
              log.some(e => e.method === 'message_added' && conflict(e.params?.message))) return false;
        }
        const last = order.filter(m => m.role === 'assistant').at(-1);
        if (idOf(last) !== latest.key) return false;
        // Neither HTTP nor replay may hide a later answer. Only the journal's
        // explicitly Received predecessor can intervene, never another user turn.
        const later = order.slice(order.indexOf(last) + 1).filter(m => m.role === 'user');
        if (later.length !== (predecessor ? 1 : 0) || after.length !== later.length) return false;
        if (predecessor && [...later, ...after].some(m =>
          cueMessageMatch(m, ownerId, predecessor.messageId, predecessor.text) !== 'present' &&
          !(idOf(m) === predecessor.messageId && m.content?.[0]?.text === predecessor.text && direction?.(thread, m) === 'received'))) return false;
        if (messages.has(operationMessageId) || socket.queueState(operationMessageId) !== 'none' || approvals.get(operationMessageId) !== attempt) return false;
        attempt.grant = { socket, log, length: log.length, mode };
        return true;
      }).catch(() => false);
    },

    // ThreadSocket appends events and replaces the entire log on every resume.
    // Consume before testing; call immediately before sendBlocks without await.
    checkAppend(socket, messageId) {
      const grant = approvals.get(messageId)?.grant;
      approvals.delete(messageId);
      if (!grant || socket !== grant.socket || !socket.resumed || socket.spaceChat || socket.mode() !== grant.mode ||
          socket.log !== grant.log || socket.log.length !== grant.length) throw incomplete();
    },

    async receipt(thread, messageId, text) {
      try {
        const match = present(thread, await history(thread), messageId, text);
        return match === 'present' ? true : match;
      }
      catch { return false; }
    },

    async absence(thread, messageId, text) {
      // Hold the same resumed log across the read. A socket failure cannot
      // prove absence, but HTTP can still recover a receipt on archived work.
      let read: Promise<Map<string, any>> | undefined;
      let moving = false;
      const messages = () => read ??= history(thread);
      try {
        return await threadSocket(thread).call(async socket => {
          const log = socket.log, start = log.length;
          if (socket.threadId !== thread) throw incomplete();
          snapshot(socket);
          const before = socket.queueState(messageId);
          moving = before === 'moving' || before === 'queued';
          let cursors = observed.get(log);
          if (!cursors) observed.set(log, cursors = new Map());
          try {
            const found = present(thread, await messages(), messageId, text);
            if (found) return found;
          } finally {
            // A removal can erase a sighting before the look or while a page fails.
            moving ||= log.slice(cursors.get(messageId) ?? 0).some(e => sightings(e).includes(messageId));
            cursors.set(messageId, log.length);
          }
          if (socket.log !== log) throw incomplete();
          snapshot(socket);
          const after = socket.queueState(messageId);
          if (before === null || after === null) throw incomplete();
          if (moving || after !== 'none') return 'queued' as const;
          if (log.slice(start).some(e => e.method === 'thread_truncated' || e.method.startsWith('queued_message'))) throw incomplete();
          return 'absent' as const;
        });
      } catch {
        // A failed page can't erase a positive sighting or let an old absence
        // stand. Only the journal may start a new silence interval.
        if (moving) return 'queued';
        const found = present(thread, await messages(), messageId, text);
        if (found) return found;
        throw incomplete();
      }
    },
  };
}
