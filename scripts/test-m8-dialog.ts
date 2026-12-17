// Production account boundaries, sidebar, directions and journal. Only synthetic identities and transports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import Database from 'better-sqlite3';

const home = process.env.CUE_HOME = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/m5-work-`);
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
process.env.CUE_LOCAL_AUTH = '1';
process.env.CUE_AMP_BIN = `${home}/amp`;
fs.writeFileSync(process.env.CUE_AMP_BIN, `#!/bin/sh
case "$1" in projects|threads) echo '[]';; *) exit 1;; esac
`, { mode: 0o700 });
const owner = 'user_fixture';
globalThis.fetch = async (_, init) => {
  assert.equal(JSON.parse(String(init?.body)).method, 'getUserInfo');
  return Response.json({ ok: true, result: { id: owner } });
};
const { initializeAccountAuth } = await import('../server/account-auth.ts');
await initializeAccountAuth('fake');
const { amp } = await import('../server/amp/internal.ts');
const { ThreadSocket } = await import('../server/amp/threadSocket.ts');
const { cueKnowledge, cueDirections } = await import('../server/coordinator-service.ts');
const { CoordinatorOperations } = await import('../server/coordinator-operations.ts');
const { cueSourceHash } = await import('../server/cue-store.ts');
const { PATHS } = await import('../server/config.ts');
const row = (id: string, state: string) => ({ id, title: id, creatorUserID: owner, created: 1, archived: false,
  agentMode: 'gpt', meta: { lastKnownAgentState: { state } } });
const snapshot = (pending: boolean) => ({ method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: {
  requests: pending ? [{ requestId: 'palette', method: 'ui.select', status: 'pending', params: { options: { options: ['Mint', 'Coral'] } } }] : [],
} } } });

test('a versioned discovery probe never replaces or closes the delivery socket', async t => {
  const { checkDialog } = await import('../server/sidebar.ts');
  const { threadSocket } = await import('../server/amp/threadSocket.ts');
  const shared = threadSocket('T-isolated');
  const seen: ThreadSocket[] = [];
  t.mock.method(ThreadSocket.prototype, 'call', async function(this: ThreadSocket, read) {
    seen.push(this);
    return read({ log: [snapshot(this === shared)] });
  });
  const close = t.mock.method(shared, 'close');
  assert.equal(await checkDialog('T-isolated'), 'pending');
  assert.equal(await checkDialog('T-isolated', 73), undefined);
  assert.equal(await checkDialog('T-isolated'), 'pending');
  assert.equal(seen[0], shared);
  assert.notEqual(seen[1], shared);
  assert.equal(seen[2], shared);
  assert.equal(close.mock.callCount(), 0);
  shared.close();
});

test('a missing snapshot stays unknown until timeout or close and releases the listener', async t => {
  const { dialogState } = await import('../server/sidebar.ts');
  const malformed = { method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: {} } } };
  assert.equal(await dialogState({ log: [malformed], subscribe: () => assert.fail('already resumed') }), 'unknown');
  malformed.params.message.data = { requests: [{ requestId: 'no-status' }] };
  assert.equal(await dialogState({ log: [malformed], subscribe: () => assert.fail('already resumed') }), 'unknown');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const close of [false, true]) {
    let notify: (e: { method: string; params: object }) => void;
    let released = 0;
    const result = dialogState({ log: [], subscribe(listener) {
      notify = listener;
      return () => { released++; return true; };
    } });
    t.mock.timers.tick(100);
    assert.equal(released, 0);
    if (close) notify!({ method: 'cue_closed', params: {} });
    else t.mock.timers.tick(1900);
    assert.equal(released, 1);
    assert.equal(await result, 'unknown');
    t.mock.timers.tick(2000);
    assert.equal(released, 1);
  }
});

test('a new dialog after planning blocks Answer before reservation, even with stale idle metadata', async t => {
  const service = cueKnowledge(), directions = cueDirections();
  const worker = row('T-worker', 'idle');
  const content = [{ type: 'text', text: 'Which tile?' }];
  t.mock.method(amp, 'threads', async () => ({ threads: [worker] }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: [worker] }));
  t.mock.method(amp, 'messagesPage', async () => ({ messages: [{ role: 'assistant', protocolMessageID: 'M-ask', state: { type: 'complete', stopReason: 'end_turn' }, content }], nextMessageIndex: null }));
  const reservations = t.mock.method(CoordinatorOperations.prototype, 'reserve', async () => { throw Error('unsafe reservation'); });
  let mode = 'clear', attempts = 0;
  const calls = t.mock.method(ThreadSocket.prototype, 'call', async fn => {
    if (mode === 'unknown') throw Error('offline');
    const log = [snapshot(mode === 'pending')];
    if (mode === 'late') queueMicrotask(() => log.push(snapshot(true)));
    return fn({ log, queueState: () => 'none', mode: () => 'gpt', sendBlocks: async () => { attempts++; throw Error('blocked by test'); } });
  });
  let r = await service.read();
  await service.change(r.generation, r.record.revision, { kind: 'subject', subject: { id: 'tile', title: 'Tile', project: null } });
  r = await service.read();
  await service.change(r.generation, r.record.revision, { kind: 'ask', id: 'ask-tile', subject: 'tile', content: {
    question: 'Which tile?', summary: 'Tile sample.', blocking: null, dueAt: null,
    sources: [{ thread: worker.id, message: 'M-ask', hash: cueSourceHash(JSON.stringify(content)) }],
  } });
  const input = { ask: 'ask-tile', text: 'Coral' };
  const { legs } = await directions.plan(input);
  r = await service.read();
  Object.assign(input, { generation: r.generation, revision: r.record.revision });
  assert.deepEqual(legs, [{ destination: worker.id, text: 'Coral' }]);
  await assert.rejects(directions.send({ ...input, legs, id: 'd-tiles-000000000-clear', corrects: null }), /unsafe reservation/);
  assert.equal(reservations.mock.callCount(), 1);
  reservations.mock.resetCalls();
  for (mode of ['pending', 'unknown']) {
    await assert.rejects(directions.send({ ...input, legs, id: `d-tiles-000000000-${mode}`, corrects: null }),
      (e: any) => e.status === 409 && /open.*amp/i.test(e.message));
    assert.equal(reservations.mock.callCount(), 0);
    assert.equal(attempts, 0);
    assert.deepEqual((await service.read()).record.directions, []);
    const db = new Database(`${PATHS.state}/cue-directions/coordinator-operations-v1.sqlite`, { readonly: true });
    try { assert.deepEqual(db.prepare('SELECT id FROM operations').all(), []); } finally { db.close(); }
  }

  // The first socket check passes. The worker opens a dialog after reservation, before dispatch.
  reservations.mock.restore();
  const reserve = CoordinatorOperations.prototype.reserve;
  const race = t.mock.method(CoordinatorOperations.prototype, 'reserve', async function(this: InstanceType<typeof CoordinatorOperations>, ...args: Parameters<typeof reserve>) {
    const result = await reserve.apply(this, args);
    mode = 'pending';
    return result;
  });
  calls.mock.resetCalls();
  mode = 'clear';
  const send = { ...input, legs, id: 'd-tiles-000000000-race', corrects: null };
  await directions.send(send);
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 3; i++) {
    const view = await directions.view(input.ask);
    assert.equal(view.directions[0].legs[0].state, 'unconfirmed');
  }
  assert.equal(calls.mock.callCount(), 2, 'one preflight, one dispatch and no retry');
  await assert.rejects(directions.send({ ...send, id: 'd-tiles-000000000-again' }), (e: any) => e.code === 'CHECK_DIALOG');
  assert.equal(attempts, 0);
  assert.equal((await service.read()).record.directions.length, 1);
  race.mock.restore();
  mode = 'clear';
  const queued = { ...send, revision: (await service.read()).record.revision, corrects: send.id, id: 'd-tiles-000000000-queued' };
  const state = async () => (await directions.view()).directions.map(d => d.legs[0].state);
  await directions.send(queued);
  await directions.cancel(`${send.id}-1`);
  assert.deepEqual(await state(), ['unconfirmed', 'reserved']);
  let now = Date.now() + 601000;
  t.mock.method(Date, 'now', () => now);
  mode = 'unknown';
  await directions.check();
  mode = 'clear';
  now += 121000;
  await directions.check();
  assert.deepEqual(await state(), ['unconfirmed', 'reserved'], 'a failed queue read cannot prove absence');
  now += 121000;
  mode = 'late';
  await directions.check();
  assert.deepEqual(await state(), ['cancelled', 'reserved']);
  await directions.approve(`${queued.id}-1`);
  await t.waitFor(async () => assert.deepEqual(await state(), ['cancelled', 'unconfirmed']));
  assert.equal(attempts, 0, 'queued dispatch must notice a dialog arriving during the final await');
  mode = 'clear';
  now += 601000;
  await directions.check();
  now += 121000;
  await directions.check();
  assert.deepEqual(await state(), ['cancelled', 'cancelled']);
  await directions.send({ ...send, revision: (await service.read()).record.revision, id: 'd-tiles-000000000-fresh' });
  await t.waitFor(() => assert.equal(attempts, 1, 'only a fresh answer can reach transport'));
});
