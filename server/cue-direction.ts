import type { CoordinatorOperations } from './coordinator-operations.ts';
import type { CueBinding, Operation } from './coordinator-journal.ts';
import type { CueService } from './cue-service.ts';
import { ambiguousAnswer } from './cue-options.ts';
import { cueSourceHash, cueSourceKey, type CueAsk, type CueDirection, type CueLeg } from './cue-store.ts';

export type CueDestination = { thread: string; ask: string; subject: string; project: string | null; question: string };
export type CuePlan = { legs: { destination: string; text: string }[]; review: boolean; why: string | null; straight: boolean; evidence: string };
export type CueLegState = Operation['state'] | 'missing';
export type CueLegLook = 'queued' | 'absent' | 'too-soon';
export type CueLegView = CueLeg & {
  state: CueLegState; held: boolean; review: boolean; archived: boolean; look: CueLegLook | null; updated: number | null;
  messageId: string | null; sentAt: number | null; notice: boolean; notSent: boolean; queued: boolean; unattributed: boolean;
};
export type CueDirectionView = Omit<CueDirection, 'legs'> & { legs: CueLegView[] };
export type CueDirectionPorts = {
  operations: () => CoordinatorOperations | null;
  changed?: () => void;
  open?: (thread: string, fresh?: boolean) => Promise<boolean>;
  /** Fresh per-work check immediately before claim: later replies, queue order and live dialogs.
   * False or an incomplete read leaves the original reservation cancellable. Never steer. */
  ready?: (thread: string, ask: CueAsk, predecessor: { messageId: string; text: string } | null, operationMessageId: string) => Promise<boolean>;
};
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const disabled = () => fail(501, 'Sending direction is not enabled here yet. Your draft is kept.');
const words = (v: unknown) => typeof v === 'string' && v.trim() && v.length <= 16000 ? v : fail(400, 'Write the direction first');
type CueRead = Awaited<ReturnType<CueService['read']>>;
const deliveryFor = <T extends Operation>(rows: Map<string, T>, leg: CueLeg) => {
  const row = rows.get(leg.operation);
  return row?.recipient === leg.destination ? row : undefined;
};
const evidence = (a: CueAsk) => cueSourceHash(JSON.stringify([a.question, a.summary, a.show, a.sources.map(cueSourceKey)]));
const held = (read: CueRead, a: CueAsk) => Boolean(a.pending) || a.sources.some(s => s.dialog || read.staleSources.some(t => cueSourceKey(t) === cueSourceKey(s)));

/** The sole recipient is the work that asked. Never forward to other open asks. */
export function cueDestinations(read: CueRead, current: string): CueDestination[] {
  const a = read.record.asks.find(a => a.id === current);
  if (!a || a.state === 'resolved' || held(read, a)) return [];
  const s = read.record.subjects.find(s => s.id === a.subject);
  if (!s || 'unavailable' in s) return [];
  return [{ thread: a.sources[0].thread, ask: a.id, subject: s.title, project: s.project?.name ?? null, question: a.question }];
}

export class CueDirections {
  private queue: Promise<unknown> = Promise.resolve();
  private looks = new Map<string, CueLegLook>();
  private blocked = new Set<string>();
  constructor(private service: CueService, private ports: CueDirectionPorts) {}
  send(input: unknown) { const run = this.queue.then(() => this.sendNow(input)); this.queue = run.catch(() => {}); return run; }

