/** The sidebar's reading of Amp's thread list, over a faked Amp. State goes to a disposable folder. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = (process.env.CUE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-sidebar-test-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const { amp } = await import('../server/amp/internal.ts');
const { spaceThreads, pendingDialog, dialogState } = await import('../server/sidebar.ts');

test('cold resume waits for the dialog snapshot and releases its listener', async () => {
  const snapshot = { method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: { requests: [{ requestId: 'a', status: 'pending' }] } } } };
  const log: typeof snapshot[] = [];
  let released = false;
  const result = await dialogState({ log, subscribe(listener) {
    queueMicrotask(() => { log.push(snapshot); listener(snapshot); });
    return () => { released = true; return true; };
  } });
  assert.equal(result, 'pending');
  assert.equal(released, true);
});

test('only outstanding requests count, even after reconnect or a partial settlement', () => {
  const event = (name: string, data: unknown) => ({ method: 'plugin_message', params: { message: { event: `plugin.ui.${name}`, data } } });
  const request = { status: 'pending', requestId: 'one' };
  const log = [event('snapshot', { requests: [request] })];
  assert.equal(pendingDialog(log), true);
  log.push(event('request_added', { request: { ...request, requestId: 'two' } }), event('request_settled', { requestId: 'one' }));
  assert.equal(pendingDialog(log), true);
  log.push(event('request_removed', { request: { requestId: 'two' } }));
  assert.equal(pendingDialog(log), false);
  log.push(event('request_added', { request }), event('snapshot', { requests: [{ ...request, status: 'cancelled' }] }));
  assert.equal(pendingDialog(log), false);
});

test("another person's message in a shared thread is not the owner's answer", async t => {
  const owner = 'user_owner', at = '2026-12-08T12:00:00.000Z';
  const space = { id: 'T-space', title: 'Space', agentMode: 'project-puck', creatorUserID: owner, created: 0 };
  const kid = (id: string) => ({ id, title: id, agentMode: 'gpt', creatorUserID: owner, created: 0, parentThreadID: 'T-space' });
  const side = (id: string, by: string | undefined) => ({ ...kid(id), meta: { lastUserMessageAt: at, ...(by ? { lastUserMessageBy: by } : {}), lastKnownAgentState: { state: 'idle', messageID: 'M', updatedAt: at } } });
  const threads = [space, kid('T-mine'), kid('T-theirs'), kid('T-unknown')];
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: [space, side('T-mine', owner), side('T-theirs', 'user_other'), side('T-unknown', undefined)], recentThreadsHasMore: false }));
  t.mock.method(amp, 'startedThreads', async () => [{ threadID: 'T-mine' }, { threadID: 'T-theirs' }, { threadID: 'T-unknown' }]);
  t.mock.method(amp, 'messagesPage', async () => ({ messages: [{ role: 'user', meta: { sentAt: Date.parse(at), fromUserID: owner } }], nextMessageIndex: null }));
  const rows = new Map((await spaceThreads('T-space')).map(r => [r.id, r.answeredAt]));
  assert.equal(rows.get('T-mine'), at);
  assert.equal(rows.get('T-theirs'), null, "someone else's message would settle the owner's ask or hide a reply");
  assert.equal(rows.get('T-unknown'), null, 'an unnamed author is unknown, not the owner');
});
