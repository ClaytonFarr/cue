import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fixture } from './trial-fixture.ts';

test('trial verifies creation, confines transport and pauses overlapping helpers on spikes', async t => {
  const dir = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/trial-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const worker = 'T-11111111-1111-1111-1111-111111111111';
  const other = 'T-11111111-1111-1111-1111-111111111112';
  fixture(dir, [worker]);
  process.env.CUE_TRIAL_BUILD = 'a'.repeat(40);
  process.env.CUE_TRIAL_DIR = dir;
  process.env.CUE_ACCOUNT_AUTH = '1';
  process.env.CUE_ACCOUNT_ACCESS_TOKEN = 'fake';
  process.env.CUE_ACCOUNT_HOME = process.env.HOME = dir;
  process.env.CUE_PORTAL_OWNER_ID = 'user_test';
  process.env.CUE_AMP_BIN = `${dir}/nonexistent`;
  const { trial, Trial, seal, spaceChild } = await import('../server/trial.ts');
  const { amp, wsToken, internal } = await import('../server/amp/internal.ts');
  const { amp: cli, newRunnerChat } = await import('../server/amp/cli.ts');
  const { initializeAccountAuth } = await import('../server/account-auth.ts');
  let calls = 0, result = worker;
  globalThis.fetch = async (_, init) => {
    calls++;
    const { method, params } = JSON.parse(String(init?.body));
    if (method === 'getUserInfo') return Response.json({ ok: true, result: { id: 'user_test' } });
    assert.equal(method, 'listThreads');
    assert.deepEqual(params.threadIDs, [worker]);
    return Response.json({ ok: true, result: { threads: [{ id: result }] } });
  };
  await initializeAccountAuth();
  assert.deepEqual((await amp.sidebar()).recentThreads, [{ id: worker }]);
  assert.deepEqual(await amp.threads({ limit: 1, threadIDs: [] }), { threads: [] });
  const refusal = { status: 403 };
  await assert.rejects(internal('unknown', { thread: worker }), refusal);
  await assert.rejects(newRunnerChat('hello', dir), refusal);
  await assert.rejects(amp.threads({ limit: 2, threadIDs: [worker, other] }), refusal);
  await assert.rejects(amp.messagesPage(other, 0, 1), refusal);
  await assert.rejects(wsToken(other), refusal);
  await assert.rejects(cli(['threads', 'archive', worker]), refusal);
  await assert.rejects(cli(['threads', 'export', other]), refusal);
  await assert.rejects(cli(['threads', 'export', worker, other]), refusal);
  assert.equal(trial?.cli(['threads', 'export', worker]), undefined);
  assert.equal(await cli(['threads', 'search', 'puck:true', '--json']), '[]');
  assert.equal(calls, 2);
  result = other;
  await assert.rejects(amp.sidebar(), refusal);
  assert.ok(trial);
  const send = 'client_append_user_msg';
  assert.throws(() => trial.socket(other, send), refusal);
  assert.throws(() => trial.socket(worker, 'client_edit_message'), refusal);
  trial.socket(worker, send);
  trial.reading(other);
  trial.socket(other, send);
  new Trial(dir).socket(worker, send);
  assert.throws(() => new Trial(dir).read(other), refusal);
  assert.throws(() => trial.discussion(worker), refusal);
  assert.throws(() => trial.discussion(other.replace(/2$/, '3')), refusal);
  trial.discussion(other);
  new Trial(dir).read(other);
  new Trial(dir).socket(other, send);
  assert.equal(new Trial(dir).cli(['threads', 'archive', other]), undefined);
  fixture(dir, [worker.replace(/1$/, '4')]);
  assert.throws(() => new Trial(dir).read(other), refusal);
  assert.throws(() => new Trial(dir).cli(['threads', 'archive', other]), refusal);
  for (const ids of [['*'], [worker, worker]]) {
    fixture(dir, ids);
    assert.throws(() => new Trial(dir), refusal);
  }
  fixture(dir, [worker], false, 'b'.repeat(40));
  assert.throws(() => new Trial(dir), refusal);
  fixture(dir, [worker], false, undefined, 'user_other');
  assert.throws(() => new Trial(dir), refusal);
  fixture(dir, [worker], false, undefined, undefined, 'spaceMember');
  assert.throws(() => new Trial(dir), refusal);
  fixture(dir, [worker]);
  fs.writeFileSync(`${dir}/trial.json`, fs.readFileSync(`${dir}/trial.json`, 'utf8').replace(worker, other));
  assert.throws(() => new Trial(dir), refusal);
  fixture(dir, [worker], true);
  const device = new Trial(dir);
  assert.throws(() => device.read(other), refusal);
  assert.throws(() => device.reading(other), refusal);
  assert.throws(() => device.beginCreation('--create'), refusal);
  trial.beginCreation('--start');
  trial.endCreation('--create');
  assert.throws(() => trial.beginCreation('--dialog'), refusal);
  trial.endCreation('--start');
  trial.beginCreation('--dialog');
  trial.endCreation('--dialog');
  assert.throws(() => device.socket(worker, send), refusal);
  assert.throws(() => device.cli(['threads', 'archive', worker]), refusal);
  const call = { type: 'tool_use', name: 'create_thread', id: 'create' };
  const response = { type: 'tool_result', toolUseID: 'create', run: { status: 'done', result: { threadID: worker } } };
  for (const bad of [{ ...response, toolUseID: 'other' }, { ...response, run: { ...response.run, status: 'error' } },
    { ...response, run: { status: 'done', result: worker } }]) assert.throws(() => spaceChild(call, bad), refusal);
  assert.throws(() => spaceChild({ ...call, name: 'find_thread' }, response), refusal);
  for (const readOnly of [true, false]) {
    const record = { readOnly, created: [{ kind: 'createSpace', id: other, title: 'Test', response: { threadID: other } },
      { kind: 'spaceStart', space: other, id: worker, call, response }] };
    fs.writeFileSync(`${dir}/trial.json`, JSON.stringify({ record, signature: seal(record) }));
    const guard = new Trial(dir);
    const post = 'client_post_space_chat_message';
    assert.throws(() => guard.socket(other, post), refusal);
    assert.throws(() => guard.socket(worker, post), refusal);
    const args = process.argv;
    process.argv = [...args.slice(0, 2), '--start'];
    try {
      assert.throws(() => guard.socket(other, send), refusal);
      if (readOnly) assert.throws(() => guard.socket(other, post), refusal);
      else guard.socket(other, post);
    } finally { process.argv = args; }
  }
  fixture(dir, [worker]);
  const second = new Trial(dir);
  let now = Date.now() + 60000;
  t.mock.method(Date, 'now', () => now);
  for (let i = 0; i < 250; i++) { trial.socket(worker, send); now += 1000; }
  for (let i = 0; i < 120; i++) (i % 2 ? trial : second).socket(worker, send);
  assert.throws(() => second.socket(worker, send), { status: 429 });
  now += 3600000;
  assert.throws(() => trial.socket(worker, send), { status: 429 });
  assert.throws(() => new Trial(dir).socket(worker, send), { status: 429 });
});

test('trial dates an authorless answer by received ID and destination, never a relay or another worker', async () => {
  const { trialAnswerAt } = await import('../server/sidebar.ts');
  const receipts = new Map([['M-1', 'T-one']]);
  const answer = { role: 'user', protocolMessageID: 'M-1', meta: { sentAt: 123 } };
  assert.equal(trialAnswerAt([answer], 'me', 'T-one', receipts), new Date(123).toISOString());
  assert.equal(trialAnswerAt([answer], 'me', 'T-other', receipts), undefined);
  assert.equal(trialAnswerAt([answer], 'me', 'T-one', new Map()), undefined);
  const relay = { ...answer, meta: { sentAt: 456, fromExecutorThreadID: 'T-other', fromUserID: 'me' } };
  assert.equal(trialAnswerAt([relay], 'me', 'T-one', receipts), undefined);
});
