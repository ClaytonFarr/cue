import { CoordinatorJournal, reservation, type Operation, type Reservation } from './coordinator-journal.ts';

/** The helper supplies current authority; neither the payload nor a journal row grants access. */
export type OperationAccess = {
  check(): void;
  recipient(id: string): Promise<boolean>;
  source(source: NonNullable<Reservation['source']>): Promise<boolean>;
};
export type OperationTransport = {
  create(): Promise<string>;
  send(recipient: string, messageId: string, text: string): Promise<void>;
  receipt(recipient: string, messageId: string): Promise<boolean>;
};
const unavailable = () => Object.assign(new Error('Coordinator recovery is unavailable; sending is blocked'), {status:409});
const missing = () => Object.assign(new Error('Coordinator operation or current source is unavailable'), {status:404});

/** Public reservation/discovery has no upstream effect. Dispatch is internal and not exposed by HTTP/UI. */
export class CoordinatorOperations {
  private pending = new Map<string, Promise<void>>();
  private closed = false;
  /**
   * `profile: 'cue-direction'` relaxes three checks for Cue direction legs; the default keeps the coordinator contract
   * (every row checked on discovery, authority checked again after a claim).
   * - Received, cancelled and unconfirmed operations are returned without an access check and without their payload.
   *   None can be sent again (unconfirmed is only reconciled, which reads a receipt). Re-checking them made every
   *   discovery re-read every finished leg's source for seven days, which Amp's per-thread read limit refuses, and let
   *   one archived or deleted recipient fail all discovery (O 2026-12-08).
   * - A reserved operation whose check fails for any reason but the scope is returned with `unavailable` instead of failing discovery. It is never
   *   dispatched (dispatch still checks), and it can be cancelled, which adds no effect.
   * - A bound recipient is not checked again after the claim: it was checked just before, and a failure there could
   *   only leave the leg unconfirmed with nothing sent.
   */
  constructor(private journal: CoordinatorJournal, private access: OperationAccess, private transport: OperationTransport, private opts: { profile?: 'coordinator' | 'cue-direction' } = {}) {}
  private get cue() { return this.opts.profile === 'cue-direction'; }
  close() { if (this.closed) return; this.closed = true; this.journal.close(); }
  private check() { this.access.check(); if (this.closed) throw unavailable(); }
  private async authorize(input: Pick<Reservation, 'recipient' | 'source'>) {
    this.check();
    if (input.recipient && !await this.access.recipient(input.recipient)) throw missing();
    if (input.source && !await this.access.source(input.source)) throw missing();
    this.check();
  }
  private async operation(id: string) {
    this.check(); this.journal.expire();
    const op = this.journal.get(id);
    if (!op) throw missing();
    if (this.cue && (op.state === 'received' || op.state === 'cancelled' || op.state === 'unconfirmed')) return { ...op, payload: null };
    await this.authorize({recipient:op.recipient, source:op.payload ? JSON.parse(op.payload).source : null});
    return op;
  }
  async discover() {
    this.check(); this.journal.expire();
    const operations: (Operation & { unavailable?: true })[] = [];
    // A failed current access check blocks discovery; never silently omit unresolved safety rows. Cue direction marks a
    // reserved row it cannot check instead (see the constructor).
    for (const op of this.journal.list()) {
      try { operations.push(await this.operation(op.id)); }
      // Any failed check marks it (a deleted thread may answer with an error, not a 404); a changed scope still throws.
      catch (e) { if (!this.cue || op.state !== 'reserved') throw e; this.check(); operations.push({ ...op, payload: null, unavailable: true }); }
    }
    this.check();
    return {generation:this.journal.generation, boundaryAcknowledged:this.journal.boundaryAcknowledged, dispatchEnabled:false as const, operations};
  }
  async reserve(value: unknown, generation = this.journal.generation) {
    this.check();
    if (generation !== this.journal.generation) throw unavailable();
    const input = reservation(value);
    await this.authorize(input);
    this.check(); this.journal.expire();
    const old = this.journal.get(input.id);
    if (old) await this.operation(old.id);
    const recipient = this.journal.topicRecipient(input.topic);
    if (recipient && recipient !== input.recipient) await this.authorize({recipient, source:input.source});
    this.check();
    const op = this.journal.reserve(input);
    // A topic may already have bound its recipient while the browser still knows only its topic ID.
    return this.operation(op.id);
  }
  acknowledge(generation: string) {
    this.check();
    if (generation !== this.journal.generation) throw unavailable();
    this.journal.acknowledgeBoundary();
    return {generation, boundaryAcknowledged:true};
  }
  async cancel(id: string) {
    // Cue direction: cancelling a reserved leg adds no effect, so it needs no current access, only the scope check.
    if (this.cue) { this.check(); this.journal.expire(); if (!this.journal.get(id)) throw missing(); }
    else await this.operation(id);
    this.check();
    this.journal.cancel(id);
    return this.operation(id);
  }
  async reconcile(id: string) {
    const op = await this.operation(id);
    if (op.state === 'unconfirmed' && op.recipient) {
      const found = await this.transport.receipt(op.recipient, op.messageId);
      this.check();
      if (found) this.journal.recordReceipt(id, op.recipient, op.messageId);
    }
    // Absence is not permission to retry; unknown creation cannot be reconciled by title/body.
    return this.operation(id);
  }
  async dispatch(id: string) {
    await this.operation(id);
    let running = this.pending.get(id);
    if (!running) {
      running = this.attempt(id);
      this.pending.set(id, running);
      void running.finally(() => this.pending.delete(id)).catch(() => {});
    }
    await running;
    return this.operation(id);
  }
  private async attempt(id: string) {
    await this.operation(id); this.check();
    const claimed = this.journal.claim(id);
    if (!claimed) return;
    try {
      let recipient = claimed.recipient;
      const payload = JSON.parse(claimed.payload!);
      const created = !recipient;
      if (!recipient) {
        recipient = await this.transport.create();
        this.check();
        this.journal.bindRecipient(id, recipient);
      }
      // Creation identity is durable before actor submission; current authority is checked again (Cue direction: only
      // for a newly created recipient, see the constructor).
      if (created || !this.cue) { await this.authorize({recipient, source:payload.source}); this.check(); }
      await this.transport.send(recipient, claimed.messageId, payload.text);
      this.check();
      const found = await this.transport.receipt(recipient, claimed.messageId);
      this.check();
      if (found) this.journal.recordReceipt(id, recipient, claimed.messageId);
      else this.journal.unconfirmed(id);
    } catch {
      // Any failure beyond the claim can conceal an effect. Never put it back into reserved.
      if (!this.closed) this.journal.unconfirmed(id);
      this.check();
    }
  }
}
