/** Offline copies only. Stop writers before collecting the store and cue-directions. Keep the digest
 * independently at snapshot time; never regenerate it to approve a suspect backup.
 * pnpm exec tsx scripts/cue-restore.ts digest SNAPSHOT
 * pnpm exec tsx scripts/cue-restore.ts check SNAPSHOT CURRENT SHA256
 * No restore, migration, account lookup or transport. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import type { Operation } from '../server/coordinator-journal.ts';
import { readCueRecord } from '../server/cue-store.ts';

const store = 'cue-record-v1', journal = 'coordinator-operations-v1';
const lifecycle = 'coordinator-lifecycle-v1.sqlite';
const journalFiles = [lifecycle, `${journal}.json`, `${journal}.sqlite`].sort();
const storeFiles = [`${store}.json`, `${store}.sqlite`];
const files = [...journalFiles, ...storeFiles];
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function requireSafe(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

// The installed state directory also contains unrelated data, including a
// different coordinator journal. Never include it in a delivery snapshot.
export function readCopy(dir: string, installed = false, held?: number[]) {
  const directions = path.join(dir, 'cue-directions');
  const names = fs.readdirSync(dir).filter(name => !installed || /^cue-(record|directions)/i.test(name));
  requireSafe(fs.lstatSync(dir).isDirectory() && isDeepStrictEqual(names.sort(), ['cue-directions', ...storeFiles]) &&
    fs.lstatSync(directions).isDirectory() && isDeepStrictEqual(fs.readdirSync(directions).sort(), journalFiles),
    'expected closed store and cue-directions files (no sidecars)');
  const bytes = Object.fromEntries(files.map(name => {
    const file = path.join(journalFiles.includes(name) ? directions : dir, name);
    const stat = fs.lstatSync(file);
    requireSafe(stat.isFile() && stat.nlink === 1, 'expected independent regular files');
    if (!held) return [name, fs.readFileSync(file)];
    // Closing any descriptor to a locked inode releases process-wide POSIX locks.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    held.push(fd);
    return [name, fs.readFileSync(fd)];
  }));
  const hashes = Object.fromEntries(files.map(name => [name, hash(bytes[name])]));
  return { bytes, hashes, digest: hash(JSON.stringify(hashes)) };
}

export function snapshotDigest(dir: string) { return readCopy(dir).digest; }

// Opening even a read-only WAL file by path can create -wal/-shm. Deserialize only
// the checkpointed bytes; SQLite requires rollback-mode header bytes in memory.
function inspect<T>(bytes: Buffer, wal: boolean, run: (db: Database.Database) => T) {
  const mode = wal ? 2 : 1;
  requireSafe(bytes[18] === mode && bytes[19] === mode, 'unexpected SQLite format');
  bytes[18] = bytes[19] = 1;
  const db = new Database(bytes, { readonly: true });
  try {
    db.pragma('trusted_schema = OFF');
    const format = db.pragma('user_version', { simple: true });
    requireSafe(db.pragma('integrity_check', { simple: true }) === 'ok' && (format === 0 || (!wal && format === 1)),
      'damaged or incompatible database');
    return run(db);
  } finally { db.close(); }
}

export function validate(copy: ReturnType<typeof readCopy>) {
  const { bytes } = copy;
  requireSafe(bytes[lifecycle].length === 0, 'unexpected lifecycle file');
  function identity(db: Database.Database, name: string) {
    const tables = name === store ? ['cue_records', 'cue_scopes', 'identity'] : ['boundaries', 'identity', 'operations', 'topics'];
    const actual = db.prepare("SELECT name FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").pluck().all();
    if (name === store && actual.includes('cue_reports')) {
      tables.splice(1, 0, 'cue_reports');
      requireSafe(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cue_reports'").get() &&
        isDeepStrictEqual(db.prepare("SELECT name FROM pragma_table_info('cue_reports')").pluck().all(), ['scope', 'ordinal', 'payload']) &&
        !db.prepare('SELECT 1 FROM cue_reports WHERE scope IS NULL OR scope NOT IN (SELECT scope FROM cue_records)').get(), 'incompatible report storage');
    }
    requireSafe(isDeepStrictEqual(actual, tables), 'incompatible schema objects');
    const rows = db.prepare('SELECT * FROM identity').all() as { generation: string; schema?: number }[];
    const { generation, schema } = rows[0] ?? {};
    const manifest = JSON.parse(bytes[`${name}.json`].toString());
    requireSafe(rows.length === 1 && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(generation) &&
      (name === store ? schema === undefined : schema === 1 || schema === 2 || schema === 3) &&
      isDeepStrictEqual(manifest, name === store ? { generation } : { schema: 1, generation }), 'incompatible schema or generation');
    return schema;
  }
  const scopes = new Set<string>();
  let needsRecordUpgrade = false;
  const links: { scope: string; operation: string; destination: string }[] = [];
  inspect(bytes[`${store}.sqlite`], false, db => {
    identity(db, store);
    needsRecordUpgrade = db.pragma('user_version', { simple: true }) === 0;
    const records = db.prepare('SELECT scope, revision, body FROM cue_records ORDER BY scope').all() as { scope: string; revision: number; body: string }[];
    requireSafe(records.length && isDeepStrictEqual(records.map(r => r.scope), db.prepare('SELECT scope FROM cue_scopes ORDER BY scope').pluck().all()), 'missing scoped record');
    for (const row of records) {
      const [owner, kind, helper, base] = JSON.parse(row.scope);
      requireSafe(row.scope === JSON.stringify([owner, kind, helper, base]) && /^user_[A-Za-z0-9]+$/.test(owner) && kind === 'personal' &&
        typeof helper === 'string' && helper.trim() && typeof base === 'string' && base.startsWith('/') && base.endsWith('/'), 'invalid scope');
      scopes.add(row.scope);
      const { record, inline } = readCueRecord(db, row.scope, row.body);
      needsRecordUpgrade ||= inline;
      requireSafe(record.revision === row.revision && Number.isSafeInteger(row.revision) && row.revision >= 0 &&
        [record.subjects, record.asks, record.priorities, record.visits, record.directions].every(Array.isArray), 'invalid record');
      for (const direction of record.directions) for (const leg of direction.legs) {
        links.push({ scope: row.scope, operation: leg.operation, destination: leg.destination });
      }
    }
  });
  return inspect(bytes[`${journal}.sqlite`], true, db => {
    const schema = identity(db, journal)!;
    const boundaries = db.prepare('SELECT scope FROM boundaries ORDER BY scope').pluck().all() as string[];
    const topics = db.prepare('SELECT * FROM topics ORDER BY scope, topic').all() as { scope: string; topic: string; recipient: string | null }[];
    requireSafe(boundaries.every(s => scopes.has(s)) && topics.every(t => scopes.has(t.scope)), 'journal scope mismatch');
    const recipients = new Map(topics.map(t => [JSON.stringify([t.scope, t.topic]), t.recipient]));
    const columns = 'scope id topic recipient messageId state payload hash created updated' +
      (schema >= 2 ? ' sentAt nextCheck absentAt notice notSent queued' : '') + (schema === 3 ? ' unattributed' : '');
    requireSafe(isDeepStrictEqual(db.prepare("SELECT name FROM pragma_table_info('operations')").pluck().all(), columns.split(' ')), 'incompatible operation schema');
    const rows = db.prepare('SELECT * FROM operations ORDER BY scope, id').all() as (Operation & { scope: string })[];
    const operations = new Map<string, Operation>();
    for (const row of rows) {
      const key = JSON.stringify([row.scope, row.id]);
      const recipient = recipients.get(JSON.stringify([row.scope, row.topic]));
      requireSafe(!operations.has(key) && recipient !== undefined && (row.recipient === null || recipient === row.recipient), 'missing topic or operation scope mismatch');
      requireSafe(/^[\w-]{16,100}$/.test(row.id) && /^M-[\w-]+$/.test(row.messageId) && /^[0-9a-f]{64}$/.test(row.hash) &&
        (row.payload === null || hash(row.payload) === row.hash), 'operation identity or payload mismatch');
      // Only migration defaults for settled operations may differ.
      operations.set(key, { sentAt: null, nextCheck: null, absentAt: null, notice: null, notSent: 0, queued: 0, unattributed: 0, ...row });
    }
    for (const link of links) requireSafe(operations.get(JSON.stringify([link.scope, link.operation]))?.recipient === link.destination,
      'missing or mismatched direction operation');
    return { schema, operations, topics, boundaries, scopes, needsRecordUpgrade };
  });
}

export function preflight(snapshot: string, current: string, digest: string) {
  requireSafe(fs.realpathSync(snapshot) !== fs.realpathSync(current), 'expected separate copies');
  const before = readCopy(snapshot);
  requireSafe(before.digest === digest, 'snapshot hash mismatch');
  const after = readCopy(current);
  const old = validate(before), now = validate(after);
  requireSafe(files.every(f => f === `${journal}.sqlite` || before.hashes[f] === after.hashes[f]), 'store, scope or manifest changed');
  requireSafe(old.schema <= now.schema, 'incompatible downgrade');
  verifyEffects(old, now);
  requireSafe(snapshotDigest(snapshot) === digest && snapshotDigest(current) === after.digest, 'copies changed during preflight');
  return now.operations.size;
}

export function verifyEffects(old: ReturnType<typeof validate>, now: ReturnType<typeof validate>) {
  requireSafe(isDeepStrictEqual(old.operations, now.operations), 'reconcile later operations before rollback');
  requireSafe(isDeepStrictEqual(old.topics, now.topics) && isDeepStrictEqual(old.boundaries, now.boundaries), 'journal metadata changed');
  for (const op of now.operations.values()) {
    requireSafe((op.state === 'received' && op.recipient && /^T-[\w-]+$/.test(op.recipient) || op.state === 'cancelled' && op.sentAt === null) &&
      op.queued === 0 && op.notSent === 0 && op.unattributed === 0 && op.notice === null && op.nextCheck === null, 'pending or uncertain operation');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, snapshot, current, digest] = process.argv;
  try {
    if (command === 'digest' && process.argv.length === 4) console.log(snapshotDigest(snapshot));
    else if (command === 'check' && process.argv.length === 6) console.log(`Offline preflight passed: ${preflight(snapshot, current, digest)} operations. Nothing restored.`);
    else throw new Error('usage: digest SNAPSHOT | check SNAPSHOT CURRENT SHA256');
  } catch (error) {
    console.error('Preflight refused:', error instanceof Error && error.constructor === Error && !('code' in error) ? error.message : 'unreadable or invalid copy');
    process.exitCode = 1;
  }
}
