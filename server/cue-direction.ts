import type { CoordinatorOperations } from './coordinator-operations.ts';
import type { Operation } from './coordinator-journal.ts';
import type { CueService } from './cue-service.ts';
import type { CueAsk, CueDirection, CueLeg } from './cue-store.ts';
import type { Focus } from './current-ask.ts';

type Routing = { focus: Focus; intent: 'answer' | 'ask-worker'; beforeSend: () => Promise<void> };

export type CueLegState = Operation['state'] | 'missing';
export type CueLegView = CueLeg & { state: CueLegState; held: boolean; approval: boolean; review: boolean; archived: boolean; uncertain: boolean; reply: string | null; updated: number | null };
export type CueDirectionView = Omit<CueDirection, 'legs'> & { legs: CueLegView[] };
export type CueDirectionPorts = {
  operations: () => CoordinatorOperations | null;
  current?: (source: CueAsk['sources'][number]) => Promise<boolean>;
  history?: (thread: string) => Promise<any[]>;
  /** False for work that takes no new direction: archived, or no longer available; `fresh` skips any recent lookup. Absent: all work is open. */
  open?: (thread: string, fresh?: boolean) => Promise<boolean>;
};
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const disabled = () => fail(501, 'Sending direction is not enabled here yet. Your draft is kept.');
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v : null;

type CueRead = Awaited<ReturnType<CueService['read']>>;
const held = (read: CueRead, a: CueAsk) => Boolean(a.pending) || a.sources.some(s => read.staleSources.some(t => JSON.stringify(t) === JSON.stringify(s)));
/** Work whose ask has changed evidence takes no direction from any ask until that update is reviewed. */
const heldThreads = (read: CueRead) => new Set(read.record.asks.filter(a => a.state !== 'resolved' && held(read, a)).flatMap(a => a.sources.map(s => s.thread)));

/** Tool results are user rows too. Stop at the next actual prompt rather than borrowing its reply. */
export function replyAfter(messages: any[], id: string): string | null {
  const start = messages.findIndex(m => m.role === 'user' && (m.protocolMessageID ?? m.messageId) === id);
  if (start < 0) return null;
  for (const m of messages.slice(start + 1)) {
    const text = (m.content ?? []).filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text).join('\n\n').trim();
    if (m.role === 'user' && text && !m.meta?.fromSubagentToolUseID) break;
    if (m.role === 'assistant' && m.state?.type === 'complete' && m.state.stopReason === 'end_turn') return text || null;
  }
  return null;
}

