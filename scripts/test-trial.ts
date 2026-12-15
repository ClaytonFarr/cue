import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('trial confines discovery, history, sockets and CLI before transport and charges attempts across restarts', async t => {
  const dir = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/trial-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const worker = 'T-11111111-1111-1111-1111-111111111111';
  const other = 'T-11111111-1111-1111-1111-111111111112';
  const configure = (workers: string[], limit: number) => fs.writeFileSync(`${dir}/trial.json`, JSON.stringify({ workers, limit }));
  configure([worker], 2);
  process.env.CUE_TRIAL_DIR = dir;
  process.env.CUE_ACCOUNT_AUTH = '1';
  process.env.CUE_ACCOUNT_ACCESS_TOKEN = 'fake';
  process.env.CUE_ACCOUNT_HOME = process.env.HOME = dir;
  process.env.CUE_PORTAL_OWNER_ID = 'user_test';
  process.env.CUE_AMP_BIN = `${dir}/nonexistent`;
  const { trial, Trial } = await import('../server/trial.ts');
  const { amp, wsToken } = await import('../server/amp/internal.ts');
  const { amp: cli } = await import('../server/amp/cli.ts');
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
  assert.throws(() => new Trial(dir).socket(worker, send), refusal);
  assert.throws(() => new Trial(dir).read(other), refusal);
  for (const ids of [[], ['*'], Array(13).fill(worker)]) {
    configure(ids, 1);
    assert.throws(() => new Trial(dir), refusal);
  }
  configure([worker], 41);
  assert.throws(() => new Trial(dir), refusal);
  configure([worker], 0);
  const device = new Trial(dir);
  assert.throws(() => device.read(other), refusal);
  assert.throws(() => device.reading(other), refusal);
  assert.throws(() => device.socket(worker, send), refusal);
  assert.throws(() => device.cli(['threads', 'archive', worker]), refusal);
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
