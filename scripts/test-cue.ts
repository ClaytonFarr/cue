/** Real local persistence, no account credentials, model calls or delivery transport. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { CueStore, cueOpenAsks, cuePressing, cueSourceHash, type CueAskContent, type CueChange } from '../server/cue-store.ts';
import { CueService } from '../server/cue-service.ts';
import type { JournalScope } from '../server/coordinator-journal.ts';

fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
const scope: JournalScope = { ownerId: 'user_testA', kind: 'personal', helperId: 'cue-test-helper', base: '/' };
const directory = () => fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-test-'));
const content = (question = 'Change checkout now, or wait?'): CueAskContent => ({ question, summary: 'Checkout charges $249; the launch draft says $290.', blocking: 'Checkout verification', dueAt: null, sources: [{ thread: 'T-checkout', message: 'M-checkout-result', hash: cueSourceHash('Checkout charges $249.') }] });
const write = (s: CueStore, change: CueChange, now = 1000) => s.change(s.read().revision, change, now);
const seed = (s: CueStore) => {
  write(s, { kind: 'subject', subject: { id: 'annual-pricing', title: 'Annual Pricing', project: { id: 'product', name: 'Product' } } });
  write(s, { kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: content() });
};

if (process.argv[2] === '--crash-after-write') {
  const s = new CueStore(process.argv[3], scope);
  seed(s);
  write(s, { kind: 'park', id: 'price-ask', until: 5000 });
  process.kill(process.pid, 'SIGKILL');
} else {
  test('a parked ask survives abrupt process exit and returns at its boundary without a recent listing', () => {
    const dir = directory();
    const child = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--crash-after-write', dir], { encoding: 'utf8' });
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    const s = new CueStore(dir, scope);
    try {
      assert.deepEqual(cueOpenAsks(s.read(), 4999), []);
      assert.deepEqual(cueOpenAsks(s.read(), 5000).map(a => a.id), ['price-ask']);
      assert.equal(s.read().asks[0].state, 'parked', 'clock projection does not erase the parked history');
      const snapshot = s.read();
      snapshot.asks[0].question = 'Unpersisted local edit';
      assert.equal(s.read().asks[0].question, 'Change checkout now, or wait?');
      for (const file of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    } finally { s.close(); }
  });

  test('stale writers lose without overwriting and owner/helper/base scopes stay separate', () => {
    const dir = directory(), a = new CueStore(dir, scope), b = new CueStore(dir, scope);
    try {
      seed(a);
      const old = b.read();
      write(a, { kind: 'park', id: 'price-ask', until: null });
      assert.throws(() => b.change(old.revision, { kind: 'resolve', id: 'price-ask', outcome: 'Changed' }), { status: 409 });
      assert.equal(b.read().asks[0].state, 'parked');
      for (const other of [{ ownerId: 'user_testB' }, { helperId: 'other-helper' }, { base: '/preview/other/' }]) {
        const separate = new CueStore(dir, { ...scope, ...other });
        try { assert.deepEqual(separate.read(), { revision: 0, subjects: [], asks: [], priorities: [], visits: [], directions: [] }); }
        finally { separate.close(); }
      }
      assert.deepEqual(a.read(), b.read());
      for (const input of [{ kind: 'resume', id: 'price-ask', ownerId: 'user_testB' }, { kind: 'receipt', id: 'price-ask', state: 'received' }, { kind: 'ask', id: 'forged', subject: 'annual-pricing', content: { ...content(), sources: [] } }]) {
        assert.throws(() => a.change(a.read().revision, input), { status: 400 });
      }
      assert.equal(a.read().revision, old.revision + 1, 'invalid changes do not consume revisions');
    } finally { a.close(); b.close(); }
  });

  test('changed evidence holds the old question until review and resolution requires an outcome', () => {
    const s = new CueStore(directory(), scope);
    try {
      seed(s);
      const next = { ...content('The price is $290, but tax is missing. Fix tax first?'), sources: [{ thread: 'T-checkout', message: 'M-tax-result', hash: cueSourceHash('Tax is missing.') }] };
      write(s, { kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: next });
      assert.equal(s.read().asks[0].question, 'Change checkout now, or wait?');
      assert.deepEqual(s.read().asks[0].pending, next);
      assert.throws(() => write(s, { kind: 'resolve', id: 'price-ask', outcome: 'Change now' }), { status: 409 });
      write(s, { kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: content() });
      assert.deepEqual(s.read().asks[0].pending, next, 'a duplicate of the current readout cannot erase an unreviewed update');
      assert.throws(() => write(s, { kind: 'ask', id: 'second-question', subject: 'annual-pricing', content: content('Another question?') }), { status: 409 });
      write(s, { kind: 'review', id: 'price-ask' });
      assert.equal(s.read().asks[0].question, next.question);
      assert.equal(s.read().asks[0].pending, null);
      assert.throws(() => s.change(s.read().revision, { kind: 'resolve', id: 'price-ask', outcome: '' }), { status: 400 });
      write(s, { kind: 'resolve', id: 'price-ask', outcome: 'Tax fixed; launch copy remains unpublished.' });
      assert.deepEqual(cueOpenAsks(s.read()), []);
      assert.equal(s.read().asks[0].outcome, 'Tax fixed; launch copy remains unpublished.');
      assert.throws(() => write(s, { kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: content() }), { status: 409 });
      write(s, { kind: 'ask', id: 'later-question', subject: 'annual-pricing', content: content('Is launch approved?') });
      assert.equal(s.read().asks.length, 2, 'later asks do not rewrite finished history');
    } finally { s.close(); }
  });

  test('explicit priorities reorder asymmetric projects, expire without erasure and preserve corrections', () => {
    const s = new CueStore(directory(), scope);
    try {
      seed(s);
      write(s, { kind: 'subject', subject: { id: 'insurance', title: 'Insurance Renewal', project: { id: 'finance', name: 'Finance' } } });
      write(s, { kind: 'ask', id: 'insurance-ask', subject: 'insurance', content: { ...content('Renew this policy?'), blocking: null, dueAt: 2000 } }, 1100);
      write(s, { kind: 'priority', priority: { id: 'default', text: 'Product first', origin: 'assumed', projects: ['product', 'finance'], expiresAt: null } });
      write(s, { kind: 'priority', priority: { id: 'today', text: 'Finance before Product today', origin: 'user', projects: ['finance', 'product'], expiresAt: 5000 } });
      assert.deepEqual(cueOpenAsks(s.read(), 4999).map(a => a.id), ['insurance-ask', 'price-ask']);
      assert.deepEqual(cueOpenAsks(s.read(), 5000).map(a => a.id), ['price-ask', 'insurance-ask']);
      assert.equal(s.read().priorities.length, 2);
      assert.throws(() => write(s, { kind: 'priority', priority: { id: 'today', text: 'Replace history', origin: 'user', projects: ['product'], expiresAt: null } }), { status: 409 });
      write(s, { kind: 'retire-priority', id: 'today' });
      assert.equal(s.read().priorities[1].retiredAt, 1000);
      const ask = { ...s.read().asks[0], blocking: null, dueAt: 1000 + 3 * 86400000 };
      assert.equal(cuePressing(ask, 1000), true);
      assert.equal(cuePressing({ ...ask, dueAt: ask.dueAt + 1 }, 1000), false);
      assert.equal(cuePressing({ ...ask, dueAt: null }, 1000), false);
    } finally { s.close(); }
  });

  test('fresh subject visits reference only earlier linked conversations and cannot be rebound', () => {
    const dir = directory(); let s = new CueStore(dir, scope);
    try {
      seed(s);
      write(s, { kind: 'visit', id: 'first', subject: 'annual-pricing' });
      assert.deepEqual(s.read().visits[0].prior, []);
      assert.throws(() => write(s, { kind: 'visit', id: 'second', subject: 'annual-pricing' }), { status: 409 }, 'an overlapping visit cannot omit the unfinished predecessor');
      write(s, { kind: 'bind-visit', id: 'first', thread: 'T-first-pricing' });
      write(s, { kind: 'visit', id: 'second', subject: 'annual-pricing' });
      assert.deepEqual(s.read().visits[1].prior, ['T-first-pricing']);
      assert.equal(s.read().visits[1].thread, null);
      assert.throws(() => write(s, { kind: 'bind-visit', id: 'second', thread: 'T-first-pricing' }), { status: 409 });
      write(s, { kind: 'bind-visit', id: 'second', thread: 'T-second-pricing' });
      assert.throws(() => write(s, { kind: 'bind-visit', id: 'second', thread: 'T-replacement' }), { status: 409 });
      const before = s.read(), generation = s.generation;
      s.close(); s = new CueStore(dir, scope);
      assert.deepEqual(s.read(), before);
      assert.equal(s.generation, generation);
    } finally { s.close(); }
  });

  test('service rechecks current access, source freshness and personal visits without accepting browser authority', async () => {
    const s = new CueStore(directory(), scope);
    seed(s);
    let allowed = true, body: string | undefined = 'Checkout charges $249.', revokeDuringRead = false;
    const service = new CueService(s, {
      check: () => { if (!allowed) throw Object.assign(new Error('Access stopped'), { status: 403 }); },
      source: async () => { if (revokeDuringRead) allowed = false; return body; },
      visit: async thread => thread === 'T-owned',
    });
    const edit = (change: CueChange) => service.change(s.generation, s.read().revision, change);
    try {
      assert.deepEqual((await service.read()).staleSources, []);
      const envelope = { generation: s.generation, revision: s.read().revision, change: { kind: 'park', id: 'price-ask', until: null } };
      for (const bad of [null, [], { ...envelope, ownerId: 'user_other' }, { ...envelope, revision: -1 }, { ...envelope, revision: '2' }, { ...envelope, dispatch: true }]) await assert.rejects(service.update(bad), { status: 400 });
      await service.update(envelope);
      await assert.rejects(service.update(envelope), { status: 409 }, 'HTTP retries cannot silently consume a newer revision');
      await edit({ kind: 'resume', id: 'price-ask' });
      await assert.rejects(service.change('another-generation', s.read().revision, { kind: 'resume', id: 'price-ask' }), { status: 409 });
      body = 'Checkout now charges $290.';
      assert.equal((await service.read()).staleSources.length, 1);
      await assert.rejects(edit({ kind: 'resolve', id: 'price-ask', outcome: 'Approved against old evidence' }), { status: 409 });
      await assert.rejects(edit({ kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: content() }), { status: 409 });
      body = undefined;
      const redacted = await service.read();
      assert.deepEqual(redacted.unavailable.asks, ['price-ask']);
      assert.deepEqual(redacted.record.asks, []);
      assert.deepEqual(redacted.record.subjects[0], { id: 'annual-pricing', unavailable: true });
      await assert.rejects(edit({ kind: 'resolve', id: 'price-ask', outcome: 'Resolve inaccessible ask' }), { status: 404 });
      body = 'Checkout charges $249.';
      await edit({ kind: 'visit', id: 'personal-visit', subject: 'annual-pricing' });
      await assert.rejects(edit({ kind: 'bind-visit', id: 'personal-visit', thread: 'T-foreign' }), { status: 404 });
      await edit({ kind: 'bind-visit', id: 'personal-visit', thread: 'T-owned' });
      const before = s.read();
      revokeDuringRead = true;
      await assert.rejects(edit({ kind: 'park', id: 'price-ask', until: null }), { status: 403 });
      assert.deepEqual(s.read(), before, 'late access loss cannot commit the local edit or return saved content');
      await assert.rejects(service.read(), { status: 403 });
      await assert.rejects(service.update(null), { status: 403 }, 'the envelope cannot bypass current access');
    } finally { service.close(); }
  });

  test('service replay of an authorized old source cannot bypass a newer evidence hold', async () => {
    const s = new CueStore(directory(), scope); seed(s);
    const bodies = new Map([['M-checkout-result', 'Checkout charges $249.'], ['M-tax-result', 'Tax is missing.']]);
    const service = new CueService(s, { check() {}, source: async ref => bodies.get(ref.message), visit: async () => true });
    const edit = (change: CueChange) => service.change(s.generation, s.read().revision, change);
    try {
      const next = { ...content('Fix tax first?'), sources: [{ thread: 'T-checkout', message: 'M-tax-result', hash: cueSourceHash('Tax is missing.') }] };
      await edit({ kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: next });
      const old = content();
      // Reordered JSON keys still represent the same old question and evidence.
      await edit({ kind: 'ask', id: 'price-ask', subject: 'annual-pricing', content: { sources: old.sources, dueAt: old.dueAt, blocking: old.blocking, summary: old.summary, question: old.question } });
      assert.deepEqual((await service.read()).record.asks[0].pending, next);
      await assert.rejects(edit({ kind: 'resolve', id: 'price-ask', outcome: 'Changed without review' }), { status: 409 });
      await edit({ kind: 'review', id: 'price-ask' });
      assert.equal((await service.read()).record.asks[0].question, 'Fix tax first?');
    } finally { service.close(); }
  });

  test('unavailable history is redacted without disabling unrelated work or deleting the stored record', async () => {
    const s = new CueStore(directory(), scope); seed(s);
    write(s, { kind: 'resolve', id: 'price-ask', outcome: 'Private checkout result' });
    write(s, { kind: 'visit', id: 'old-visit', subject: 'annual-pricing' });
    write(s, { kind: 'bind-visit', id: 'old-visit', thread: 'T-old-private' });
    write(s, { kind: 'subject', subject: { id: 'insurance', title: 'Insurance Renewal', project: { id: 'finance', name: 'Finance' } } });
    write(s, { kind: 'ask', id: 'insurance-ask', subject: 'insurance', content: { ...content('Renew this policy?'), sources: [{ thread: 'T-insurance', message: 'M-insurance', hash: cueSourceHash('Quote expires Friday.') }] } });
    let historyAvailable = false;
    const originalSubject = s.read().subjects[0];
    const service = new CueService(s, { check() {}, source: async ref => ref.message === 'M-insurance' ? 'Quote expires Friday.' : historyAvailable ? 'Checkout charges $249.' : undefined, visit: async () => historyAvailable });
    try {
      const result = await service.change(s.generation, s.read().revision, { kind: 'priority', priority: { id: 'finance-first', text: 'Finance first', origin: 'user', projects: ['finance'], expiresAt: null } });
      assert.deepEqual(result.record.asks.map(a => a.id), ['insurance-ask']);
      assert.deepEqual(result.unavailable, { asks: ['price-ask'], visits: ['old-visit'], subjects: ['annual-pricing'] });
      assert(!JSON.stringify(result).includes('Private checkout result'));
      assert(!JSON.stringify(result).includes('T-old-private'));
      assert(!JSON.stringify(result).includes('Annual Pricing'));
      assert.equal(s.read().asks[0].outcome, 'Private checkout result', 'redaction does not destroy recoverable history');
      assert.equal(s.read().priorities[0].text, 'Finance first');
      await assert.rejects(service.change(s.generation, s.read().revision, { kind: 'visit', id: 'new-visit', subject: 'annual-pricing' }), { status: 404 });
      const revision = s.read().revision;
      const marker = result.record.subjects[0];
      assert.deepEqual(marker, { id: 'annual-pricing', unavailable: true });
      await assert.rejects(service.change(s.generation, revision, { kind: 'subject', subject: { ...originalSubject, title: 'Replacement while unavailable' } }), { status: 404 });
      await assert.rejects(service.change(s.generation, revision, { kind: 'subject', subject: marker }), { status: 400 });
      assert.equal(s.read().revision, revision, 'a redacted projection cannot overwrite durable metadata or consume a revision');
      historyAvailable = true;
      await assert.rejects(service.change(result.generation, result.record.revision, { kind: 'subject', subject: marker }), { status: 400 });
      assert.equal(s.read().revision, revision, 'a cached marker is still not writable after access returns at the same revision');
      assert.deepEqual((await service.read()).record.subjects[0], originalSubject);
    } finally { service.close(); }
  });

  test('malformed saved records and missing database fail closed rather than silently resetting', () => {
    for (const corruption of ['bytes', 'body', 'missing-file', 'missing-record', 'resolved-without-outcome', 'duplicate-visit-thread', 'foreign-prior']) {
      const dir = directory(), s = new CueStore(dir, scope), file = path.join(dir, 'cue-record-v1.sqlite');
      seed(s);
      write(s, { kind: 'visit', id: 'first', subject: 'annual-pricing' });
      write(s, { kind: 'bind-visit', id: 'first', thread: 'T-first' });
      write(s, { kind: 'visit', id: 'second', subject: 'annual-pricing' });
      write(s, { kind: 'bind-visit', id: 'second', thread: 'T-second' });
      const record = s.read(); s.close();
      if (corruption === 'bytes') fs.writeFileSync(file, 'not a database');
      if (corruption === 'missing-file') fs.unlinkSync(file);
      if (corruption === 'body') {
        const db = new Database(file);
        db.prepare('UPDATE cue_records SET body = ?').run('{"revision":2,"subjects":[],"asks":[null],"priorities":[],"visits":[]}'); db.close();
      }
      if (['missing-record', 'resolved-without-outcome', 'duplicate-visit-thread', 'foreign-prior'].includes(corruption)) {
        const db = new Database(file);
        if (corruption === 'missing-record') db.exec('DELETE FROM cue_records');
        else {
          if (corruption === 'resolved-without-outcome') record.asks[0].state = 'resolved';
          if (corruption === 'duplicate-visit-thread') record.visits[1].thread = record.visits[0].thread;
          if (corruption === 'foreign-prior') record.visits[1].prior = ['T-foreign'];
          db.prepare('UPDATE cue_records SET body = ?').run(JSON.stringify(record));
        }
        db.close();
      }
      const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
      assert.throws(() => new CueStore(dir, scope), { status: 503 });
      assert.deepEqual(fs.existsSync(file) ? fs.readFileSync(file) : null, before);
      assert(fs.existsSync(path.join(dir, 'cue-record-v1.json')));
    }
  });
}
