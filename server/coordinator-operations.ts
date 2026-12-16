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
  /**
   * A strict look for the message: 'present' in the recipient's history, 'queued' in its queue, else 'absent'. Throws
   * when the look is incomplete; a failed read is never absence. Only Cue direction provides it.
   */
  absence?(recipient: string, messageId: string): Promise<'present' | 'queued' | 'absent'>;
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
  constructor(private journal: CoordinatorJournal, private access: OperationAccess, private transport: OperationTransport, private opts: { profile?: 'coordinator' | 'cue-direction'; settleAfterMs?: number; confirmAfterMs?: number } = {}) {}
  /** First absent look per Not Confirmed operation, in memory: losing it on restart only asks for another look. */
  private absentSince = new Map<string, number>();
  private get cue() { return this.opts.profile === 'cue-direction'; }
  get settleAfterMs() { return this.opts.settleAfterMs ?? 600_000; }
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
  /**
   * Cue direction only: how a Not Confirmed operation stands now, by a strict look (see `absence`). 'absent' is
   * reported only once `settleAfterMs` (default 10 minutes) has passed since it became Not Confirmed or was last seen on
   * its way, which restarts the wait, and then only on the second of two absent looks at least `confirmAfterMs` apart. Amp was seen to list an accepted message about a minute late (O 2026-12-08); the
   * margin also covers a send that timed out but is processed late, whose bound is not known (I). A 'present' message
   * records the receipt.
   */
  async settle(id: string): Promise<'received' | 'queued' | 'absent' | 'too-soon'> {
    if (!this.cue || !this.transport.absence) throw Object.assign(new Error('Marking a direction as not sent is not available here'), {status:501});
    const op = await this.operation(id);
    if (op.state !== 'unconfirmed' || !op.recipient) throw Object.assign(new Error('Only a leg that is not confirmed can be checked this way'), {status:409});
    const found = await this.transport.absence(op.recipient, op.messageId);
    this.check();
    if (found !== 'absent') this.absentSince.delete(id);
    if (found === 'present') { this.journal.recordReceipt(id, op.recipient, op.messageId); return 'received'; }
    if (found === 'queued') { this.journal.seen(id); return 'queued'; }
    if (Date.now() - op.updated < this.settleAfterMs) return 'too-soon';
    // Two absent looks, at least `confirmAfterMs` (default 2 minutes) apart. A message that left the queue between two
    // looks is in no socket log, and Amp lists it about a minute late (O 2026-12-08): the second look finds it.
    // A first look older than 30 minutes no longer counts: the pair must bracket a recent stretch.
    const first = this.absentSince.get(id);
    if (first === undefined || Date.now() - first > 30 * 60_000) { this.absentSince.set(id, Date.now()); return 'too-soon'; }
    return Date.now() - first < (this.opts.confirmAfterMs ?? 120_000) ? 'too-soon' : 'absent';
  }
  /** Cue direction only: marks a Not Confirmed operation Not Sent, after a fresh strict look finds it absent. */
  async abandon(id: string) {
    const state = await this.settle(id);
    if (state === 'absent') this.journal.abandon(id);
    return { state, operation: await this.operation(id) };
  }
  async dispatch(id: string, beforeSend?: () => Promise<void>) {
    await this.operation(id);
    let running = this.pending.get(id);
    if (!running) {
      running = this.attempt(id, beforeSend);
      this.pending.set(id, running);
      void running.finally(() => this.pending.delete(id)).catch(() => {});
    }
    await running;
    return this.operation(id);
  }
  private async attempt(id: string, beforeSend?: () => Promise<void>) {
    await this.operation(id); this.check();
    // Cue guards dependencies by ask. The coordinator still serializes all uncertainty by recipient.
    const claimed = this.journal.claim(id, Date.now(), this.cue);
    if (beforeSend) {
      if (!claimed) throw unavailable();
      try { await beforeSend(); this.check(); }
      catch (error) {
        // A dialog discovered after claim has the same outcome as a dispatch-time refusal.
        if (!this.closed && error instanceof Error && 'code' in error && error.code === 'CHECK_DIALOG') {
          this.journal.unconfirmed(id);
          return;
        }
        if (!this.closed) this.journal.cancelBeforeSend(id);
        throw error;
      }
    }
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
