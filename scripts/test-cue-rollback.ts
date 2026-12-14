/** Offline rehearsal only. No account, transport, configurable paths or live rollback command. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { CoordinatorJournal, type JournalScope } from '../server/coordinator-journal.ts';
import { CueStore } from '../server/cue-store.ts';
import { preflight, snapshotDigest } from './cue-restore.ts';
import { prepareProfileUpgrade } from './upgrade-cue-profile.ts';

const scope: JournalScope = { ownerId: 'user_fixture', kind: 'personal', helperId: 'helper', base: '/' };
const scopes = [scope, { ...scope, ownerId: 'user_other' }, { ...scope, helperId: 'other' }, { ...scope, base: '/other/' }];
const topic = randomUUID(), id = randomUUID(); // Deliberately reused across scopes.
const journalFile = 'cue-directions/coordinator-operations-v1.sqlite';

function withScope<T>(dir: string, scope: JournalScope, run: (store: CueStore, journal: CoordinatorJournal) => T) {
  const journal = new CoordinatorJournal(path.join(dir, 'cue-directions'), scope);
  try {
    const store = new CueStore(dir, scope);
    try { return run(store, journal); } finally { store.close(); }
  } finally { journal.close(); }
}

function sqlite<T>(dir: string, run: (db: Database.Database) => T, file = journalFile) {
  const db = new Database(path.join(dir, file), { fileMustExist: true });
  try { return run(db); } finally { db.close(); }
}

// Every writer is closed before copying. Include both manifests and the lifecycle file;
// don't silently omit uncheckpointed data if the storage mode changes.
function hashes(dir: string) {
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file !== 'cue-directions').sort();
  assert(!files.some(file => /-(wal|shm|journal)$/.test(file)));
  return Object.fromEntries(files.map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex')]));
}

// Read the shared columns without opening (and migrating) the snapshot.
function effects(dir: string) {
  return sqlite(dir, db => db.prepare(`SELECT scope, id, topic, recipient, messageId, state, payload, hash, created, updated
    FROM operations ORDER BY scope, id`).all());
}

function identity(store: CueStore, journal: CoordinatorJournal) {
  return { store: store.generation, journal: journal.generation, record: store.read(), acknowledged: journal.boundaryAcknowledged,
    recipient: journal.topicRecipient(topic), operations: journal.list() };
}

test('installer binds both approvals to a closed exact backup and migrates only the paired stores', async t => {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'installer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const backup = path.join(root, 'snapshot');
  const expected = scopes.map(s => withScope(backup, s, (store, journal) => {
    journal.acknowledgeBoundary();
    journal.reserve({ id, topic, recipient: 'T-work', text: 'Offline', source: null });
    assert(journal.recordReceipt(id, 'T-work', journal.claim(id)!.messageId));
    return identity(store, journal);
  }));
  sqlite(backup, db => db.exec('ALTER TABLE operations DROP COLUMN unattributed; UPDATE identity SET schema=2'));
  const digest = snapshotDigest(backup);
  const generation = JSON.parse(fs.readFileSync(path.join(backup, 'cue-record-v1.json'), 'utf8')).generation;
  const args = ['--upgrade-profile', backup, digest, generation, expected[0].journal];
  const fresh = path.join(root, 'fresh');
  fs.mkdirSync(fresh);
  assert.equal(prepareProfileUpgrade(fresh, []), undefined);
  assert.throws(() => prepareProfileUpgrade(fresh, args), /No Cue profile/);
  assert.deepEqual(fs.readdirSync(fresh), []);
  const copy = () => {
    const dir = path.join(root, randomUUID());
    fs.cpSync(backup, dir, { recursive: true });
    return dir;
  };
  const state = copy();
  for (const bad of [[], args.slice(0, 4), args.with(1, state), args.with(2, '0'.repeat(64)), args.with(3, randomUUID()), args.with(4, randomUUID())]) {
    assert.throws(() => prepareProfileUpgrade(state, bad));
    assert.equal(snapshotDigest(state), digest);
  }
  process.env.CUE_UPGRADE_RECORD = generation;
  process.env.CUE_UPGRADE_JOURNAL = expected[0].journal;
  try { assert.throws(() => prepareProfileUpgrade(state, args), /inherited/); }
  finally { delete process.env.CUE_UPGRADE_RECORD; delete process.env.CUE_UPGRADE_JOURNAL; }

  const changed = copy();
  const stale = prepareProfileUpgrade(changed, args)!;
  sqlite(changed, db => db.exec('UPDATE operations SET updated=updated+1'));
  const later = hashes(changed);
  assert.throws(() => stale(assert.fail), /changed during installation/);
  assert.throws(() => prepareProfileUpgrade(changed, args), /exact offline backup/);
  assert.deepEqual(hashes(changed), later);
  const uncertain = copy();
  sqlite(uncertain, db => db.exec("UPDATE operations SET state='unconfirmed'"));
  const paired = path.join(root, 'uncertain');
  fs.cpSync(uncertain, paired, { recursive: true });
  assert.throws(() => prepareProfileUpgrade(paired, args.with(1, uncertain).with(2, snapshotDigest(uncertain))), /pending or uncertain/);
  const damaged = copy();
  fs.unlinkSync(path.join(damaged, journalFile));
  assert.throws(() => prepareProfileUpgrade(damaged, []), /closed store/);
  const busy = copy();
  sqlite(busy, db => {
    db.exec('BEGIN EXCLUSIVE');
    assert.throws(() => prepareProfileUpgrade(busy, args)!(assert.fail), /locked/);
  }, 'cue-record-v1.sqlite');
  assert.equal(snapshotDigest(busy), digest);

  await t.test('a separate idle SQLite writer with no transaction blocks replacement', async () => {
    const idle = copy();
    const writer = spawn(process.execPath, ['-e', `
      const db = new (require('better-sqlite3'))(process.argv[1], { fileMustExist: true });
      db.prepare('SELECT generation FROM identity').get();
      process.stdout.write('ready');
      process.stdin.resume().once('end', () => db.close());
    `, path.join(idle, 'cue-record-v1.sqlite')], { env: { HOME: root }, stdio: ['pipe', 'pipe', 'inherit'] });
    const exited = once(writer, 'exit');
    try {
      const [ready] = await Promise.race([once(writer.stdout, 'data'), exited]);
      assert.equal(String(ready), 'ready');
      assert.throws(() => prepareProfileUpgrade(idle, args)!(assert.fail), /exclusive profile access/);
      assert.equal(snapshotDigest(idle), digest);
    } finally {
      writer.stdin.end();
      await exited;
    }
  });

  const interrupted = copy();
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === path.join(interrupted, 'cue-record-v1.sqlite')) throw new Error('interrupted publish');
    rename(from, to);
  });
  try { assert.throws(() => prepareProfileUpgrade(interrupted, args)!(() => {}), /interrupted publish/); }
  finally { mock.mock.restore(); }
  assert.throws(() => prepareProfileUpgrade(interrupted, []), /Interrupted/);
  assert.equal(snapshotDigest(backup), digest);

  await t.test('interrupted publication blocks the launcher, fallback and direct helper', () => {
    const home = path.join(root, 'blocked');
    const builds = path.join(home, 'builds');
    fs.mkdirSync(path.join(builds, 'legacy'), { recursive: true });
    fs.renameSync(interrupted, path.join(home, 'state'));
    fs.symlinkSync('legacy', path.join(builds, 'current'));
    fs.writeFileSync(path.join(builds, 'legacy', 'server.mjs'), `import fs from 'node:fs'; fs.writeFileSync('started', 'yes');`);
    fs.writeFileSync(path.join(builds, 'legacy', '.start-ok'), 'legacy');
    for (const entry of ['server/launcher.mjs', 'server/main.ts']) {
      const result = spawnSync(process.execPath, ['--import', 'tsx', entry], {
        env: { HOME: home, CUE_HOME: home, CUE_MODE: 'live', CUE_LAST_GOOD: '1', PORT: '0' }, timeout: 10000, encoding: 'utf8',
      });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Interrupted Cue upgrade/);
      assert(!fs.existsSync(path.join(home, 'started')));
      assert(!fs.existsSync(path.join(home, 'state', 'launcher.json')));
    }
  });

  const other = path.join(state, 'coordinator-operations-v1.sqlite');
  fs.writeFileSync(other, 'separate store');
  const apply = prepareProfileUpgrade(state, args)!;
  let disabled = false;
  apply(() => { disabled = true; });
  assert(disabled);
  assert.equal(process.env.CUE_UPGRADE_RECORD, undefined);
  assert.equal(process.env.CUE_UPGRADE_JOURNAL, undefined);
  assert.equal(fs.readFileSync(other, 'utf8'), 'separate store');
  assert.equal(prepareProfileUpgrade(state, []), undefined);
  assert.throws(() => prepareProfileUpgrade(state, args), /already current/);
  assert.deepEqual(scopes.map(s => withScope(state, s, identity)), expected);
  assert.equal(snapshotDigest(backup), digest);
});

test('closed scoped snapshot survives interrupted migration; restore only before later effects', t => {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'cue-rollback-'));
  const source = path.join(root, 'source'), snapshot = path.join(root, 'snapshot');
  const working = path.join(root, 'upgrade'), restored = path.join(root, 'restored');
  try {
    const expected = scopes.map((s, index) => withScope(source, s, (store, journal) => {
      const recipient = `T-work-${index}`;
      store.change(0, { kind: 'subject', subject: { id: 'work', title: recipient, project: null } });
      if (index !== 0) journal.acknowledgeBoundary();
      journal.reserve({ id, topic, recipient, text: `Direction ${index}`, source: null });
      assert(journal.cancel(id));
      return identity(store, journal);
    }));
    assert.equal(new Set(expected.map(e => e.operations[0].messageId)).size, scopes.length);

    // A journal-only migration permits rollback if the record stays byte-identical.
    sqlite(source, db => {
      for (const column of ['sentAt', 'nextCheck', 'absentAt', 'notice', 'notSent', 'queued', 'unattributed']) db.exec(`ALTER TABLE operations DROP COLUMN ${column}`);
      db.exec('UPDATE identity SET schema = 1');
    });
    const digest = hashes(source);
    const trusted = snapshotDigest(source);
    fs.cpSync(source, snapshot, { recursive: true });
    assert.deepEqual(hashes(snapshot), digest);
    const before = effects(snapshot);
    fs.cpSync(snapshot, working, { recursive: true });
    const record = JSON.parse(fs.readFileSync(path.join(snapshot, 'cue-record-v1.json'), 'utf8')).generation;
    const journal = JSON.parse(fs.readFileSync(path.join(snapshot, 'cue-directions/coordinator-operations-v1.json'), 'utf8')).generation;
    t.after(() => { delete process.env.CUE_UPGRADE_JOURNAL; delete process.env.CUE_UPGRADE_RECORD; });
    const legacy = path.join(root, 'both-legacy');
    fs.cpSync(snapshot, legacy, { recursive: true });
    sqlite(legacy, db => db.pragma('user_version = 0'), 'cue-record-v1.sqlite');
    const original = hashes(legacy);
    for (const wrong of [undefined, randomUUID()]) {
      process.env.CUE_UPGRADE_RECORD = record;
      if (wrong) process.env.CUE_UPGRADE_JOURNAL = wrong; else delete process.env.CUE_UPGRADE_JOURNAL;
      assert.throws(() => new CueStore(legacy, scope).close(), { status: 503 });
      assert.deepEqual(hashes(legacy), original);
      process.env.CUE_UPGRADE_JOURNAL = journal;
      if (wrong) process.env.CUE_UPGRADE_RECORD = wrong; else delete process.env.CUE_UPGRADE_RECORD;
      assert.throws(() => new CoordinatorJournal(path.join(legacy, 'cue-directions'), scope).close(), /storage is unavailable/);
      assert.deepEqual(hashes(legacy), original);
    }
    process.env.CUE_UPGRADE_RECORD = record;
    const checkScopes = (dir: string) => assert.deepEqual(scopes.map(s => withScope(dir, s, identity)), expected);
    const journalFirst = path.join(root, 'journal-first');
    fs.cpSync(legacy, journalFirst, { recursive: true });
    checkScopes(journalFirst);
    new CueStore(legacy, scope).close();
    checkScopes(legacy);
    assert.throws(() => preflight(snapshot, legacy, trusted), /store, scope or manifest changed/);

    // Abort the real transaction at its last write, after all ALTERs.
    sqlite(working, db => db.exec(`CREATE TRIGGER interrupt BEFORE UPDATE ON identity
      WHEN NEW.schema = 3 BEGIN SELECT RAISE(ABORT, 'interrupt upgrade'); END`));
    assert.throws(() => new CoordinatorJournal(path.join(working, 'cue-directions'), scope), /storage is unavailable/);
    sqlite(working, db => {
      assert.equal(db.prepare('SELECT schema FROM identity').pluck().get(), 1);
      assert(!db.prepare("SELECT 1 FROM pragma_table_info('operations') WHERE name='sentAt'").get());
      db.exec('DROP TRIGGER interrupt');
    });
    assert.deepEqual(effects(working), before);
    checkScopes(working);
    assert.equal(sqlite(working, db => db.prepare('SELECT schema FROM identity').pluck().get()), 3);

    function restore(current: string, from: string, destination: string) {
      assert.equal(preflight(from, current, trusted), scopes.length);
      assert(!fs.existsSync(destination));
      fs.cpSync(from, destination, { recursive: true });
      assert.deepEqual(hashes(destination), digest);
    }
    const damaged = path.join(root, 'damaged');
    fs.cpSync(snapshot, damaged, { recursive: true });
    fs.appendFileSync(path.join(damaged, 'cue-record-v1.json'), ' ');
    assert.throws(() => restore(working, damaged, restored), /snapshot hash mismatch/);
    const unchanged = hashes(working);
    restore(working, snapshot, restored);
    assert.deepEqual(hashes(working), unchanged);
    checkScopes(restored);

    // The current helper must refuse a newer journal even when its generation matches.
    sqlite(restored, db => db.exec('UPDATE identity SET schema = 4'));
    const newer = hashes(restored);
    assert.throws(() => preflight(snapshot, restored, trusted), /incompatible schema/);
    assert.throws(() => new CoordinatorJournal(path.join(restored, 'cue-directions'), scope), /storage is unavailable/);
    assert.deepEqual(hashes(restored), newer);

    const pending = path.join(root, 'pending');
    fs.cpSync(working, pending, { recursive: true });
    const reserved = randomUUID();
    withScope(pending, scopes[3], (_, journal) => journal.reserve({ id: reserved, topic, recipient: 'T-work-3', text: 'Pending', source: null }));
    const pendingDigest = snapshotDigest(pending);
    for (const operation of [reserved, randomUUID()]) {
      const current = path.join(root, operation);
      fs.cpSync(pending, current, { recursive: true });
      assert.throws(() => preflight(pending, current, pendingDigest), /pending or uncertain/);
      const sent = withScope(current, scopes[3], (_, journal) => {
        if (operation !== reserved) journal.reserve({ id: operation, topic, recipient: 'T-work-3', text: 'Later', source: null });
        const claim = journal.claim(operation);
        assert(claim);
        if (operation === reserved) assert(journal.recordReceipt(operation, 'T-work-3', claim.messageId));
        else assert(journal.unconfirmed(operation));
        return journal.get(operation);
      });
      assert.equal(sent?.state, operation === reserved ? 'received' : 'unconfirmed');
      const latest = hashes(current);
      assert.throws(() => preflight(pending, current, pendingDigest), /reconcile later operations/);
      assert.deepEqual(hashes(current), latest);
      withScope(current, scopes[3], (_, journal) => {
        assert.deepEqual(journal.get(operation), sent);
        assert.equal(journal.claim(operation), null);
      });
      assert.deepEqual(withScope(current, scope, identity), expected[0]);
    }
    assert.deepEqual(hashes(snapshot), digest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('offline CLI accepts settled receipts; gate rejects incomplete, changed or uncertain copies', async t => {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'cue-preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snapshot = path.join(root, 'snapshot');
  for (const s of scopes) withScope(snapshot, s, (_, journal) => {
    journal.acknowledgeBoundary();
    journal.reserve({ id, topic, recipient: 'T-recipient', text: 'Private fixture text', source: null });
    const claim = journal.claim(id)!;
    assert(journal.recordReceipt(id, 'T-recipient', claim.messageId));
  });
  function copy(from = snapshot) {
    const dir = path.join(root, randomUUID());
    fs.cpSync(from, dir, { recursive: true });
    return dir;
  }
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/cue-restore.ts', ...args], { encoding: 'utf8' });
  const digest = snapshotDigest(snapshot);
  assert.equal(cli('digest', snapshot).stdout.trim(), digest);
  const safe = copy();
  const result = cli('check', snapshot, safe, digest);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /4 operations. Nothing restored/);
  assert.equal(snapshotDigest(safe), digest);
  const wrongJournal = copy();
  for (const file of fs.readdirSync(path.join(wrongJournal, 'cue-directions'))) {
    fs.renameSync(path.join(wrongJournal, 'cue-directions', file), path.join(wrongJournal, file));
  }
  fs.rmdirSync(path.join(wrongJournal, 'cue-directions'));
  assert.throws(() => snapshotDigest(wrongJournal), /cue-directions/);
  fs.writeFileSync(path.join(safe, `${journalFile}-wal`), 'uncheckpointed');
  const refused = cli('check', snapshot, safe, digest);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no sidecars/);
  assert.equal(fs.readFileSync(path.join(safe, `${journalFile}-wal`), 'utf8'), 'uncheckpointed');

  await t.test('scoped report payloads stay in the closed store; missing evidence and later edits refuse rollback', () => {
    const indexed = copy();
    const source = { thread: 'T-work', message: 'M-report', hash: 'a'.repeat(64) };
    withScope(indexed, scope, store => store.change(0, { kind: 'report', report: { ...source, title: 'Work', at: 1, seen: false, text: 'Done' } }));
    withScope(indexed, scopes[1], store => assert.equal(store.read().reports, undefined));
    const trusted = snapshotDigest(indexed);
    const later = copy(indexed);
    assert.equal(preflight(indexed, later, trusted), scopes.length);
    const inline = copy(indexed);
    const original = withScope(indexed, scope, store => store.read());
    sqlite(inline, db => {
      db.exec('DROP TABLE cue_reports');
      db.prepare('UPDATE cue_records SET body=? WHERE revision=1').run(JSON.stringify(original));
    }, 'cue-record-v1.sqlite');
    const migrated = copy(inline);
    withScope(migrated, scope, store => assert.deepEqual(store.read(), original));
    assert.throws(() => preflight(inline, migrated, snapshotDigest(inline)), /store, scope/);
    withScope(later, scope, store => store.change(1, { kind: 'seen', ...source }));
    assert.throws(() => preflight(indexed, later, trusted), /store, scope/);
    sqlite(later, db => db.exec('DELETE FROM cue_reports'), 'cue-record-v1.sqlite');
    assert.throws(() => preflight(later, copy(later), snapshotDigest(later)), /storage is unavailable/);
  });

  await t.test('another scope with the same ID cannot cover a missing direction operation', () => {
    const linked = copy();
    withScope(linked, scope, store => {
      store.change(0, { kind: 'subject', subject: { id: 'work', title: 'Work', project: null } });
      store.change(1, { kind: 'ask', id: 'ask', subject: 'work', content: { question: 'Send?', summary: 'Work', blocking: null,
        dueAt: null, sources: [{ thread: 'T-recipient', message: 'M-source', hash: 'a'.repeat(64) }] } });
      store.change(2, { kind: 'direction', direction: { id: 'answer', ask: 'ask', question: 'Send?', text: 'Private fixture text',
        corrects: null, legs: [{ operation: id, destination: 'T-recipient', text: 'Private fixture text' }] } });
    });
    assert.equal(preflight(linked, copy(linked), snapshotDigest(linked)), scopes.length);
    sqlite(linked, db => db.exec('DELETE FROM operations WHERE rowid=1'));
    assert.throws(() => preflight(linked, copy(linked), snapshotDigest(linked)), /direction operation/);
  });

  for (const [name, sql, reason, file] of [
    ['missing scoped record', 'DELETE FROM cue_records WHERE rowid=1', /missing scoped record/, 'cue-record-v1.sqlite'],
    ['later local edit', `UPDATE cue_records SET revision=1, body=json_set(body,'$.revision',1)`, /store, scope/, 'cue-record-v1.sqlite'],
    ['other base', `UPDATE boundaries SET scope='["user_fixture","personal","helper","/wrong/"]' WHERE rowid=1`, /scope mismatch/],
    ['generation', `UPDATE identity SET generation='${randomUUID()}'`, /generation/],
    ['unknown storage', 'CREATE TABLE future_effects(id TEXT)', /incompatible schema/],
    ['partial migration', 'UPDATE identity SET schema=1', /operation schema/],
    ['missing ID in one scope', 'DELETE FROM operations WHERE rowid=1', /reconcile later/],
    ['changed receipt', `UPDATE operations SET messageId='M-other' WHERE rowid=1`, /reconcile later/],
    ['changed v2 fields', 'UPDATE operations SET sentAt=sentAt+1 WHERE rowid=1', /reconcile later/],
    ['lost acknowledgment', 'DELETE FROM boundaries WHERE rowid=1', /metadata changed/],
  ] as const) await t.test(name, () => {
    const current = copy();
    sqlite(current, db => db.exec(sql), file);
    const before = hashes(current);
    assert.throws(() => preflight(snapshot, current, digest), reason);
    assert.deepEqual(hashes(current), before);
  });
  for (const change of ["state='dispatching'", "state='unconfirmed'", "state='cancelled', notSent=1", 'queued=1', 'unattributed=1']) {
    await t.test(`even identical copies refuse ${change}`, () => {
      const uncertain = copy();
      sqlite(uncertain, db => db.exec(`UPDATE operations SET ${change} WHERE rowid=1`));
      const current = copy(uncertain);
      assert.throws(() => preflight(uncertain, current, snapshotDigest(uncertain)), /pending or uncertain/);
    });
  }
  assert.equal(snapshotDigest(snapshot), digest);
});
