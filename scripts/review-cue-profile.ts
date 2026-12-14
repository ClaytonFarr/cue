/** Offline cross-version check. Use the actual pre-rewrite writers and readers, never a user profile. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CueStore } from '../server/cue-store.ts';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { prepareProfileUpgrade } from './upgrade-cue-profile.ts';
import { preflight, snapshotDigest } from './cue-restore.ts';

const baseline = 'f2e4386ce60b2e985d18ef119f4464c67e42f771';
const parent = path.resolve('.amp/in/orb-backup');
fs.mkdirSync(parent, { recursive: true });
const root = fs.mkdtempSync(path.join(parent, 'review-profile-'));
const scope = { ownerId: 'user_fixture', kind: 'personal', helperId: 'helper', base: '/' } as const;
const profile = path.join(root, 'state');
const directions = path.join(profile, 'cue-directions');

try {
  fs.mkdirSync(path.join(root, 'amp'));
  for (const file of ['cue-store.ts', 'coordinator-journal.ts', 'amp/message-id.ts']) {
    fs.writeFileSync(path.join(root, file), execFileSync('git', ['show', `${baseline}:server/${file}`]));
  }
  const old = await import(pathToFileURL(path.join(root, 'cue-store.ts')).href);
  const { CoordinatorJournal: OldJournal } = await import(pathToFileURL(path.join(root, 'coordinator-journal.ts')).href);
  const store = new old.CueStore(profile, scope);
  store.change(0, { kind: 'subject', subject: { id: 'export', title: 'Export', project: null } }, 1000);
  store.change(1, { kind: 'ask', id: 'format', subject: 'export', content: {
    question: 'CSV or JSON?', summary: 'Choose a format.', blocking: null, dueAt: null,
    sources: [{ thread: 'T-export', message: 'M-format', hash: old.cueSourceHash('CSV or JSON?') }],
  } }, 1001);
  const expected = store.read();
  store.close();
  const journal = new OldJournal(directions, scope);
  const generation = journal.generation;
  journal.close();

  const bytes = () => fs.readdirSync(profile, { recursive: true, encoding: 'utf8' }).sort()
    .filter(file => file !== 'cue-directions').map(file => [file, fs.readFileSync(path.join(profile, file))]);
  const before = bytes();
  delete process.env.CUE_UPGRADE_RECORD;
  delete process.env.CUE_UPGRADE_JOURNAL;
  for (const approval of ['neither', 'record', 'journal']) {
    if (approval === 'record') process.env.CUE_UPGRADE_RECORD = JSON.parse(fs.readFileSync(path.join(profile, 'cue-record-v1.json'), 'utf8')).generation;
    if (approval === 'journal') {
      delete process.env.CUE_UPGRADE_RECORD;
      process.env.CUE_UPGRADE_JOURNAL = generation;
    }
    assert.throws(() => new CueStore(profile, scope).close(), { status: 503 });
    assert.throws(() => new CoordinatorJournal(directions, scope).close(), /storage is unavailable/);
    assert.deepEqual(bytes(), before, `approval: ${approval}`);
  }
  const reopened = new old.CueStore(profile, scope);
  assert.deepEqual(reopened.read(), expected);
  reopened.close();
  const recovered = new OldJournal(directions, scope);
  assert.equal(recovered.generation, generation);
  recovered.close();
  console.log('Both stores refused incomplete approvals. Original bytes, baseline decision and journal generation survived.');

  delete process.env.CUE_UPGRADE_JOURNAL;
  const backup = path.join(root, 'backup');
  fs.cpSync(profile, backup, { recursive: true });
  const digest = snapshotDigest(backup);
  const record = JSON.parse(fs.readFileSync(path.join(backup, 'cue-record-v1.json'), 'utf8')).generation;
  assert.throws(() => prepareProfileUpgrade(profile, []), /--upgrade-profile/);
  const upgrade = prepareProfileUpgrade(profile, ['--upgrade-profile', backup, digest, record, generation]);
  assert(upgrade);
  upgrade(() => {});
  const current = new CueStore(profile, scope);
  assert.deepEqual(current.read(), expected);
  current.close();
  const upgraded = new CoordinatorJournal(directions, scope);
  assert.equal(upgraded.generation, generation);
  upgraded.close();
  assert.throws(() => new OldJournal(directions, scope).close(), /storage is unavailable/);
  assert.throws(() => preflight(backup, profile, digest), /store, scope or manifest changed/);
  assert.equal(snapshotDigest(backup), digest);
  console.log('Installer migration preserved the baseline decision and journal generation. Baseline journal and automatic rollback refused the upgrade.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
