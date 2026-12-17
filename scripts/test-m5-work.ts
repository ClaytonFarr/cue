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
const { sidebar, spaceThreads } = await import('../server/sidebar.ts');
const { cueKnowledge, cueDirections } = await import('../server/coordinator-service.ts');
const { CoordinatorOperations } = await import('../server/coordinator-operations.ts');
const { cueSourceHash } = await import('../server/cue-store.ts');
const { PATHS } = await import('../server/config.ts');
const row = (id: string, state: string) => ({ id, title: id, creatorUserID: owner, created: 1, archived: false,
  agentMode: 'gpt', meta: { lastKnownAgentState: { state } } });
const snapshot = (pending: boolean) => ({ method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: {
  requests: pending ? [{ requestId: 'palette', method: 'ui.select', status: 'pending', params: { options: { options: ['Mint', 'Coral'] } } }] : [],
} } } });

test('Space status never becomes an answerable ask, even with identical worker words', async t => {
  const statusMessage = { text: 'Coral?', waitingOnInput: true, updatedAt: new Date().toISOString() };
  const space = { ...row('T-space', 'idle'), agentMode: 'project-puck', statusMessage };
  const child = { ...row('T-child', 'idle'), parentThreadID: space.id, statusMessage };
  t.mock.method(amp, 'threads', async ({ threadIDs }: { threadIDs?: string[] }) => ({ threads: threadIDs ? [child] : [space, child] }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: [space, child] }));
  t.mock.method(amp, 'startedThreads', async () => [{ threadID: child.id }]);
  t.mock.method(amp, 'messagesPage', async () => ({ messages: [], nextMessageIndex: null }));
  const { work } = await sidebar();
  assert.deepEqual((await spaceThreads(space.id)).map(w => w.asking), ['Coral?']);
  assert.equal(work.find(w => w.id === child.id)?.asking, 'Coral?');
  assert.equal(work.find(w => w.id === space.id)?.asking, null);
});

test('pinned child and busy cohort: bound concurrent probes and distinguish empty from unavailable', async t => {
  const threads = Array.from({ length: 32 }, (_, n) => ({ ...row(`T-${n}`, 'tool_use'), v: 100, pinned: n === 0, parentThreadID: n === 0 ? 'T-parent' : undefined }));
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: threads }));
  t.mock.method(amp, 'messagesPage', async () => ({ messages: [], nextMessageIndex: null }));
  let active = 0, peak = 0;
  const closes = t.mock.method(ThreadSocket.prototype, 'close');
  const probes = t.mock.method(ThreadSocket.prototype, 'call', async function(this: InstanceType<typeof ThreadSocket>, fn: Function) {
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      if (this.threadId === 'T-1') throw Error('offline');
      return await fn({ log: [snapshot(this.threadId === 'T-0')] });
    } finally { active--; }
  });
  const { work } = await sidebar();
  assert.equal(work.length, 32);
  const state = (id: string) => Reflect.get(work.find(w => w.id === id)!, 'dialog');
  assert.equal(state('T-0'), 'pending');
  assert.equal(state('T-1'), 'unknown');
  assert.equal(state('T-2'), undefined);
  assert.ok(peak <= 6 && probes.mock.callCount() <= threads.length, `peak ${peak}, reads ${probes.mock.callCount()}`);
  assert.equal(closes.mock.callCount(), threads.length);
  assert.equal(active, 0);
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

test('M4/M5: a moved child keeps its starter but only the child can receive the answer', async t => {
  const starter = row('T-origin', 'idle'), moved = row('T-moved', 'idle');
  const child = { ...row('T-tile-child', 'tool_use'), parentThreadID: moved.id,
    statusMessage: { text: 'Which tile?', waitingOnInput: true, updatedAt: new Date().toISOString() } };
  const threads = [starter, moved, child];
  const content = [{ type: 'text', text: 'Which tile?' }];
  const messages: object[] = [
    { role: 'user', meta: { fromExecutorThreadID: starter.id } },
    { role: 'assistant', protocolMessageID: 'M-tile', state: { type: 'complete', stopReason: 'end_turn' }, content },
  ];
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: threads }));
  t.mock.method(amp, 'messagesPage', async (id: string, from: number, limit: number) => ({ messages: id === child.id ? messages.slice(from, from + limit) : [], nextMessageIndex: null }));
  let mode = 'pending';
  const attempts: string[] = [];
  t.mock.method(ThreadSocket.prototype, 'call', async function(this: InstanceType<typeof ThreadSocket>, fn: Function) {
    if (mode === 'unknown') throw Error('offline');
    return fn({ log: [snapshot(mode === 'pending')], mode: () => 'gpt',
      sendBlocks: async (blocks: object[], _: string, options: { messageId: string }) => {
        attempts.push(this.threadId);
        assert.deepEqual(blocks, [{ type: 'text', text: 'Coral' }]);
        messages.push({ role: 'user', protocolMessageID: options.messageId, content: blocks });
      } });
  });
  const service = cueKnowledge(), directions = cueDirections();
  let r = await service.read();
  await service.change(r.generation, r.record.revision, { kind: 'subject', subject: { id: 'sample', title: 'Sample', project: null } });
  r = await service.read();
  await service.change(r.generation, r.record.revision, { kind: 'ask', id: 'ask-sample', subject: 'sample', content: {
    question: 'Which tile?', summary: 'Tile sample.', blocking: null, dueAt: null,
    sources: [{ thread: child.id, message: 'M-tile', hash: cueSourceHash(JSON.stringify(content)) }],
  } });
  const input = { ask: 'ask-sample', text: 'Coral' };
  const { legs } = await directions.plan(input);
  assert.deepEqual(legs, [{ destination: child.id, text: input.text }]);
  r = await service.read();
  const send = { ...input, generation: r.generation, revision: r.record.revision, id: 'd-sample-000000000000001', corrects: null, legs };
  for (mode of ['pending', 'unknown']) {
    const item = (await sidebar()).work.find(w => w.id === child.id)!;
    assert.deepEqual(item.starter, { id: starter.id, title: starter.title });
    assert.equal(item.startedBy, moved.id);
    assert.equal(item.dialog, mode);
    await assert.rejects(directions.send(send), (e: any) => e.code === 'CHECK_DIALOG');
  }
  mode = 'clear';
  for (const destination of [starter.id, moved.id]) {
    await assert.rejects(directions.send({ ...send, legs: [{ destination, text: input.text }] }), (e: any) => e.status === 400);
  }
  assert.deepEqual(attempts, []);
  await directions.send(send);
  await t.waitFor(async () => {
    const view = await directions.view(input.ask);
    assert.equal(view.directions.find(d => d.id === send.id)?.legs[0].state, 'received');
  }, { interval: 250, timeout: 10000 });
  assert.deepEqual(attempts, [child.id]);
});
