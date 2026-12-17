import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fixture } from './trial-fixture.ts';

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
  process.env.CUE_TRIAL_BUILD = 'a'.repeat(40);
  fixture(dir, [id, idle], true, undefined, worker.creatorUserID);
  let v = 1;
  const pages: number[] = [];
  const turn = { role: 'assistant', state: { type: 'complete', stopReason: 'tool_use' }, protocolMessageID: 'call',
    content: [{ type: 'tool_use', name: 'set_thread_status', id: 'tool', input: { status: 'Which?', waiting_on_input: true } }] };
  const history: any[] = [turn, { role: 'user', protocolMessageID: 'result', content: [{ type: 'tool_result', toolUseID: 'tool', run: { status: 'done', result: { status: 'Which?' } } }] },
    { role: 'assistant', protocolMessageID: 'reply', content: [], state: { type: 'complete', stopReason: 'end_turn' } }];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { method, params } = JSON.parse(init.body);
    if (method === 'getThreadMessagesPage') {
      pages.push(params.fromIndex);
      const messages = (params.thread === id ? [turn] : history).slice(params.fromIndex, params.fromIndex + params.limit);
      return Response.json({ ok: true, result: { messages, nextMessageIndex: null } });
    }
    assert.ok(['getUserInfo', 'listThreads'].includes(method));
    return Response.json({ ok: true, result: method === 'getUserInfo' ? { id: worker.creatorUserID } : { threads: [{ ...worker, v: 1 }, { ...worker, id: idle, v }] } });
  });
  const { initializeAccountAuth } = await import('../server/account-auth.ts');
  await initializeAccountAuth();
  const { startPuck, wsToken, amp } = await import('../server/amp/internal.ts');
  const before = globalThis.fetch;
  globalThis.fetch = async () => { throw Error('Unexpected transport'); };
  await assert.rejects(startPuck(), { status: 403 });
  await assert.rejects(wsToken(id), { status: 403 });
  await assert.rejects(amp.update(id, { title: 'Cue (background)' }), { status: 403 });
  globalThis.fetch = before;
  const { ThreadSocket } = await import('../server/amp/threadSocket.ts');
  const { sidebar } = await import('../server/sidebar.ts');
  const socket = t.mock.method(ThreadSocket.prototype, 'call', async () => { throw Error('unexpected socket'); });
  const { work } = await sidebar();
  assert.equal(work[0].state, 'tool_use');
  assert.equal(work[1].state, 'idle');
  assert.equal(Reflect.get(work[1], 'dialog'), undefined);
  assert.equal(socket.mock.callCount(), 0);
  assert.equal(Reflect.get(work[0], 'dialog'), 'unknown');
  assert.equal(work[0].asking, null, 'unconfirmed tool call');
  assert.equal(work[1].asking, 'Which?');
  const { lastReply, sourceAt } = await import('../server/amp/history.ts');
  assert.equal((await lastReply(idle))?.message, 'reply');
  await sidebar(new Map());
  assert.deepEqual(pages, [0, 0], 'unchanged version and report share discovery');
  history.push({ role: 'user', protocolMessageID: 'answer', content: [{ type: 'text', text: 'Yes' }] });
  v++;
  assert.equal((await sidebar(new Map())).work[1].asking, null, 'old status cannot carry forward');
  assert.deepEqual(pages, [0, 0, 2]);
  history[2].protocolMessageID = 'replaced';
  assert.equal(await sourceAt(idle, 'reply'), undefined, 'dispatch never trusts discovery');
  assert.equal(pages.at(-1), 2);
  history.splice(1);
  v++;
  assert.equal((await sidebar(new Map())).work[1].state, 'tool_use');
  assert.deepEqual(pages.slice(-2), [3, 0], 'rewind invalidates cursor');
});