  private async ask({ ask: id, generation, revision }: Record<string, unknown>, text: string) {
    if (typeof id !== 'string' || typeof generation !== 'string' || !generation || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      return fail(400, 'Expected an ask and its displayed Cue generation and revision');
    const read = await this.service.read(a => a.id === id);
    if (generation !== read.generation || revision !== read.record.revision) fail(409, 'Cue changed elsewhere. Review the current ask before sending.');
    const ask = read.record.asks.find(a => a.id === id) ?? fail(404, 'This ask is unavailable');
    if (ask.sources.some(s => s.dialog)) fail(409, 'Answer this dialog in the original work. Your draft is kept.');
    const destinations = cueDestinations(read, id);
    if (!destinations.length) fail(409, 'Review the current ask and evidence before giving direction. Your draft is kept.');
    if (/^(?:(?:ok(?:ay)?|yes)[, ]+)?(?:do (?:it|that|this)|go ahead|same|that|this|it)[.!]?$/i.test(text.trim()) ||
        ambiguousAnswer(ask, read.record.asks, text, read.record.reports))
      fail(409, 'Write the instruction in full so the worker knows which decision you mean.');
    return { read, ask, destinations };
  }

  async plan(input: unknown): Promise<CuePlan & { destinations: CueDestination[] }> {
    if (!this.ports.operations()) return disabled();
    const b = input as Record<string, unknown>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['ask', 'text', 'generation', 'revision'].includes(k))) return fail(400, 'Expected one ask, text and displayed snapshot');
    const text = words(b.text);
    const { ask, destinations } = await this.ask(b, text);
    return { legs: [{ destination: destinations[0].thread, text }], review: false, why: null, straight: true, destinations, evidence: evidence(ask) };
  }

  private async sendNow(input: unknown) {
    const ops = this.ports.operations() ?? disabled();
    const b = input as Record<string, any>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['id', 'ask', 'text', 'corrects', 'legs', 'questionOnly', 'evidence', 'generation', 'revision'].includes(k)) ||
        typeof b.id !== 'string' || !/^[\w-]{16,90}$/.test(b.id) || !Array.isArray(b.legs) || b.legs.length !== 1 ||
        typeof b.evidence !== 'string' || !b.evidence ||
        (b.questionOnly !== undefined && typeof b.questionOnly !== 'boolean') || !(b.corrects === null || typeof b.corrects === 'string'))
      return fail(400, 'Expected one named destination, direction ID, ask, text, correction and planned evidence');
    const text = words(b.text), l = b.legs[0];
    const { read, ask, destinations } = await this.ask(b, text);
    const destination = destinations[0].thread;
    if (!l || typeof l !== 'object' || Object.keys(l).some(k => !['destination', 'text'].includes(k)) || l.destination !== destination)
      fail(400, 'Only the work that asked may receive this direction');
    const revision = evidence(ask);
    if (l.text !== text || b.evidence !== revision) fail(409, 'Review the current evidence and exact words before sending.');
    const leg = { operation: `${b.id}-1`, destination, text };
    const prior = read.record.directions.find(d => d.id === b.id);
    if (prior) {
      if (prior.ask !== ask.id || prior.corrects !== b.corrects || prior.text !== text || !!prior.questionOnly !== !!b.questionOnly ||
          prior.legs.length !== 1 || prior.legs[0].destination !== destination || prior.legs[0].text !== text) fail(409, 'A saved direction cannot be changed.');
      return this.view();
    }
    const earlier = b.corrects === null ? null : read.record.directions.find(d => d.id === b.corrects && d.ask === ask.id) ?? fail(404, 'The direction being corrected is unavailable');
    if (earlier && !!earlier.questionOnly !== !!b.questionOnly) fail(409, 'A correction must keep the original reply type.');
    if (text.trim().endsWith('?') !== !!b.questionOnly) fail(400, 'Use Ask Worker for a question ending in “?”. Write a decision as a statement.');
    const predecessor = earlier ? earlier.legs.find(l => l.destination === destination)?.operation ?? fail(409, 'That direction went to different work.') : null;
    const discovered = await ops.discover();
    const live = new Map(discovered.operations.map(o => [o.id, o]));
    const previous = predecessor && live.get(predecessor);
    if (predecessor && (!previous || previous.recipient !== destination)) fail(409, 'Delivery record unavailable for this destination.');
    if (previous && previous.state === 'reserved' && this.needsReview(read, live).has(previous.id))
      fail(409, 'Discard the unsent reply before writing a new one.');
    if (earlier?.questionOnly && read.record.reports?.some(r => r.ask === earlier.ask && r.at > earlier.createdAt))
      fail(409, 'The worker replied. Ask a new question instead.');
    const active = read.record.directions.filter(d => d.ask === ask.id && d.legs.some(l => deliveryFor(live, l)?.state !== 'cancelled'));
    if (earlier ? active.at(-1)?.id !== earlier.id : !b.questionOnly && active.some(d => !d.questionOnly))
      fail(409, 'Already answered. Correct the newest direction instead.');
    if (this.ports.open && !await this.ports.open(destination, true)) fail(409, 'This work is archived or no longer available. Nothing was sent.');
    if (!discovered.boundaryAcknowledged) {
      if (read.record.directions.some(d => d.legs.some(l => !deliveryFor(live, l)))) fail(409, 'Delivery records are missing; sending is blocked');
      ops.acknowledge(discovered.generation);
    }
    const binding = { ask: ask.id, evidence: revision, predecessor, questionOnly: !!b.questionOnly };
    await ops.reserve({ id: leg.operation, topic: leg.operation, recipient: destination, text,
      source: { thread: destination, message: ask.sources[0].message } }, discovered.generation, binding);
    const direction = { id: b.id, ask: ask.id, question: ask.question, text, legs: [leg], corrects: b.corrects,
      ...(b.questionOnly === undefined ? {} : { questionOnly: b.questionOnly }) };
    // Commit against the revision checked above. Never carry a stale correction through a concurrent edit.
    await this.service.change(read.generation, read.record.revision, { kind: 'direction', direction });
    this.ports.changed?.();
    this.start(ops, leg.operation);
    return this.view();
  }

  /** Old split reservations and expired payloads remain visible for discard, never auto-forwarded. */
  private valid(read: CueRead, d: CueDirection, op: Operation) {
    const a = read.record.asks.find(a => a.id === d.ask);
    if (!a || a.state === 'resolved' || held(read, a) || !op.payload || d.legs.length !== 1 || ambiguousAnswer(a, read.record.asks, d.text, read.record.reports)) return false;
    const { binding, text }: { binding?: CueBinding; text: string } = JSON.parse(op.payload);
    return binding?.ask === d.ask && binding.evidence === evidence(a) && binding.questionOnly === !!d.questionOnly &&
      op.recipient === a.sources[0].thread && d.legs[0].destination === op.recipient && text === d.legs[0].text && text === d.text;
  }

  /** Directions are appended after their predecessors. A discarded ancestor cannot release a correction. */
  private needsReview(read: CueRead, rows: Map<string, Operation>) {
    const review = new Set<string>();
    for (const d of read.record.directions) for (const leg of d.legs) {
      const op = deliveryFor(rows, leg);
      if (op?.state !== 'reserved') continue;
      if (!this.valid(read, d, op)) { review.add(op.id); continue; }
      const { predecessor } = JSON.parse(op.payload!).binding as CueBinding;
      if (!predecessor) continue;
      const previous = rows.get(predecessor);
      if (previous?.recipient !== leg.destination || review.has(predecessor) || (previous.state === 'cancelled' && !previous.notSent))
        review.add(op.id);
    }
    return review;
  }

  private start(ops: CoordinatorOperations, id: string) {
    void ops.dispatch(id, async op => {
      const binding: CueBinding | undefined = op.payload && JSON.parse(op.payload).binding;
      if (!binding || !op.recipient) return false;
      const previous = binding.predecessor ? (await ops.discover()).operations.find(o => o.id === binding.predecessor) : null;
      if (binding.predecessor && (previous?.state !== 'received' || previous.recipient !== op.recipient)) return false;
      if (this.ports.open && !await this.ports.open(op.recipient, true)) return false;
      const read = await this.service.read(a => a.id === binding.ask);
      const d = read.record.directions.find(d => d.legs.some(l => l.operation === id));
      if (!d || !this.valid(read, d, op)) return false;
      const ask = read.record.asks.find(a => a.id === d.ask)!;
      const prior = read.record.directions.find(p => p.id === d.corrects && p.ask === d.ask)?.legs
        .find(l => l.operation === binding.predecessor && l.destination === op.recipient);
      if (d.corrects ? !prior || !previous : binding.predecessor != null) return false;
      const predecessor = previous && prior ? { messageId: previous.messageId, text: prior.text } : null;
      if (this.ports.ready && !await this.ports.ready(op.recipient, ask, predecessor, op.messageId)) {
        this.blocked.add(id);
        return false;
      }
      this.blocked.delete(id);
      const latest = await this.service.read();
      return this.valid(latest, d, op);
    }).then(done => {
      if (done.state === 'received') return this.resume(id);
    }).catch(() => this.blocked.add(id)).finally(() => this.ports.changed?.());
  }

  /** Start only never-claimed, recorded intents. Call on startup and when work becomes available. */
  async resume(after?: string) {
    const ops = this.ports.operations();
    if (!ops || (after && !ops.hasDependent(after))) return;
    const read = await this.service.read();
    const rows = new Map((await ops.discover()).operations.map(o => [o.id, o]));
    for (const d of read.record.directions) for (const l of d.legs) {
      const op = deliveryFor(rows, l);
      if (op?.state !== 'reserved') continue;
      if (read.record.asks.some(a => a.id === d.ask && a.state === 'resolved')) { await ops.cancel(op.id); continue; }
      if (!this.valid(read, d, op)) continue;
      const binding: CueBinding = JSON.parse(op.payload!).binding;
      if (after && binding.predecessor !== after) continue;
      const previous = binding.predecessor && rows.get(binding.predecessor);
      if (!binding.predecessor || (previous && previous.state === 'received' && previous.recipient === l.destination)) this.start(ops, op.id);
    }
  }

  /** Timer: due checks only. A new reply forces a read for this work, including late proof after Not Sent. */
  async recover(thread?: string) {
    const ops = this.ports.operations();
    if (!ops) return;
    // Source visibility gates new writes, not receipt reads. Finish all due reads before
    // revalidating any held correction, which may need a now-unavailable source.
    const received: string[] = [];
    const due = ops.due(thread);
    for (const op of due) {
      this.looks.delete(op.id);
      const result = await ops.settle(op.id, () => this.service.directionText(op.id, op.recipient), true).catch(() => null);
      if (result === 'received') received.push(op.id);
    }
    if (due.length) this.ports.changed?.();
    for (const id of received) await this.resume(id).catch(() => { /* Still held; resume rechecks on the next work refresh. */ });
  }

  async view(): Promise<{ enabled: boolean; directions: CueDirectionView[] }> {
    const ops = this.ports.operations();
    if (!ops) return { enabled: false, directions: [] };
    const read = await this.service.read();
    const all = (await ops.discover()).operations;
    const rows = new Map(all.map(o => [o.id, o]));
    const reviews = this.needsReview(read, rows);
    const closed = new Set<string>();
    if (this.ports.open) for (const o of all) if (o.state === 'reserved' && o.recipient && !await this.ports.open(o.recipient)) closed.add(o.recipient);
    const directions = read.record.directions.map(d => ({ ...d, legs: d.legs.map(l => {
      const op = deliveryFor(rows, l);
      const reserved = op?.state === 'reserved';
      const previous = d.corrects && read.record.directions.find(p => p.id === d.corrects)?.legs.find(x => x.destination === l.destination);
      const held = reserved && (this.blocked.has(l.operation) || (d.corrects !== null && (!previous || deliveryFor(rows, previous)?.state !== 'received')));
      const review = reviews.has(l.operation);
      const archived = reserved && (!!op.unavailable || closed.has(l.destination));
      const notice = op?.notice === 'pending' && !read.record.asks.some(a => a.id === d.ask && a.state === 'resolved');
      return { ...l, state: op?.state ?? 'missing' as CueLegState, held, review, archived, notice, notSent: !!op?.notSent, queued: !!op?.queued,
        unattributed: op?.state === 'unconfirmed' && op.unattributed === 1,
        messageId: op?.messageId ?? null, sentAt: op?.sentAt ?? null, updated: op?.updated ?? null,
        look: op?.state === 'unconfirmed' ? this.looks.get(l.operation) ?? null : null };
    }) }));
    return { enabled: true, directions };
  }

  async leg(operation: string, action: 'check' | 'cancel' | 'abandon' | 'dismiss') {
    const ops = this.ports.operations() ?? disabled();
    const read = await this.service.read();
    const leg = read.record.directions.flatMap(d => d.legs).find(l => l.operation === operation) ?? fail(404, 'This direction is unavailable');
    const op = ops.delivery(operation, leg.destination);
    if (!op) return fail(409, 'Delivery record unavailable for this destination.');
    if (action === 'cancel') {
      const result = await ops.cancel(operation);
      if (result.state !== 'cancelled' || result.notSent) fail(409, 'Too late to cancel. Check the delivery status before sending again.');
    }
    else if (action === 'dismiss') ops.dismiss(operation);
    else {
      if (action === 'abandon' || op.state === 'unconfirmed' || op.notSent) {
        this.looks.delete(operation);
        const found = await ops.settle(operation, leg.text, action === 'abandon');
        if (found === 'received') await this.resume(operation);
        else this.looks.set(operation, found);
      }
    }
    this.ports.changed?.();
    return this.view();
  }
}
