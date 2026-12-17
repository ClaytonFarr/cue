import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { compare, controlMatches } from './workload.ts';

test('M3: catch up on a fresh profile and reject writes and recovery before any transport', async t => {
  const dir = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/observe-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const ref = 'a'.repeat(40), owner = 'user_test', id = 'T-11111111-1111-1111-1111-111111111111';
  const home = `${dir}/home`;
  fs.mkdirSync(home);
  fs.mkdirSync(`${dir}/running`);
  fs.writeFileSync(`${dir}/day`, JSON.stringify({ ref, start: Date.now() }));
  process.argv = [process.execPath, 'scripts/observe.ts', '--observe', ref, '1'];
  Object.assign(process.env, { HOME: home, CUE_ACCOUNT_HOME: home, CUE_HOME: `${dir}/app`, CUE_ACCOUNT_AUTH: '1',
    CUE_ACCOUNT_ACCESS_TOKEN: 'fake', CUE_PORTAL_OWNER_ID: owner, CUE_SENDING: '1', CUE_COORDINATOR_OPERATIONS: '1', CUE_AMP_BIN: `${dir}/missing` });
  const now = new Date().toISOString();
  t.mock.method(Date, 'now', () => Date.parse(now));
  const worker = { id, title: 'Private title', creatorUserID: owner, agentMode: 'smart', created: Date.now(), updatedAt: now,
    messageCount: 2, v: 1, statusMessage: { waitingOnInput: true, text: 'Pick one', updatedAt: now },
    meta: { lastKnownAgentState: { state: 'idle', messageID: 'M-2', updatedAt: now } } };
  const messages = [{ role: 'user', protocolMessageID: 'M-1', content: [{ type: 'text', text: 'Try' }] },
    { role: 'assistant', protocolMessageID: 'M-2', state: { type: 'complete' }, content: [{ type: 'text', text: 'Private question?' }] }];
  const calls: string[] = [];
  globalThis.fetch = async (_, init) => {
    const { method, params } = JSON.parse(String(init?.body));
    calls.push(method);
    const result = method === 'getUserInfo' ? { id: owner } : method === 'listThreads' ? { threads: [worker] } :
      method === 'listSidebarRecentThreads' ? { recentThreads: [worker], recentThreadsHasMore: false } :
      method === 'getThreadMessagesPage' ? { messages: messages.slice(params.fromIndex), nextMessageIndex: null } : assert.fail(method);
    return Response.json({ ok: true, result });
  };
  await import('./observe.ts');
  const raw = fs.readFileSync(`${dir}/sample-1.json`, 'utf8');
  assert(!raw.includes(id) && !raw.includes('Private'));
  const sample = JSON.parse(raw);
  assert.equal(sample.status, 501);
  assert.equal(sample.rows.length, 1);
  assert.equal(compare(sample.rows[0]).match, true);
  assert.equal(calls.filter(c => c === 'listSidebarRecentThreads').length, 2);
  const files = Array.from({ length: 3 }, (_, i) => {
    const file = `${dir}/fixture-${i}`;
    fs.writeFileSync(file, JSON.stringify({ ...sample, at: sample.at + i * 14400000, index: String(i + 1) }));
    return file;
  });
  const replay = () => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/replay-m3.ts', ...files], { encoding: 'utf8', env: { HOME: home } });
  assert.match(replay().stdout, /distinct 1 .*direct: 1/);
  fs.writeFileSync(files[0], JSON.stringify({ ...sample, status: 200 }));
  assert.equal(replay().status, 1);
  const { amp, startPuck, wsToken } = await import('../server/amp/internal.ts');
  const { threadSocket } = await import('../server/amp/threadSocket.ts');
  const { threadCommands, newRunnerChat } = await import('../server/amp/cli.ts');
  const { coordinatorOperations, cueDirections } = await import('../server/coordinator-service.ts');
  const before = calls.length;
  for (const action of [startPuck, () => wsToken(id), () => amp.markRead(id), () => amp.update(id, { title: 'change' }),
    () => threadCommands.archive(id), () => newRunnerChat('hi', home), () => threadSocket(id).open(),
    () => threadSocket(id).request('client_append_user_msg', {})]) await assert.rejects(async () => action(), { status: 403 });
  assert.throws(coordinatorOperations, { status: 501 });
  await cueDirections().check();
  assert.equal(calls.length, before);
  assert(!fs.existsSync(`${dir}/app/state/cue-directions`));
  const state = `${dir}/.local/state/cue-m3`;
  fs.mkdirSync(state, { recursive: true });
  const launch = () => spawnSync(process.execPath, ['scripts/observe.mjs', ref], { env: { HOME: dir }, encoding: 'utf8' });
  assert.notEqual(launch().status, 0);
  fs.writeFileSync(`${state}/day`, JSON.stringify({ ref, start: Date.now() - 86400000 }));
  assert.match(launch().stderr, /Outside the candidate sampling window/);
});

test('M3: independent wait, duplicate, stale, starter and control checks', () => {
  const ask = { source: 'turn' };
  const row = { mine: true, active: true, firstUser: true, listed: true, words: true, state: 'idle', flagged: true, set: 4, user: 3,
    finished: 5, turn: 'turn', asks: [ask], starter: 'p', starterMode: 'space' };
  assert.equal(compare(row).origin, 'space');
  assert.equal(compare({ ...row, starter: null }).origin, 'direct');
  assert.equal(compare({ ...row, user: 4 }).wait, false);
  assert.equal(compare({ ...row, user: 5 }).stale, 1);
  assert.equal(compare({ ...row, turn: 'next' }).miss, 'different turn');
  assert.equal(compare({ ...row, asks: [], listed: false }).miss, 'outside list');
  assert.equal(compare({ ...row, asks: [ask, ask] }).extra, 1);
  assert.equal(controlMatches([{ role: 'user', content: [{ text: 'marker' }] }, { role: 'user', messageId: 'M-1' }], 'marker', 'M-1'), 2);
});
