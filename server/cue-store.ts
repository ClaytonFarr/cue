import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { JournalScope } from './coordinator-journal.ts';

/** Cue's local knowledge, not Amp state or authority to send. Sources must be verified by the service before writing. */
export type CueSource = { thread: string; message: string; hash: string };
export type CueSubject = { id: string; title: string; project: { id: string | null; name: string } | null };
/** `show`: one block of the report, copied as written, that the ask shows (code, a list, a table or an image). */
export type CueAskContent = { question: string; summary: string; blocking: string | null; dueAt: number | null; sources: CueSource[]; show?: string };
export type CueAsk = CueAskContent & { id: string; subject: string; state: 'open' | 'parked' | 'resolved'; returnAt: number | null; openedAt: number; updatedAt: number; outcome: string | null; pending: CueAskContent | null };
export type CuePriority = { id: string; text: string; origin: 'user' | 'assumed'; projects: string[]; expiresAt: number | null; retiredAt: number | null };
export type CueVisit = { id: string; subject: string; thread: string | null; prior: string[]; createdAt: number };
/** What the person wrote and the immutable text per destination. Delivery state lives only in the operation journal. */
export type CueLeg = { operation: string; destination: string; text: string };
/** `question` is the ask's question when the direction was given (null for directions saved before it was kept). */
export type CueDirection = { id: string; ask: string; question: string | null; text: string; legs: CueLeg[]; corrects: string | null; createdAt: number; intent?: 'answer' | 'ask-worker' };
export type CueRecord = { revision: number; subjects: CueSubject[]; asks: CueAsk[]; priorities: CuePriority[]; visits: CueVisit[]; directions: CueDirection[] };
export type CueChange =
  | { kind: 'subject'; subject: CueSubject }
  | { kind: 'ask'; id: string; subject: string; content: CueAskContent }
  | { kind: 'review'; id: string }
  | { kind: 'park'; id: string; until: number | null }
  | { kind: 'resume'; id: string }
  | { kind: 'resolve'; id: string; outcome: string }
  /** Server only: the work moved on without Cue (archived, gone, or answered in the work). Clears unreviewed evidence. */
  | { kind: 'settle'; id: string; outcome: string }
  | { kind: 'priority'; priority: Omit<CuePriority, 'retiredAt'> }
  | { kind: 'retire-priority'; id: string }
  | { kind: 'visit'; id: string; subject: string }
  | { kind: 'bind-visit'; id: string; thread: string }
  | { kind: 'direction'; direction: Omit<CueDirection, 'createdAt'> };

