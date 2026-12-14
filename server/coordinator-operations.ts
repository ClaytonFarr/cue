import { CoordinatorJournal, reservation, workerPromptHash, type ReservationBinding, type Operation, type Reservation } from './coordinator-journal.ts';
import type { OwnWords } from './amp/history.ts';

/** Classify the history row. A missing author needs separate journal evidence. */
export function cueMessageMatch(message: any, owner: string, id: string, text: string) {
  const blocks = message?.content;
  const meta = message?.meta;
  if (message?.role !== 'user' || (message.protocolMessageID ?? message.messageId) !== id ||
      (message.messageId != null && message.messageId !== id && !Number.isSafeInteger(message.messageId)) ||
      meta?.fromToolUseID || meta?.fromExecutorThreadID || meta?.fromAutomation || meta?.automationType != null || meta?.fromSubagentToolUseID ||
      meta?.fromPuck || meta?.generatedByPlugin || !Array.isArray(blocks) || blocks.length !== 1 ||
      blocks[0]?.type !== 'text' || blocks[0].hidden || blocks[0].text !== text) return null;
  if (meta?.fromUserID === owner) return 'present';
  return meta?.fromUserID === undefined ? 'unattributed' : null;
}

/** The helper supplies current authority; neither the payload nor a journal row grants access. */
export type OperationAccess = {
  check(): void;
  recipient(id: string): Promise<boolean>;
  source(source: NonNullable<Reservation['source']>): Promise<boolean>;
};
type SavedText = string | (() => string | undefined);
type Readiness = (op: Operation) => Promise<boolean | { groupKey: string }>;
export type OperationTransport = {
  create(): Promise<string>;
  opening?(recipient: string, text: string): Promise<string>;
  send(recipient: string, messageId: string, text: string): Promise<void>;
  /** Only true verifies owner, destination, message ID and exact content. */
  receipt(recipient: string, messageId: string, text: string): Promise<boolean | 'unattributed'>;
  /**
   * Only 'present' proves ownership. An unattributed match rules out absence.
   * Incomplete reads throw. Only Cue direction provides this check.
   */
  absence?(recipient: string, messageId: string, text: string): Promise<'present' | 'unattributed' | 'queued' | 'absent'>;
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
   * - Claimed and terminal operations are returned without a recipient check and without their payload.
   *   None can be sent again (unconfirmed is only reconciled, which reads a receipt). Re-checking them made every
   *   discovery re-read every finished leg's source for seven days, which Amp's per-thread read limit refuses, and let
   *   one archived or deleted recipient fail all discovery (O 2026-12-08).
   * - A reserved operation whose check fails for any reason but the scope is returned with `unavailable` instead of failing discovery. It is never
   *   dispatched (dispatch still checks), and it can be cancelled, which adds no effect.
   * - A bound recipient is not checked again after the claim: it was checked just before, and a failure there could
   *   only leave the leg unconfirmed with nothing sent.
   */
  constructor(private journal: CoordinatorJournal, private access: OperationAccess, private transport: OperationTransport, private opts: { profile?: 'coordinator' | 'cue-direction'; settleAfterMs?: number; confirmAfterMs?: number } = {}) {}
  private checking = new Map<string, Promise<'received' | 'queued' | 'absent' | 'too-soon'>>();
  private get cue() { return this.opts.profile === 'cue-direction'; }
  belongsTo(ownerId: string) { this.check(); return this.cue && this.journal.ownerId === ownerId; }
  // Snapshot after reading history: another window can claim a send during that read.
  // A possible match excludes evidence. It never binds an ID or proves delivery.
  outsideAnswers<T extends OwnWords & { thread: string }>(words: T[]) {
    this.check();
    this.journal.expire();
    const rows = this.journal.list();
    const ids = new Set(rows.map(o => o.messageId));
    const pending = rows.filter(o => o.sentAt != null && o.messageId === `pending:${o.id}`)
      .map(o => ({ ...o, text: o.payload && JSON.parse(o.payload).text.trim() }));
    return words.filter(w => !ids.has(w.message) && !pending.some(o => {
      if (w.at < o.sentAt! - 60_000 || (o.recipient && o.recipient !== w.thread)) return false;
      const start = o.id.endsWith('-start');
      if (start && !w.first) return false;
      if (o.text) return o.text === w.text.trim();
      return o.hash === workerPromptHash(o.topic, start ? null : w.thread, w.text, w.previous);
    }));
  }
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
    if (this.cue && op.state !== 'reserved') return { ...op, payload: null };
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
  async reserve(value: unknown, generation = this.journal.generation, binding?: ReservationBinding) {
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
    const op = this.journal.reserve(input, Date.now(), binding);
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
  async reconcile(id: string, savedText?: string) {
    const op = await this.operation(id);
    // The CLI never received our operation ID. Without a returned destination
    // there is no authoritative read, even with an exact copy of the words.
    if (!op.recipient) return op;
    if (op.state === 'unconfirmed' || op.notSent) {
      if (this.cue && id.startsWith('cli-')) {
        await this.settle(id, savedText);
        return this.operation(id);
      }
      if (this.cue && !await this.access.recipient(op.recipient)) throw missing();
      const text = this.words(id, savedText);
      const found = await this.transport.receipt(op.recipient, op.messageId, text);
      this.check();
      if (found === true) this.journal.recordReceipt(id, op.recipient, op.messageId);
      else if (found === 'unattributed' || op.unattributed) this.journal.observe(id, found || 'incomplete', false);
    }
    return this.operation(id);
  }
  private words(id: string, saved?: SavedText): string {
    this.check();
    this.journal.expire();
    const payload = this.journal.get(id)?.payload;
    // After seven days Cue still has the immutable words linked by operation ID.
    if (payload) return JSON.parse(payload).text;
    const linked = typeof saved === 'function' ? saved() : saved;
    if (!linked) throw missing();
    return linked;
  }
  dismiss(id: string) { this.check(); this.journal.dismiss(id); }
  claimedDirection(recipient: string, message: string) {
    this.check();
    return this.cue ? this.journal.claimedDirection(recipient, message) : undefined;
  }
  /** Inspect a known direction without reauthorizing every unrelated reservation. */
  delivery(id: string, destination: string) {
    this.check();
    const op = this.journal.get(id);
    return this.cue && op?.recipient === destination ? { state: op.state, notSent: op.notSent } : undefined;
  }
  /** Cheap local timer gate. No discovery, authorization reads or upstream traffic on idle ticks. */
  due(thread?: string) {
    this.check();
    return this.journal.due(thread);
  }
  hasDependent(id: string) { this.check(); return this.journal.hasDependent(id); }
  async settle(id: string, savedText?: SavedText, finalize = false) {
    this.check();
    const running = this.checking.get(id);
    if (running) return running;
    const run = this.look(id, savedText, finalize);
    this.checking.set(id, run);
    try { return await run; } finally { this.checking.delete(id); }
  }
  private async look(id: string, savedText: SavedText | undefined, finalize: boolean) {
    if (!this.cue) throw Object.assign(new Error('Direction recovery unavailable'), {status:501});
    const op = this.journal.get(id);
    if (!op?.recipient || (op.state !== 'unconfirmed' && op.state !== 'dispatching' && !op.notSent)) throw unavailable();
    const observe = (look: 'queued' | 'absent' | 'incomplete' | 'unattributed') => {
      this.check();
      this.journal.unconfirmed(id);
      return this.journal.observe(id, look, finalize, this.opts.settleAfterMs, this.opts.confirmAfterMs);
    };
    try {
      const pending = op.messageId === `pending:${id}`;
      if (id.startsWith('cli-') && id.endsWith('-start')) {
        // A returned ID pins the opening; a later identical turn cannot prove it.
        if (!this.transport.opening) return observe('incomplete');
        const message = await this.transport.opening(op.recipient, this.words(id, savedText));
        this.check();
        if (pending) {
          this.journal.bindCliMessage(id, op.recipient, message);
          op.messageId = message;
        } else if (message !== op.messageId) return observe('incomplete');
      } else if (pending) return observe('incomplete'); // Never recover a continuation by words.
      if (!await this.access.recipient(op.recipient)) throw missing();
      const text = this.words(id, savedText);
      this.check();
      const found = this.transport.absence ? await this.transport.absence(op.recipient, op.messageId, text) :
        await this.transport.receipt(op.recipient, op.messageId, text);
      this.check();
      if (found === 'present' || found === true) {
        this.journal.recordReceipt(id, op.recipient, op.messageId);
        return 'received' as const;
      }
      return observe(found === false ? 'incomplete' : found);
    } catch (error) {
      observe('incomplete');
      throw error;
    }
  }
  async abandon(id: string, savedText?: string) {
    const state = await this.settle(id, savedText, true);
    return { state, operation: await this.operation(id) };
  }
  async dispatch(id: string, ready?: Readiness) {
    await this.operation(id);
    let running = this.pending.get(id);
    if (!running) {
      running = this.attempt(id, ready);
      this.pending.set(id, running);
      void running.finally(() => this.pending.delete(id)).catch(() => {});
    }
    await running;
    return this.operation(id);
  }
  private async attempt(id: string, ready?: Readiness) {
    const op = await this.operation(id);
    // A CLI reservation can only be claimed by the original worker confirmation.
    if (op.state !== 'reserved' || op.messageId === `pending:${id}`) return;
    const checked = ready ? await ready(op) : true;
    if (!checked) return;
    this.check();
    const claimed = this.journal.claim(id, Date.now(), checked === true ? undefined : checked.groupKey);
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
      const found = await this.transport.receipt(recipient, claimed.messageId, payload.text);
      this.check();
      if (found === true) this.journal.recordReceipt(id, recipient, claimed.messageId);
      else {
        this.journal.unconfirmed(id);
        if (found === 'unattributed') this.journal.observe(id, found, false);
      }
    } catch {
      // Any failure beyond the claim can conceal an effect. Never put it back into reserved.
      if (!this.closed) this.journal.unconfirmed(id);
      this.check();
    }
  }
}