export class CueDirections {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private service: CueService, private ports: CueDirectionPorts) {}
  private checking = false;
  // A pre-repair routed reservation has lost its session. Cancel it before exposing it to old helpers.
  private async recoverIntents(ops: CoordinatorOperations, operations: Operation[]) {
    const inline = this.service.inlineOperations;
    if (!inline.size) return;
    const safe = new Set<string>();
    for (const op of operations) if (inline.has(op.id)) {
      if (op.state === 'reserved') Object.assign(op, await ops.cancel(op.id));
      if (op.state !== 'reserved') safe.add(op.id);
    }
    this.service.migrateIntents(safe);
  }
  /** The helper clock also runs at startup, after interrupted claims become unconfirmed. */
  async check() {
    const ops = this.ports.operations();
    if (!ops || this.checking) return;
    this.checking = true;
    try {
      const { operations } = await ops.discover();
      await this.recoverIntents(ops, operations);
      for (const op of operations) {
        if (op.state !== 'unconfirmed') continue;
        try {
          if (Date.now() - op.updated < ops.settleAfterMs) await ops.reconcile(op.id);
          else await ops.abandon(op.id);
        } catch { /* An incomplete look proves nothing. Try again on the next tick. */ }
      }
      if (operations.some(o => o.state === 'reserved')) await this.view();
    } finally { this.checking = false; }
  }
  /** One send at a time, so the one-correction rule cannot race between two tabs. */
  send(input: unknown, route?: Routing) { const run = this.queue.then(() => this.sendNow(input, route)); this.queue = run.catch(() => {}); return run; }
  
  /** `destinations`: work the caller may send to; asks touching it are re-read now, with the ask itself. */
  private async ask(id: unknown, destinations: string[] = []) {
    if (typeof id !== 'string') return fail(400, 'Expected an ask');
    const read = await this.service.read(a => a.id === id || a.sources.some(s => destinations.includes(s.thread)));
    const ask = read.record.asks.find(a => a.id === id) ?? fail(404, 'This ask is unavailable');
    if (ask.state === 'resolved') fail(409, 'This ask is already resolved.');
    if (held(read, ask)) fail(409, 'The evidence changed. Review the update before giving direction; your draft is kept.');
    return { read, ask };
  }

  async plan(input: unknown) {
    if (!this.ports.operations()) return disabled();
    const b = input as Record<string, unknown>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['ask', 'text'].includes(k))) return fail(400, 'Expected an ask and text');
    const text = str(b.text, 16000) ?? fail(400, 'Write the direction first');
    const { read, ask } = await this.ask(b.ask);
    const destination = ask.sources[0].thread;
    if (heldThreads(read).has(destination)) fail(409, 'Review the changed evidence before sending.');
    return { legs: [{ destination, text }], straight: true };
  }

  /** Reserves every leg, records the direction, then starts delivery. A repeated request with the same ID sends nothing new. */
  private async sendNow(input: unknown, route?: Routing) {
    const ops = this.ports.operations() ?? disabled();
    const b = input as Record<string, any>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['id', 'ask', 'text', 'corrects', 'legs', 'generation', 'revision'].includes(k)) ||
        typeof b.id !== 'string' || !/^[\w-]{16,90}$/.test(b.id) || !Array.isArray(b.legs) || b.legs.length !== 1 ||
        !(b.corrects === null || typeof b.corrects === 'string')) return fail(400, 'Expected a direction ID, ask, text, correction and legs only');
    const text = str(b.text, 16000) ?? fail(400, 'Write the direction first');
    const { read, ask } = await this.ask(b.ask, [b.legs[0]?.destination]);
    const prior = read.record.directions.find(d => d.id === b.id);
    if (route && (read.record.revision !== route.focus.revision || read.generation !== route.focus.generation || prior || read.record.directions.some(d => d.ask === ask.id)))
      fail(409, 'This ask changed or already has a reply. Check its receipt.');
    const earlier = b.corrects === null ? null : read.record.directions.find(d => d.id === b.corrects && d.ask === ask.id) ?? fail(404, 'The direction being corrected is unavailable');
    // One correction per direction, so two corrections can never race each other; correct the newest one instead.
    const discovered = await ops.discover();
    const live = new Map(discovered.operations.map(o => [o.id, o.state]));
    const counts = (d: CueDirection) => d.legs.some(l => live.get(l.operation) !== 'cancelled');
    if (earlier && !prior && read.record.directions.some(d => d.corrects === earlier.id && counts(d))) fail(409, 'That direction was already corrected. Correct the newest one instead.');
    const destination = ask.sources[0].thread;
    const leg = b.legs[0];
    if (heldThreads(read).has(leg?.destination)) fail(409, 'The evidence changed for this work. Review the update first.');
    if (!leg || Object.keys(leg).some(k => !['destination', 'text'].includes(k)) || leg.destination !== destination ||
        (earlier && !earlier.legs.some(l => l.destination === destination))) fail(400, 'Answer only the work that asked.');
    if (leg.text !== text) fail(prior ? 409 : 400, 'The answer must go as written.');
    const operation = `${b.id}-1`;
    const legs = [{ operation, destination, text }];
    if (!prior && this.ports.open && !await this.ports.open(destination, true)) fail(409, 'This work is archived or unavailable. Nothing was sent.');
    if (!prior && !route && this.ports.current) {
      if (b.generation !== read.generation || b.revision !== read.record.revision || read.provisional.includes(ask.id) ||
          (!earlier && (read.record.directions.some(d => d.ask === ask.id && counts(d)) || !await this.ports.current(ask.sources[0]))))
        fail(409, 'This ask changed or already has a reply. Check its receipt before writing a fresh answer.');
    }
    if (!prior) {
      // A new journal beside recorded directions means their delivery records were lost: block, never guess.
      if (!discovered.boundaryAcknowledged) {
        const known = new Set(discovered.operations.map(o => o.id));
        if (read.record.directions.some(d => d.legs.some(l => !known.has(l.operation)))) fail(409, 'Delivery records for earlier directions are missing; sending is blocked');
        ops.acknowledge(discovered.generation);
      }
      const source = { thread: ask.sources[0].thread, message: ask.sources[0].message };
      try {
        await ops.reserve({ id: operation, topic: operation, recipient: destination, text, source }, discovered.generation);
      } catch (e: any) {
        if (e.status !== 409) throw e;
        // A reservation without a saved answer cannot have gone. Never reuse it after an evidence change.
        await ops.cancel(operation).catch(() => {});
        return fail(409, 'The evidence changed. Nothing was sent. Review it and send a fresh answer.');
      }
    }
    const direction = { id: b.id, ask: ask.id, question: prior?.question ?? ask.question, text, legs, corrects: earlier?.id ?? null };
    if (route) {
      try {
        // Legacy helpers automatically send recorded reservations. Publish only after winning the claim.
        await ops.dispatch(operation, async () => {
          await this.service.change(route.focus.generation, route.focus.revision, { kind: 'direction', direction: { ...direction, intent: route.intent } });
          await route.beforeSend();
        });
      } catch (error) {
        await ops.cancel(operation).catch(() => {});
        throw error;
      }
      return this.view();
    }
    if (!prior && this.ports.current) {
      try { await this.service.change(read.generation, read.record.revision, { kind: 'direction', direction }); }
      catch (e) { await ops.cancel(operation); throw e; }
      return this.view();
    }
    for (let attempt = 0; ; attempt++) {
      const now = await this.service.read();
      try { await this.service.change(now.generation, now.record.revision, { kind: 'direction', direction }); break; }
      catch (e: any) { if (e.status !== 409 || attempt >= 3 || /cannot be changed|evidence|resolved|belongs/.test(e.message)) throw e; }
    }
    return this.view();
  }

  private next(ops: CoordinatorOperations, { operation, destination }: CueLeg) {
    void (async () => {
      // Work whose evidence changed after a leg was queued waits until the update is reviewed.
      const read = await this.service.read(a => a.sources.some(s => s.thread === destination));
      if (heldThreads(read).has(destination)) return;
      // Archived work keeps its queued legs reserved (cancellable), never claimed: a claim that then fails before
      // sending would leave the leg unconfirmed for good and block that work.
      if (this.ports.open && !(await this.ports.open(destination))) return;
      const done = await ops.dispatch(operation);
      if (done.state === 'received' || done.state === 'unconfirmed') await this.view();
    })().catch(e => console.error(`cue direction to ${destination}: ${e.message}`));
  }

  async view(selected?: string): Promise<{ enabled: boolean; directions: CueDirectionView[] }> {
    const read = await this.service.read();
    const ops = this.ports.operations();
    if (!ops) return { enabled: false, directions: [] };
    const recorded = new Set(read.record.directions.flatMap(d => d.legs.map(l => l.operation)));
    const all = (await ops.discover()).operations;
    await this.recoverIntents(ops, all);
    const byId = new Map(all.map(o => [o.id, o]));
    // Unrecorded reservations hold nothing back and are never shown.
    const operations = all.filter(o => recorded.has(o.id));
    const blocked = heldThreads(read);
    // Queued legs to work archived or gone since wait, and say so, instead of looking like they are still sending.
    const closed = new Set<string>(operations.filter(o => 'unavailable' in o && o.recipient).map(o => o.recipient!));
    if (this.ports.open) for (const o of operations) if (o.state === 'reserved' && o.recipient && !closed.has(o.recipient) && !(await this.ports.open(o.recipient))) closed.add(o.recipient);
    // A follow-up on this ask depends on its earlier answers. A different ask can use the same worker.
    const waiting = new Set<string>();
    const originals = new Map(read.record.directions.map(d => [d.id, d]));
    const open = new Set(read.record.asks.filter(a => a.state !== 'resolved').map(a => a.id));
    const directions: CueDirectionView[] = read.record.directions.map(d => ({ ...d, legs: d.legs.map(l => {
      const op = byId.get(l.operation);
      const key = `${d.ask}/${l.destination}`;
      const original = d.corrects && originals.get(d.corrects)?.legs.find(x => x.destination === l.destination);
      const prior = original ? byId.get(original.operation)?.state : undefined;
      // Derive the hold from the journal so restarts and repeated views cannot grant approval.
      const approval = op?.state === 'reserved' && prior === 'cancelled' && !waiting.has(key);
      const held = op?.state === 'reserved' && (waiting.has(key) || (d.corrects !== null && prior !== 'received'));
      if (!op || !['received', 'cancelled'].includes(op.state)) waiting.add(key);
      const uncertain = op?.state === 'unconfirmed' && Date.now() - op.updated >= ops.settleAfterMs && open.has(d.ask);
      return { reply: null, ...l, state: op?.state ?? 'missing', held, approval, review: op?.state === 'reserved' && blocked.has(l.destination), archived: op?.state === 'reserved' && closed.has(l.destination), uncertain, updated: op?.updated ?? null };
    }) }));
    // A queue can stop (a failed check, a restart, an update now reviewed): start the oldest free leg again.
    // Safe to repeat: the journal's claim lets only one caller send it.
    for (const d of directions) if (!d.intent) for (const l of d.legs) if (l.state === 'reserved' && !l.held && !l.review && !l.archived) this.next(ops, l);
    // Only the open ask needs history. A missing reply must never hide the receipt or delay a send.
    if (selected && this.ports.history) {
      const histories = new Map<string, any[]>();
      for (const d of directions) if (d.ask === selected) for (const l of d.legs) {
        const op = byId.get(l.operation);
        if (op?.state !== 'received' || op.recipient !== l.destination) continue;
        if (!histories.has(l.destination)) histories.set(l.destination, await this.ports.history(l.destination).catch(() => []));
        l.reply = replyAfter(histories.get(l.destination)!, op.messageId);
      }
    }
    return { enabled: true, directions };
  }

  async approve(operation: string) {
    const ops = this.ports.operations() ?? disabled();
    const { directions } = await this.view();
    const d = directions.find(d => d.legs.some(l => l.operation === operation));
    const leg = d?.legs.find(l => l.operation === operation);
    if (!d || !leg?.approval || leg.archived || leg.review) return fail(409, 'This correction is not awaiting approval.');
    const { read, ask } = await this.ask(d.ask, [leg.destination]);
    if (ask.sources[0].thread !== leg.destination || heldThreads(read).has(leg.destination) ||
        (this.ports.open && !await this.ports.open(leg.destination, true))) fail(409, 'Review this work before sending the correction.');
    await ops.dispatch(operation);
    return this.view();
  }

  async cancel(operation: string) {
    const ops = this.ports.operations() ?? disabled();
    const { record } = await this.service.read();
    if (!record.directions.some(d => d.legs.some(l => l.operation === operation))) fail(404, 'This direction is unavailable');
    await ops.cancel(operation);
    return this.view();
  }
}
