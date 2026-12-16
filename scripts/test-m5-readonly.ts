import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('a zero-send trial labels tool use unknown without opening a socket', async t => {
  const dir = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/m5-readonly-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const id = 'T-11111111-1111-1111-1111-111111111111';
  const idle = 'T-22222222-2222-2222-2222-222222222222';
  const worker = { id, creatorUserID: 'user_fixture', created: 1, agentMode: 'gpt' };
  process.env.CUE_TRIAL_DIR = process.env.CUE_HOME = dir;
  process.env.CUE_ACCOUNT_AUTH = '1';
  process.env.CUE_ACCOUNT_ACCESS_TOKEN = 'fake';
  process.env.CUE_ACCOUNT_HOME = process.env.HOME = dir;
  process.env.CUE_PORTAL_OWNER_ID = worker.creatorUserID;
  process.env.CUE_AMP_BIN = `${dir}/amp`;
  fs.writeFileSync(`${dir}/trial.json`, JSON.stringify({ workers: [id, idle], limit: 0 }));
  fs.writeFileSync(process.env.CUE_AMP_BIN, `#!/bin/sh
if [ "$3" = '${idle}' ]; then
echo '${JSON.stringify({ id: idle, messages: [], meta: { lastKnownAgentState: { state: 'idle' } } })}'
else
echo '${JSON.stringify({ id, messages: [], meta: { lastKnownAgentState: { state: 'tool_use' } } })}'
fi
`, { mode: 0o700 });
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { method } = JSON.parse(init.body);
    assert.ok(['getUserInfo', 'listThreads'].includes(method));
    return Response.json({ ok: true, result: method === 'getUserInfo' ? { id: worker.creatorUserID } : { threads: [worker, { ...worker, id: idle }] } });
  });
  const { initializeAccountAuth } = await import('../server/account-auth.ts');
  await initializeAccountAuth();
  const { ThreadSocket } = await import('../server/amp/threadSocket.ts');
  const { sidebar } = await import('../server/sidebar.ts');
  const socket = t.mock.method(ThreadSocket.prototype, 'call', async () => { throw Error('unexpected socket'); });
  const { work } = await sidebar();
  assert.equal(work[0].state, 'tool_use');
  assert.equal(work[1].state, 'idle');
  assert.equal(Reflect.get(work[1], 'dialog'), undefined);
  assert.equal(socket.mock.callCount(), 0);
  assert.equal(Reflect.get(work[0], 'dialog'), 'unknown');
});