const fail = (status: number, text: string): never => { throw Object.assign(new Error(text), { status }); };
const unavailable = (): never => fail(503, 'Cue storage is unavailable; the saved record has not been reset');
const invalid = (): never => fail(400, 'Invalid Cue record or change');
const object = (value: unknown, keys: string[]): value is Record<string, any> => Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && Object.keys(value).every(k => keys.includes(k)));
const text = (v: unknown, max = 4000): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const id = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,100}$/.test(v);
const time = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const thread = (v: unknown): v is string => typeof v === 'string' && /^T-[\w-]+$/.test(v);
function content(v: unknown): v is CueAskContent {
  return object(v, ['question', 'summary', 'blocking', 'dueAt', 'sources', ...(v && typeof v === 'object' && 'show' in v ? ['show'] : [])]) && ((v as any).show === undefined || text((v as any).show, 8000)) && text(v.question) && text(v.summary, 16000) &&
    (v.blocking === null || text(v.blocking)) && (v.dueAt === null || time(v.dueAt)) && Array.isArray(v.sources) && v.sources.length > 0 && v.sources.length <= 32 && v.sources.every((s: unknown) =>
      object(s, ['thread', 'message', 'hash']) && thread(s.thread) && typeof s.message === 'string' && /^M-[\w-]+$/.test(s.message) && typeof s.hash === 'string' && /^[a-f0-9]{64}$/.test(s.hash));
}
const contentKey = (c: CueAskContent) => JSON.stringify([c.question, c.summary, c.blocking, c.dueAt, c.show ?? null, c.sources.map(s => JSON.stringify([s.thread, s.message, s.hash])).sort()]);
function subject(v: unknown): v is CueSubject {
  return object(v, ['id', 'title', 'project']) && id(v.id) && text(v.title, 300) && (v.project === null ||
    (object(v.project, ['id', 'name']) && (v.project.id === null || id(v.project.id)) && text(v.project.name, 300)));
}
function priority(v: unknown): v is Omit<CuePriority, 'retiredAt'> {
  return object(v, ['id', 'text', 'origin', 'projects', 'expiresAt']) && id(v.id) && text(v.text) && ['user', 'assumed'].includes(v.origin) &&
    Array.isArray(v.projects) && v.projects.length <= 100 && v.projects.every(id) && new Set(v.projects).size === v.projects.length && (v.expiresAt === null || time(v.expiresAt));
}
function direction(v: unknown): v is Omit<CueDirection, 'createdAt'> {
  return object(v, ['id', 'ask', 'question', 'text', 'legs', 'corrects', ...(v && typeof v === 'object' && 'intent' in v ? ['intent'] : [])]) &&
    (!('intent' in v) || v.intent === 'answer' || v.intent === 'ask-worker') && id(v.id) && id(v.ask) && (v.question === null || text(v.question)) && text(v.text, 16000) && (v.corrects === null || id(v.corrects)) &&
    Array.isArray(v.legs) && v.legs.length > 0 && v.legs.length <= 8 && v.legs.every((l: unknown) => object(l, ['operation', 'destination', 'text']) && id(l.operation) && thread(l.destination) && text(l.text, 16000)) &&
    new Set(v.legs.map((l: CueLeg) => l.operation)).size === v.legs.length && new Set(v.legs.map((l: CueLeg) => l.destination)).size === v.legs.length;
}
/** Exact shapes keep browser-supplied owner, authority, receipt and delivery fields out of the record. */
export function cueChange(v: unknown): CueChange {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid();
  const b = v as Record<string, any>;
  switch (b.kind) {
    case 'subject': if (object(b, ['kind', 'subject']) && subject(b.subject)) return b as CueChange; break;
    case 'ask': if (object(b, ['kind', 'id', 'subject', 'content']) && id(b.id) && id(b.subject) && content(b.content)) return b as CueChange; break;
    case 'review': case 'resume': case 'retire-priority': if (object(b, ['kind', 'id']) && id(b.id)) return b as CueChange; break;
    case 'park': if (object(b, ['kind', 'id', 'until']) && id(b.id) && (b.until === null || time(b.until))) return b as CueChange; break;
    case 'resolve': case 'settle': if (object(b, ['kind', 'id', 'outcome']) && id(b.id) && text(b.outcome, 16000)) return b as CueChange; break;
    case 'priority': if (object(b, ['kind', 'priority']) && priority(b.priority)) return b as CueChange; break;
    case 'visit': if (object(b, ['kind', 'id', 'subject']) && id(b.id) && id(b.subject)) return b as CueChange; break;
    case 'bind-visit': if (object(b, ['kind', 'id', 'thread']) && id(b.id) && thread(b.thread)) return b as CueChange; break;
    case 'direction': if (object(b, ['kind', 'direction']) && direction(b.direction)) return b as CueChange; break;
  }
  return invalid();
}

