/** Installer only. No helper, account, transport, or restore. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import { CueStore } from '../server/cue-store.ts';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { readCopy, snapshotDigest, validate, verifyEffects } from './cue-restore.ts';

const recordFile = 'cue-record-v1.sqlite';
const journalFile = 'cue-directions/coordinator-operations-v1.sqlite';
const lifecycle = 'cue-directions/coordinator-lifecycle-v1.sqlite';
const usage = 'Quit Cue and stop writers. See docs/rewrite-review.md: pnpm mac:install --upgrade-profile SNAPSHOT SHA256 RECORD_GENERATION JOURNAL_GENERATION';

// Run before starting jobs. Defer the write until the matching build is ready.
export function prepareProfileUpgrade(state: string, args: string[]) {
  if (Object.keys(process.env).some(key => /^(CUE|AMC)_UPGRADE_(RECORD|JOURNAL)$/.test(key))) {
    throw new Error(`Unset inherited upgrade approvals. ${usage}`);
  }
  const stage = path.join(state, '.cue-upgrade');
  const names = fs.readdirSync(state);
  if (names.includes('.cue-upgrade')) throw new Error('Interrupted Cue upgrade. Keep both copies offline and reconcile before continuing.');
  if (!names.some(name => /^cue-(record|directions)/i.test(name))) {
    if (args.length) throw new Error('No Cue profile to upgrade');
    return;
  }
  const copy = readCopy(state, true);
  const before = validate(copy);
  if (!before.needsRecordUpgrade && before.schema === 3) {
    if (args.length) throw new Error('Cue profile is already current');
    return;
  }
  const [flag, snapshot, digest, record, journal] = args;
  if (args.length !== 5 || flag !== '--upgrade-profile' || !path.isAbsolute(snapshot) ||
      record !== JSON.parse(copy.bytes['cue-record-v1.json'].toString()).generation ||
      journal !== JSON.parse(copy.bytes['coordinator-operations-v1.json'].toString()).generation) throw new Error(usage);
  if (fs.realpathSync(snapshot) === fs.realpathSync(state) || copy.digest !== digest || snapshotDigest(snapshot) !== digest) {
    throw new Error('Expected an independent exact offline backup and its saved SHA256');
  }
  verifyEffects(before, before);

  return (disableFallback: () => void) => {
    fs.mkdirSync(stage, { mode: 0o700 });
    let publishing = false;
    const locks: Database.Database[] = [];
    const held: number[] = [];
    try {
      // Stage only the five approved files. Never open the backup with SQLite.
      const directions = path.join(stage, 'cue-directions');
      fs.mkdirSync(directions, { mode: 0o700 });
      const backup = readCopy(snapshot);
      if (backup.digest !== digest) throw new Error('Backup changed during installation');
      for (const [name, bytes] of Object.entries(backup.bytes)) {
        fs.writeFileSync(path.join(name.startsWith('cue-') ? stage : directions, name), bytes, { flag: 'wx', mode: 0o600, flush: true });
      }
      // Synchronous, scoped to these constructors. No approval in a job or plist.
      process.env.CUE_UPGRADE_RECORD = record;
      process.env.CUE_UPGRADE_JOURNAL = journal;
      try {
        for (const key of before.scopes) {
          const [ownerId, kind, helperId, base] = JSON.parse(key);
          const scope = { ownerId, kind, helperId, base };
          new CueStore(stage, scope).close();
          new CoordinatorJournal(directions, scope).close();
        }
      } finally {
        delete process.env.CUE_UPGRADE_RECORD;
        delete process.env.CUE_UPGRADE_JOURNAL;
      }
      const upgraded = readCopy(stage);
      const after = validate(upgraded);
      if (after.needsRecordUpgrade || after.schema !== 3 || !isDeepStrictEqual(before.scopes, after.scopes)) throw new Error('Incomplete profile migration');
      verifyEffects(before, after);

      // An active journal holds the lifecycle lock, even between operations.
      // Keep it and the record locked through the last byte check and both renames.
      if (snapshotDigest(snapshot) !== digest || readCopy(state, true).digest !== digest) throw new Error('Profile or backup changed during installation');
      for (const name of [lifecycle, recordFile]) {
        const db = new Database(path.join(state, name), { fileMustExist: true, timeout: 0 });
        locks.push(db);
        // Lock only, never commit. SQLite otherwise creates a rollback sidecar
        // even for BEGIN EXCLUSIVE on the zero-length lifecycle file.
        db.pragma('journal_mode = MEMORY');
        db.exec('BEGIN EXCLUSIVE');
      }
      // Persist the interruption marker before publishing either database.
      const parent = fs.openSync(state, 'r');
      try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      // An idle SQLite connection may hold no lock and resume writing to an
      // unlinked inode after replacement. Our own held descriptors are a
      // positive control: silence from lsof is NOT evidence of a closed file.
      if (readCopy(state, true, held).digest !== digest) throw new Error('Profile changed during upgrade');
      function requireExclusiveAccess() {
        const check = spawnSync(process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof',
          ['-nP', '-Fp', '--', ...[recordFile, journalFile, lifecycle].map(name => path.resolve(state, name))],
          { encoding: 'utf8', timeout: 15_000 });
        if (check.status !== 0 || check.stderr || check.stdout.trim() !== `p${process.pid}`) {
          throw new Error('Cannot verify exclusive profile access. Stop all writers, including idle and legacy helpers, and check lsof.');
        }
      }
      requireExclusiveAccess();
      disableFallback();
      if (snapshotDigest(snapshot) !== digest || snapshotDigest(stage) !== upgraded.digest || readCopy(state, true, held).digest !== digest) throw new Error('Profile changed during upgrade');
      requireExclusiveAccess();
      publishing = true;
      for (const name of [journalFile, recordFile]) {
        const target = path.join(state, name);
        fs.renameSync(path.join(stage, name), target);
        const fd = fs.openSync(path.dirname(target), 'r');
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      if (readCopy(state, true, held).digest !== upgraded.digest || snapshotDigest(snapshot) !== digest) throw new Error('Keep both copies offline: upgrade verification failed');
      publishing = false;
    } finally {
      for (const db of locks) db.close();
      for (const fd of held) fs.closeSync(fd);
      // Never restore automatically after a partial publish. Keep the marker.
      if (!publishing) fs.rmSync(stage, { recursive: true });
    }
  };
}
