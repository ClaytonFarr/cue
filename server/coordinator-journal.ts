import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { messageId } from './amp/message-id.ts';
import { approvedCompanion } from './cue-upgrade.ts';

/** Internal only: callers must supply helper-verified identity, never browser owner/context fields. */
export type JournalScope = { ownerId: string; kind: 'personal'; helperId: string; base: string };
export type Reservation = { id: string; topic: string; recipient: string | null; text: string; source: { thread: string; message: string } | null };
type State = 'reserved' | 'dispatching' | 'received' | 'unconfirmed' | 'cancelled';
/** Internal only. Bind a Cue reservation to the decision the user saw, not just its recipient. */
export type CueBinding = { ask: string; evidence: string; predecessor: string | null; questionOnly: boolean };
export type ReservationBinding = CueBinding | { groupReview: string; claimHash: string };
export type Operation = { id: string; topic: string; recipient: string | null; messageId: string; state: State; payload: string | null; hash: string; created: number; updated: number;
  sentAt?: number | null; nextCheck?: number | null; absentAt?: number | null; notice?: 'pending' | 'dismissed' | null; notSent?: number; queued?: number; unattributed?: number };
const columns = 'id, topic, recipient, messageId, state, payload, hash, created, updated, sentAt, nextCheck, absentAt, notice, notSent, queued, unattributed';
const retention = 7 * 24 * 60 * 60 * 1000;
export function workerPromptHash(topic: string, recipient: string | null, text: string, previous?: string) {
  const source = recipient ? { thread: recipient, message: previous } : null;
  return crypto.createHash('sha256').update(JSON.stringify({ topic, recipient, text, source })).digest('hex');
}
const unavailable = () => new Error('Coordinator recovery storage is unavailable; sending is blocked');
const conflict = () => Object.assign(new Error('Coordinator operation conflicts with its durable reservation'), {status:409});
const threadId = (v: unknown): v is string => typeof v === 'string' && /^T-[\w-]+$/.test(v);

/** Text-only wire contract. Unknown fields (including attachments/authority) must not be discarded. */
export function reservation(value: unknown): Reservation {
  const input = value as Reservation;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['id','topic','recipient','text','source'].includes(k)) ||
      typeof input.id !== 'string' || !/^[\w-]{16,100}$/.test(input.id) || typeof input.topic !== 'string' || !/^[\w-]{16,100}$/.test(input.topic) ||
      (input.recipient !== null && !threadId(input.recipient)) || typeof input.text !== 'string' || !input.text.trim() || Buffer.byteLength(input.text) > 131072 ||
      (input.source !== null && (!input.source || typeof input.source !== 'object' || Array.isArray(input.source) || Object.keys(input.source).some(k => !['thread','message'].includes(k)) || !threadId(input.source.thread) || typeof input.source.message !== 'string' || !/^M-[\w-]+$/.test(input.source.message)))) throw Object.assign(conflict(), {status:400});
  return {id:input.id, topic:input.topic, recipient:input.recipient, text:input.text, source:input.source ? {...input.source} : null};
}

// Separate SQLite file: its OS lock lasts for the helper lifecycle, not one operation transaction.
// Kernel release on exit/SIGKILL needs neither PID guesses nor stale-file deletion.
type Lease = { db: Database.Database; users: number; recovered: Set<string> };
const owners = new Map<string, Lease>();
function own(directory: string): Lease {
  const existing = owners.get(directory);
  if (existing) { existing.users++; return existing; }
  const file = path.join(directory, 'coordinator-lifecycle-v1.sqlite');
  let db: Database.Database | undefined;
  try {
    try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); } catch (e: any) { if (e.code !== 'EEXIST') throw e; }
    fs.chmodSync(file, 0o600);
    db = new Database(file, { timeout: 0 });
    db.pragma('journal_mode = DELETE');
    db.exec('BEGIN EXCLUSIVE');
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw unavailable();
    const lease = { db, users: 1, recovered: new Set<string>() };
    owners.set(directory, lease);
    return lease;
  } catch { db?.close(); throw unavailable(); }
}
function release(directory: string, lease: Lease) {
  if (--lease.users === 0) { lease.db.close(); owners.delete(directory); }
}