/** Durable scoped record with optimistic concurrency. No account imports, model calls or effect transport. */
export class CueStore {
  private db: Database.Database;
  private scope: string;
  private profile: string;
  readonly generation: string;
  constructor(directory: string, scope: JournalScope) {
    if (!/^user_[A-Za-z0-9]+$/.test(scope.ownerId) || scope.kind !== 'personal' || !text(scope.helperId) || !/^\/.*\/$|^\/$/.test(scope.base)) unavailable();
    this.scope = JSON.stringify([scope.ownerId, scope.kind, scope.helperId, scope.base]);
    let db: Database.Database | undefined;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
      const file = path.join(directory, 'cue-record-v1.sqlite');
      const manifest = path.join(directory, 'cue-record-v1.json');
      const fresh = !fs.existsSync(file) && !fs.existsSync(manifest);
      if (fresh) fs.closeSync(fs.openSync(file, 'wx', 0o600));
      else if (!fs.existsSync(file) || !fs.existsSync(manifest)) unavailable();
      fs.chmodSync(file, 0o600);
      db = new Database(file, { fileMustExist: true });
      db.pragma('busy_timeout = 5000');
      db.pragma('journal_mode = DELETE');
      db.pragma('synchronous = FULL');
      if (db.pragma('quick_check', { simple: true }) !== 'ok') unavailable();
      if (fresh) {
        const generation = crypto.randomUUID();
        db.transaction(() => {
          db!.exec('CREATE TABLE identity (generation TEXT NOT NULL); CREATE TABLE cue_scopes (scope TEXT PRIMARY KEY); CREATE TABLE cue_records (scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL)');
          db!.prepare('INSERT INTO identity VALUES (?)').run(generation);
        }).immediate();
        const fd = fs.openSync(manifest, 'wx', 0o600);
        try { fs.writeFileSync(fd, JSON.stringify({ generation })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        const dir = fs.openSync(directory, 'r');
        try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      }
      const identity = db.prepare('SELECT generation FROM identity').get() as { generation: string };
      if (!identity || !/^[a-f0-9-]{36}$/.test(identity.generation) || JSON.parse(fs.readFileSync(manifest, 'utf8')).generation !== identity.generation) unavailable();
      fs.chmodSync(manifest, 0o600);
      this.generation = identity.generation;
      this.profile = JSON.stringify([scope.ownerId, scope.helperId, scope.base, this.generation]);
      db.exec('CREATE TABLE IF NOT EXISTS cue_history (profile TEXT, ask TEXT, scope TEXT, digest TEXT, PRIMARY KEY(profile, ask))');
      // Older helpers require exact record keys. Keep new metadata in the same SQLite transaction.
      db.exec('CREATE TABLE IF NOT EXISTS cue_provisional (scope TEXT, ask TEXT, locked INTEGER DEFAULT 0, PRIMARY KEY(scope, ask))');
      db.exec('CREATE TABLE IF NOT EXISTS cue_intents (scope TEXT, direction TEXT, intent TEXT NOT NULL, PRIMARY KEY(scope, direction))');
      const empty: CueRecord = { revision: 0, subjects: [], asks: [], priorities: [], visits: [], directions: [] };
      db.transaction(() => {
        const registered = Boolean(db!.prepare('SELECT 1 FROM cue_scopes WHERE scope = ?').get(this.scope));
        const exists = Boolean(db!.prepare('SELECT 1 FROM cue_records WHERE scope = ?').get(this.scope));
        if (registered !== exists) unavailable();
        if (!registered) {
          db!.prepare('INSERT INTO cue_scopes VALUES (?)').run(this.scope);
          db!.prepare('INSERT INTO cue_records VALUES (?, 0, ?)').run(this.scope, JSON.stringify(empty));
        }
      }).immediate();
      this.db = db;
      this.read();
    } catch { db?.close(); throw unavailable(); }
  }
  close() { this.db.close(); }
  read(): CueRecord {
    try { return this.db.transaction(() => this.withIntents(this.readBody()))(); }
    catch { return unavailable(); }
  }
  private inline = new Set<string>();
  get inlineOperations(): ReadonlySet<string> { return this.inline; }
  private withIntents(record: CueRecord) {
    this.inline = new Set(record.directions.filter(d => d.intent).flatMap(d => d.legs.map(l => l.operation)));
    const rows = this.db.prepare('SELECT direction, intent FROM cue_intents WHERE scope = ?').all(this.scope) as { direction: string; intent: string }[];
    if (!rows.length) return record;
    const byId = new Map(record.directions.map(d => [d.id, d]));
    for (const { direction, intent } of rows) {
      const d = byId.get(direction);
      if (!d || d.intent || (intent !== 'answer' && intent !== 'ask-worker')) return unavailable();
      d.intent = intent;
    }
    return record;
  }
  private readBody(): CueRecord {
    try {
      const row = this.db.prepare('SELECT revision, body FROM cue_records WHERE scope = ?').get(this.scope) as { revision: number; body: string };
      const record = JSON.parse(row.body) as CueRecord;
      // Records saved before directions existed have none; any other missing field is still a corrupt record.
      if (record && typeof record === 'object' && !('directions' in record)) (record as CueRecord).directions = [];
      for (const d of Array.isArray(record?.directions) ? record.directions : []) if (d && typeof d === 'object' && !('question' in d)) (d as CueDirection).question = null;
      if (!object(record, ['revision', 'subjects', 'asks', 'priorities', 'visits', 'directions']) || !time(record.revision) || row.revision !== record.revision ||
          !Array.isArray(record.subjects) || !record.subjects.every(subject) || !Array.isArray(record.asks) || !Array.isArray(record.priorities) || !Array.isArray(record.visits)) return unavailable();
      // Validate persisted values as well as writes; a parseable but malformed record is not an empty state.
      const subjects = new Set(record.subjects.map(s => s.id));
      if (subjects.size !== record.subjects.length || new Set(record.asks.map(a => a.id)).size !== record.asks.length || new Set(record.priorities.map(p => p.id)).size !== record.priorities.length || new Set(record.visits.map(v => v.id)).size !== record.visits.length) return unavailable();
      for (const a of record.asks) {
        if (!object(a, ['id', 'subject', 'question', 'summary', 'blocking', 'dueAt', 'sources', 'state', 'returnAt', 'openedAt', 'updatedAt', 'outcome', 'pending', ...('show' in a ? ['show'] : [])]) || !id(a.id) || !subjects.has(a.subject) ||
            !content({ question: a.question, summary: a.summary, blocking: a.blocking, dueAt: a.dueAt, sources: a.sources, ...('show' in a ? { show: a.show } : {}) }) || !['open', 'parked', 'resolved'].includes(a.state) ||
            !(a.returnAt === null || time(a.returnAt)) || !time(a.openedAt) || !time(a.updatedAt) || !(a.outcome === null || text(a.outcome, 16000)) || !(a.pending === null || content(a.pending))) return unavailable();
        if (a.state === 'resolved' ? a.outcome === null || a.pending !== null || a.returnAt !== null : a.outcome !== null || (a.state === 'open' && a.returnAt !== null)) return unavailable();
      }
      if (new Set(record.asks.filter(a => a.state !== 'resolved').map(a => a.subject)).size !== record.asks.filter(a => a.state !== 'resolved').length) return unavailable();
      for (const p of record.priorities) {
        if (!object(p, ['id', 'text', 'origin', 'projects', 'expiresAt', 'retiredAt'])) return unavailable();
        const { retiredAt, ...rest } = p;
        if (!priority(rest) || !(retiredAt === null || time(retiredAt))) return unavailable();
      }
      const linked = new Set<string>();
      const earlier = new Map<string, string[]>();
      const pending = new Set<string>();
      for (const v of record.visits) {
        if (!object(v, ['id', 'subject', 'thread', 'prior', 'createdAt']) || !id(v.id) || !subjects.has(v.subject) || !(v.thread === null || thread(v.thread)) || !time(v.createdAt) || !Array.isArray(v.prior) || !v.prior.every(thread)) return unavailable();
        if (pending.has(v.subject) || JSON.stringify(v.prior) !== JSON.stringify(earlier.get(v.subject) ?? [])) return unavailable();
        if (v.thread) {
          if (linked.has(v.thread)) return unavailable();
          linked.add(v.thread);
          earlier.set(v.subject, [...(earlier.get(v.subject) ?? []), v.thread]);
        } else pending.add(v.subject);
      }
      if (!Array.isArray(record.directions) || new Set(record.directions.map(d => d.id)).size !== record.directions.length) return unavailable();
      const operations = new Set<string>();
      for (const d of record.directions) {
        const { createdAt, ...rest } = d;
        if (!direction(rest) || !time(createdAt) || !record.asks.some(a => a.id === d.ask) ||
            (d.corrects !== null && !record.directions.some(e => e.id === d.corrects && e.ask === d.ask && e.createdAt <= createdAt))) return unavailable();
        for (const l of d.legs) { if (operations.has(l.operation)) return unavailable(); operations.add(l.operation); }
      }
      return record;
    } catch { return unavailable(); }
  }

  private saveIntent(d: CueDirection) {
    this.db.prepare('INSERT INTO cue_intents VALUES (?, ?, ?)').run(this.scope, d.id, d.intent);
    delete d.intent;
  }

  // An inline M8 reservation must be cancelled before an old helper can see it as manual.
  migrateIntents(safe: Set<string>) {
    this.db.transaction(() => {
      const r = this.readBody();
      const inline = r.directions.filter(d => d.intent && d.legs.every(l => safe.has(l.operation)));
      if (!inline.length) return;
      for (const d of inline) this.saveIntent(d);
      this.db.prepare('UPDATE cue_records SET body = ? WHERE scope = ?').run(JSON.stringify(r), this.scope);
    }).immediate();
    for (const id of safe) this.inline.delete(id);
  }

  provisional() {
    return this.db.prepare('SELECT ask FROM cue_provisional WHERE scope = ?').pluck().all(this.scope) as string[];
  }
  opened(id: string) {
    this.db.prepare('UPDATE cue_provisional SET locked = 1 WHERE scope = ? AND ask = ?').run(this.scope, id);
  }

  /** One atomic change from a service-authorized caller, never a replacement snapshot from a browser. */
  change(expected: number, input: unknown, now = Date.now(), phase?: 'flag' | 'reading'): CueRecord {
    const change = cueChange(input);
    if (!time(expected) || !time(now)) return invalid();
    return this.db.transaction(() => {
      const r = this.readBody();
      if (r.revision !== expected) return fail(409, 'Cue changed elsewhere; reload the current record before editing');
      const ask = () => r.asks.find(a => a.id === ('id' in change ? change.id : '')) ?? fail(404, 'Cue ask is unavailable');
      switch (change.kind) {
        case 'subject': {
          const old = r.subjects.find(s => s.id === change.subject.id);
          if (old) Object.assign(old, change.subject); else r.subjects.push(change.subject);
          break;
        }
        case 'ask': {
          if (!r.subjects.some(s => s.id === change.subject)) return fail(404, 'Cue subject is unavailable');
          const old = r.asks.find(a => a.id === change.id);
          if (old) {
            if (old.subject !== change.subject || old.state === 'resolved') return fail(409, 'A resolved ask or its subject cannot be rewritten');
            if (phase === 'reading' && JSON.stringify(old.sources) === JSON.stringify(change.content.sources)) {
              const flag = this.db.prepare('DELETE FROM cue_provisional WHERE scope = ? AND ask = ? RETURNING locked').get(this.scope, old.id) as { locked: number } | undefined;
              if (!flag || old.pending) return this.withIntents(r);
              const question = flag.locked ? old.question : change.content.question;
              Object.assign(old, change.content, { question, updatedAt: now });
              break;
            }
            // New evidence waits for review; don't replace the question under an unfinished answer.
            if (contentKey(old) !== contentKey(change.content)) {
              old.pending = change.content;
              old.updatedAt = now;
            }
          } else {
            if (r.asks.some(a => a.subject === change.subject && a.state !== 'resolved')) return fail(409, 'This subject already has an unresolved ask');
            if (phase === 'flag') this.db.prepare('INSERT INTO cue_provisional (scope, ask) VALUES (?, ?)').run(this.scope, change.id);
            this.db.prepare('INSERT INTO cue_history (profile, ask) VALUES (?, ?)').run(this.profile, change.id);
            r.asks.push({ ...change.content, id: change.id, subject: change.subject, state: 'open', returnAt: null, openedAt: now, updatedAt: now, outcome: null, pending: null });
          }
          break;
        }
        case 'review': {
          const a = ask();
          if (a.state === 'resolved') return fail(409, 'This ask is already resolved');
          // The update's block replaces the old one, and an update without one shows none.
          if (a.pending) { delete a.show; Object.assign(a, a.pending, { pending: null, updatedAt: now }); }
          break;
        }
        case 'park': case 'resume': {
          const a = ask();
          if (a.state === 'resolved') return fail(409, 'A resolved ask cannot be parked or resumed');
          a.state = change.kind === 'park' ? 'parked' : 'open';
          a.returnAt = change.kind === 'park' ? change.until : null;
          a.updatedAt = now;
          break;
        }
        case 'resolve': {
          const a = ask();
          if (a.pending || a.state === 'resolved') return fail(409, 'Review the updated evidence before resolving this ask');
          a.state = 'resolved'; a.returnAt = null; a.outcome = change.outcome; a.updatedAt = now;
          break;
        }
        case 'settle': {
          const a = ask();
          if (a.state === 'resolved') return fail(409, 'This ask is already resolved');
          a.state = 'resolved'; a.returnAt = null; a.pending = null; a.outcome = change.outcome; a.updatedAt = now;
          break;
        }
        case 'priority': {
          const old = r.priorities.find(p => p.id === change.priority.id);
          if (old && (old.text !== change.priority.text || old.origin !== change.priority.origin || old.expiresAt !== change.priority.expiresAt || JSON.stringify(old.projects) !== JSON.stringify(change.priority.projects))) return fail(409, 'Retire the old priority and create its correction separately');
          if (!old) r.priorities.push({ ...change.priority, retiredAt: null });
          break;
        }
        case 'retire-priority': {
          const p = r.priorities.find(p => p.id === change.id) ?? fail(404, 'Cue priority is unavailable');
          p.retiredAt ??= now;
          break;
        }
        case 'visit': {
          if (!r.subjects.some(s => s.id === change.subject)) return fail(404, 'Cue subject is unavailable');
          const old = r.visits.find(v => v.id === change.id);
          if (old && old.subject !== change.subject) return fail(409, 'This visit belongs to another subject');
          if (!old && r.visits.some(v => v.subject === change.subject && v.thread === null)) return fail(409, 'Recover the unfinished subject visit before starting another');
          if (!old) r.visits.push({ id: change.id, subject: change.subject, thread: null, prior: [...new Set(r.visits.filter(v => v.subject === change.subject && v.thread).map(v => v.thread!))], createdAt: now });
          break;
        }
        case 'direction': {
          const d = change.direction, a = r.asks.find(a => a.id === d.ask) ?? fail(404, 'Cue ask is unavailable');
          const old = r.directions.find(o => o.id === d.id);
          // A retried send with the same content changes nothing; sent history is never rewritten.
          const same = (x: Omit<CueDirection, 'createdAt'>) => JSON.stringify([x.id, x.ask, x.text, x.corrects, x.legs.map(l => [l.operation, l.destination, l.text])]);
          if (old) { if (same(old) !== same(d)) fail(409, 'A sent direction cannot be changed; send a correction instead'); return this.withIntents(r); }
          if (a.state === 'resolved' || a.pending) return fail(409, 'Review the updated evidence before giving direction');
          if (d.corrects !== null && !r.directions.some(o => o.id === d.corrects && o.ask === d.ask)) return fail(404, 'The direction being corrected is unavailable');
          if (d.legs.some(l => r.directions.some(o => o.legs.some(x => x.operation === l.operation)))) return fail(409, 'A delivery record belongs to another direction');
          const saved = { ...d, createdAt: now };
          if (saved.intent) this.saveIntent(saved);
          r.directions.push(saved);
          break;
        }
        case 'bind-visit': {
          const v = r.visits.find(v => v.id === change.id) ?? fail(404, 'Cue visit is unavailable');
          if (v.thread && v.thread !== change.thread) return fail(409, 'This visit is already bound to another conversation');
          if (r.visits.some(other => other.id !== v.id && other.thread === change.thread)) return fail(409, 'Each visit needs a separate conversation');
          v.thread = change.thread;
          break;
        }
      }
      if (change.kind === 'direction') this.opened(change.direction.ask);
      if (change.kind === 'visit') for (const a of r.asks) if (a.subject === change.subject) this.opened(a.id);
      if (change.kind === 'review' || change.kind === 'settle' || change.kind === 'resolve') {
        this.db.prepare('DELETE FROM cue_provisional WHERE scope = ? AND ask = ?').run(this.scope, change.id);
      }
      r.revision++;
      const body = JSON.stringify(r);
      if (Buffer.byteLength(body) > 8 * 1024 * 1024) return fail(409, 'Cue record is full; no saved work was removed');
      this.db.prepare('UPDATE cue_records SET revision = ?, body = ? WHERE scope = ?').run(r.revision, body, this.scope);
      return this.withIntents(r);
    }).immediate();
  }
}

export { cueOpenAsks, cuePressing } from './cue-rank.ts';
export const cueSourceHash = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