/** Durable storage only. Network authorization and effect boundaries belong to CoordinatorOperations. */
export class CoordinatorJournal {
  private db: Database.Database;
  private scope: string;
  private lease: Lease;
  private directory: string;
  private closed = false;
  readonly generation: string;
  readonly ownerId: string;
  constructor(directory: string, scope: JournalScope) {
    this.ownerId = scope.ownerId;
    if (!/^user_[A-Za-z0-9]+$/.test(scope.ownerId) || scope.kind !== 'personal' || !scope.helperId || !/^\/.*\/$|^\/$/.test(scope.base)) throw unavailable();
    this.scope = JSON.stringify([scope.ownerId, scope.kind, scope.helperId, scope.base]);
    const file = path.join(directory, 'coordinator-operations-v1.sqlite');
    const manifest = path.join(directory, 'coordinator-operations-v1.json');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    this.directory = fs.realpathSync(directory);
    this.lease = own(this.directory);
    const fresh = !fs.existsSync(file) && !fs.existsSync(manifest);
    let db: Database.Database | undefined;
    try {
      if (fresh) fs.closeSync(fs.openSync(file, 'wx', 0o600));
      else if (!fs.existsSync(file) || !fs.existsSync(manifest)) throw unavailable();
      fs.chmodSync(file, 0o600);
      db = new Database(file, { fileMustExist: true });
      db.pragma('busy_timeout = 5000');
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = FULL');
      if (db.pragma('quick_check', { simple: true }) !== 'ok') throw unavailable();
      if (fresh) {
        const generation = crypto.randomUUID();
        db.transaction(() => {
          db!.exec(`
            CREATE TABLE identity (schema INTEGER NOT NULL, generation TEXT NOT NULL);
            CREATE TABLE boundaries (scope TEXT PRIMARY KEY);
            CREATE TABLE topics (scope TEXT NOT NULL, topic TEXT NOT NULL, recipient TEXT, creator TEXT, PRIMARY KEY(scope, topic));
            CREATE TABLE operations (
              scope TEXT NOT NULL, id TEXT NOT NULL, topic TEXT NOT NULL, recipient TEXT,
              messageId TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('reserved','dispatching','received','unconfirmed','cancelled')),
              payload TEXT, hash TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
              PRIMARY KEY(scope, id), UNIQUE(scope, messageId)
            );
          `);
          db!.prepare('INSERT INTO identity VALUES (1, ?)').run(generation);
        }).immediate();
        const fd = fs.openSync(manifest, 'wx', 0o600);
        try { fs.writeFileSync(fd, JSON.stringify({ schema: 1, generation })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        const dir = fs.openSync(directory, 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      }
      const identity = db.prepare('SELECT schema, generation FROM identity').get() as { schema: number; generation: string } | undefined;
      const recorded = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (!identity || ![1, 2, 3].includes(identity.schema) || recorded.schema !== 1 || identity.generation !== recorded.generation || !/^[0-9a-f-]{36}$/.test(identity.generation)) throw unavailable();
      // Older helpers cannot reopen schema 3. Require an offline operator to select
      // the exact backed-up journal, never upgrade on an ordinary app launch.
      if (!fresh && identity.schema < 3 && process.env.CUE_UPGRADE_JOURNAL !== identity.generation) throw unavailable();
      if (!fresh && identity.schema < 3 && path.basename(this.directory) === 'cue-directions' && !approvedCompanion(this.directory, 'record')) throw unavailable();
      // Keep the generation fixed and upgrade both versions atomically under the lifecycle lock.
      if (identity.schema < 3) db.transaction(() => {
        if (identity.schema === 1) db!.exec(`
          ALTER TABLE operations ADD COLUMN sentAt INTEGER;
          ALTER TABLE operations ADD COLUMN nextCheck INTEGER;
          ALTER TABLE operations ADD COLUMN absentAt INTEGER;
          ALTER TABLE operations ADD COLUMN notice TEXT;
          ALTER TABLE operations ADD COLUMN notSent INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE operations ADD COLUMN queued INTEGER NOT NULL DEFAULT 0;
          UPDATE operations SET sentAt = updated, nextCheck = updated + 5000 WHERE state IN ('dispatching','unconfirmed');
        `);
        db!.exec(`ALTER TABLE operations ADD COLUMN unattributed INTEGER NOT NULL DEFAULT 0;
          UPDATE identity SET schema = 3;`);
      }).immediate();
      this.generation = identity.generation;
      for (const name of [manifest, `${file}-wal`, `${file}-shm`]) if (fs.existsSync(name)) fs.chmodSync(name, 0o600);
      this.db = db;
      // Only the exclusive lifecycle owner's first open of this scope may recover interruption.
      if (!this.lease.recovered.has(this.scope)) {
        db.prepare("UPDATE operations SET state = 'unconfirmed', updated = ? WHERE scope = ? AND state = 'dispatching'").run(Date.now(), this.scope);
        // Include earlier helpers' unconfirmed starts, even after payload expiry.
        this.warnUnknownStart();
        // Group approval lives only for the reviewing turn. Never resume its
        // unclaimed legs after restart, even if access has since returned.
        db.prepare(`UPDATE operations SET state = 'cancelled', updated = ? WHERE scope = ? AND state = 'reserved'
          AND (json_extract(payload, '$.binding.groupReview') IS NOT NULL OR
            (topic = id AND recipient IS NOT NULL AND id GLOB 'group-????????-????-????-????-????????????-[0-9]*'
             AND payload IS NOT NULL AND json_extract(payload, '$.source') IS NULL AND json_extract(payload, '$.binding') IS NULL))`).run(Date.now(), this.scope);
        this.lease.recovered.add(this.scope);
      }
    } catch { db?.close(); release(this.directory, this.lease); throw unavailable(); }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } finally { release(this.directory, this.lease); }
  }
  get boundaryAcknowledged() { return Boolean(this.db.prepare('SELECT 1 FROM boundaries WHERE scope = ?').get(this.scope)); }
  /** Explicit new-store acknowledgment allows unrelated work, never replays or clears an uncertain operation. */
  acknowledgeBoundary() { this.db.prepare('INSERT OR IGNORE INTO boundaries VALUES (?)').run(this.scope); }
  get(id: string): Operation | null {
    return this.db.prepare(`SELECT ${columns} FROM operations WHERE scope = ? AND id = ?`).get(this.scope, id) as Operation | undefined ?? null;
  }
  claimedDirection(recipient: string, message: string) {
    // Only the socket direction path reserves its own random protocol ID before dispatch.
    return this.db.prepare(`SELECT id, state FROM operations WHERE scope = ? AND recipient = ? AND messageId = ?
      AND sentAt IS NOT NULL AND id NOT GLOB 'cli-*' AND (state IN ('dispatching','unconfirmed','received') OR notSent = 1)`)
      .get(this.scope, recipient, message) as Pick<Operation, 'id' | 'state'> | undefined;
  }
  /** A bound CLI ID can disprove absence without proving who sent the message. */
  observeMovement(recipient: string, message: string) {
    if (!/^M-[\w-]+$/.test(message)) return false;
    const op = this.db.prepare(`SELECT id FROM operations WHERE scope = ? AND recipient = ? AND messageId = ?
      AND sentAt IS NOT NULL AND (state IN ('dispatching','unconfirmed') OR notSent = 1)`)
      .get(this.scope, recipient, message) as { id: string } | undefined;
    if (!op) return false;
    this.unconfirmed(op.id);
    this.observe(op.id, 'queued', false);
    return true;
  }
  list(): Operation[] {
    return this.db.prepare(`SELECT ${columns} FROM operations WHERE scope = ? ORDER BY created, id`).all(this.scope) as Operation[];
  }
  due(thread?: string, now = Date.now()) {
    // A helper timer must not load every retained payload (or publish it to callers).
    const where = thread ? "recipient = ? AND (state IN ('dispatching','unconfirmed') OR notSent = 1)" : 'recipient IS NOT NULL AND nextCheck <= ?';
    return this.db.prepare(`SELECT id, recipient FROM operations WHERE scope = ? AND ${where} ORDER BY created, id`)
      .all(this.scope, thread || now) as { id: string; recipient: string }[];
  }
  hasDependent(id: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM operations WHERE scope = ? AND state = 'reserved'
      AND json_extract(payload, '$.binding.predecessor') = ? LIMIT 1`).get(this.scope, id));
  }
  topicRecipient(topic: string): string | null {
    return (this.db.prepare('SELECT recipient FROM topics WHERE scope = ? AND topic = ?').get(this.scope, topic) as {recipient:string | null} | undefined)?.recipient ?? null;
  }

  reserve(input: Reservation, now = Date.now(), binding?: ReservationBinding, cli = false): Operation {
    reservation(input);
    const payload = JSON.stringify({ topic: input.topic, recipient: input.recipient, text: input.text, source: input.source ? { thread: input.source.thread, message: input.source.message } : null, binding });
    const hash = crypto.createHash('sha256').update(payload).digest('hex');
    return this.db.transaction(() => {
      const old = this.get(input.id);
      if (old) { if (old.hash !== hash) throw conflict(); return old; }
      const topic = this.db.prepare('SELECT recipient, creator FROM topics WHERE scope = ? AND topic = ?').get(this.scope, input.topic) as { recipient: string | null; creator: string | null } | undefined;
      if (topic && input.recipient !== null && topic.recipient !== input.recipient) throw conflict();
      if (!topic) this.db.prepare('INSERT INTO topics VALUES (?, ?, ?, ?)').run(this.scope, input.topic, input.recipient, input.recipient === null ? input.id : null);
      else if (topic.recipient === null && topic.creator === null) this.db.prepare('UPDATE topics SET creator = ? WHERE scope = ? AND topic = ?').run(input.id, this.scope, input.topic);
      // CLI chooses the protocol ID. Never use a locally generated one as proof or to infer absence.
      this.db.prepare("INSERT INTO operations (scope,id,topic,recipient,messageId,state,payload,hash,created,updated) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?)").run(this.scope, input.id, input.topic, topic?.recipient ?? input.recipient, cli ? `pending:${input.id}` : messageId(), payload, hash, now, now);
      return this.get(input.id)!;
    }).immediate();
  }

  /** The one winning caller may attempt the effect. All other callers inspect the original row. */
  claim(id: string, now = Date.now(), groupKey?: string): Operation | null {
    return this.db.transaction(() => {
      if (!this.boundaryAcknowledged) throw unavailable();
      const op = this.get(id);
      if (!op || op.state !== 'reserved' || op.payload === null || op.created <= now - retention) return null;
      const topic = this.db.prepare('SELECT recipient, creator FROM topics WHERE scope = ? AND topic = ?').get(this.scope, op.topic) as { recipient: string | null; creator: string | null };
      if (topic.recipient === null && topic.creator !== id) return null;
      const { binding, source }: { binding?: ReservationBinding; source: Reservation['source'] } = JSON.parse(op.payload);
      if (binding && 'groupReview' in binding) {
        if (!groupKey || crypto.createHash('sha256').update(groupKey).digest('hex') !== binding.claimHash) return null;
        // Check the entire review before each effect. A different recipient order
        // must not let an earlier leg through before we notice a duplicate.
        const overlap = this.db.prepare(`SELECT 1 FROM operations leg JOIN operations prior
          ON prior.scope = leg.scope AND prior.recipient = leg.recipient
          WHERE leg.scope = ? AND json_extract(leg.payload, '$.binding.groupReview') = ?
          AND prior.state IN ('dispatching','unconfirmed') AND (prior.id GLOB 'cli-*' OR prior.topic = leg.topic OR
            (prior.topic = prior.id AND prior.id GLOB 'group-????????-????-????-????-????????????-[0-9]*'
             AND json_extract(prior.payload, '$.source') IS NULL AND json_extract(prior.payload, '$.binding') IS NULL
             AND (prior.payload IS NULL OR json_extract(prior.payload, '$.text') = json_extract(leg.payload, '$.text')))) LIMIT 1`)
          .get(this.scope, binding.groupReview);
        if (overlap) return null;
      } else if (groupKey !== undefined || (!binding && !source && op.topic === id && op.recipient && /^group-[\da-f-]{36}-\d+$/.test(id))) return null;
      else if (binding?.predecessor) {
        const previous = this.get(binding.predecessor);
        if (previous?.state !== 'received' || previous.recipient !== topic.recipient) return null;
      }
      // A standalone message gets a new topic on every review. Don't let another
      // review or a direction switch routes around an uncertain CLI attempt.
      const blocked = this.db.prepare(`SELECT 1 FROM operations WHERE scope = ? AND state IN ('dispatching','unconfirmed') AND
        (topic = ? OR (? IS NULL AND recipient IS NULL) OR
         (recipient = ? AND (id GLOB 'cli-*' OR ? GLOB 'cli-*'))) LIMIT 1`).get(this.scope, op.topic, topic.recipient, topic.recipient, id);
      if (blocked) return null;
      const result = this.db.prepare("UPDATE operations SET state = 'dispatching', recipient = ?, updated = ?, sentAt = ?, nextCheck = ? WHERE scope = ? AND id = ? AND state = 'reserved'").run(topic.recipient, now, now, now + 5000, this.scope, id);
      return result.changes === 1 ? this.get(id) : null;
    }).immediate();
  }

  /** Persist creation identity before the first actor message. An unknown creation stays blocked if this is lost. */
  bindRecipient(id: string, recipient: string, opening?: string) {
    if (!threadId(recipient)) throw conflict();
    this.db.transaction(() => {
      const op = this.get(id);
      if (!op || op.state !== 'dispatching' || (op.recipient !== null && op.recipient !== recipient)) throw conflict();
      const topic = this.db.prepare('SELECT recipient, creator FROM topics WHERE scope = ? AND topic = ?').get(this.scope, op.topic) as { recipient: string | null; creator: string | null };
      if (topic.recipient !== null ? topic.recipient !== recipient : topic.creator !== id) throw conflict();
      this.db.prepare('UPDATE topics SET recipient = ?, creator = NULL WHERE scope = ? AND topic = ?').run(recipient, this.scope, op.topic);
      this.db.prepare('UPDATE operations SET recipient = ?, updated = ? WHERE scope = ? AND id = ?').run(recipient, Date.now(), this.scope, id);
      if (opening !== undefined) this.bindCliMessage(id, recipient, opening);
    }).immediate();
  }

  bindCliMessage(id: string, recipient: string, message: string) {
    if (!/^M-[\w-]+$/.test(message) || !this.db.prepare(`UPDATE operations SET messageId = ? WHERE scope = ? AND id = ? AND recipient = ?
      AND state IN ('dispatching','unconfirmed') AND messageId = ? AND NOT EXISTS
      (SELECT 1 FROM operations WHERE scope = ? AND recipient = ? AND messageId = ?)`)
      .run(message, this.scope, id, recipient, `pending:${id}`, this.scope, recipient, message).changes) throw conflict();
  }

  /** Caller must have an exact verified actor receipt/reconciliation, not a matching title/body or missing row. */
  recordReceipt(id: string, recipient: string, actorMessageId: string, now = Date.now()) {
    const op = this.get(id);
    if (!op || op.recipient !== recipient || op.messageId !== actorMessageId) throw conflict();
    return this.db.prepare(`UPDATE operations SET state = 'received', updated = ?, nextCheck = NULL, notice = NULL, queued = 0, notSent = 0, unattributed = 0
      WHERE scope = ? AND id = ? AND (state IN ('dispatching','unconfirmed') OR notSent = 1)`).run(now, this.scope, id).changes === 1;
  }
  cancel(id: string, now = Date.now()) {
    return this.db.transaction(() => {
      const result = this.db.prepare("UPDATE operations SET state = 'cancelled', updated = ? WHERE scope = ? AND id = ? AND state = 'reserved'").run(now, this.scope, id);
      if (result.changes) this.db.prepare(`UPDATE topics SET creator = (SELECT id FROM operations WHERE scope = ? AND topic = topics.topic AND state = 'reserved' ORDER BY created, id LIMIT 1)
        WHERE scope = ? AND recipient IS NULL AND creator = ?`).run(this.scope, this.scope, id);
      return result.changes === 1;
    }).immediate();
  }
  /** One durable warning per operation, including across a transition from overdue to Not Sent. */
  dismiss(id: string) {
    this.db.prepare("UPDATE operations SET notice = 'dismissed' WHERE scope = ? AND id = ? AND notice = 'pending'").run(this.scope, id);
  }
  /** Record only observations, never permission to repeat a write. An incomplete read can advance
   * the clock but never counts as evidence of absence. Movement invalidates even a prior Not Sent. */
  observe(id: string, look: 'queued' | 'absent' | 'incomplete' | 'unattributed', finalize: boolean, margin = 600_000, gap = 120_000, now = Date.now()) {
    return this.db.transaction(() => {
      const op = this.get(id);
      if (op?.state === 'received') return 'received' as const;
      if (!op || (!op.notSent && op.state !== 'unconfirmed') || !op.recipient) throw conflict();
      const moving = look === 'queued';
      // A matching row without an author breaks silence but cannot prove ownership.
      const sighting = moving || look === 'unattributed';
      if (op.notSent && !sighting) return 'absent' as const;
      const updated = sighting ? now : op.updated;
      const due = updated + margin;
      let first = sighting ? null : op.absentAt ?? null;
      let absent = false;
      if (look === 'absent' && now >= due) {
        if (first === null || now - first > 1_800_000) first = now;
        else if (now - first >= gap) absent = true;
      }
      const done = finalize && absent;
      const sent = op.sentAt ?? op.updated;
      const next = now < sent + 5000 ? sent + 5000 : now < sent + 20000 ? sent + 20000 :
        now < due ? due : first !== null && first + gap > now ? first + gap : now + 120_000;
      const overdue = look === 'unattributed' ? now >= sent + margin : now >= due && !moving;
      const notice = op.notice === 'dismissed' ? 'dismissed' : overdue ? 'pending' : null;
      this.db.prepare(`UPDATE operations SET state = ?, notSent = ?, updated = ?, absentAt = ?, nextCheck = ?, notice = ?, queued = ?, unattributed = ?
        WHERE scope = ? AND id = ?`).run(done ? 'cancelled' : 'unconfirmed', Number(done), updated, first, done ? null : next,
          notice, look === 'incomplete' ? op.queued : Number(moving), Number(look === 'unattributed'), this.scope, id);
      return moving ? 'queued' as const : absent ? 'absent' as const : 'too-soon' as const;
    }).immediate();
  }
  // No returned thread means no history to poll. Warn immediately rather than
  // waiting for an observation that can't happen. Never rearm a dismissal.
  private warnUnknownStart() {
    this.db.prepare(`UPDATE operations SET notice = COALESCE(notice, 'pending'), nextCheck = NULL
      WHERE scope = ? AND state = 'unconfirmed' AND recipient IS NULL AND id GLOB 'cli-*-start'
      AND (notice IS NULL OR nextCheck IS NOT NULL)`).run(this.scope);
  }
  unconfirmed(id: string, now = Date.now()) {
    const changed = this.db.prepare("UPDATE operations SET state = 'unconfirmed', updated = ? WHERE scope = ? AND id = ? AND state = 'dispatching'").run(now, this.scope, id).changes === 1;
    if (changed && id.startsWith('cli-') && id.endsWith('-start')) this.warnUnknownStart();
    return changed;
  }
  expire(now = Date.now()) {
    return this.db.prepare('UPDATE operations SET payload = NULL WHERE scope = ? AND payload IS NOT NULL AND created <= ?').run(this.scope, now - retention).changes;
  }
}
