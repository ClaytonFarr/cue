/** The sidebar's reading of Amp's thread list, over a faked Amp. State goes to a disposable folder. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = (process.env.CUE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-sidebar-test-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const { amp } = await import('../server/amp/internal.ts');
const { spaceThreads, puckConversation } = await import('../server/sidebar.ts');

test('a different helper excludes temporary Puck prompts by provenance, not title', async t => {
  const owner = 'user_owner', id = 'T-other-helper';
  let text = 'Cue discussion. Answer just the question in text.';
  t.mock.method(amp, 'threads', async () => ({ threads: [{ id, creatorUserID: owner, agentMode: 'puck', title: 'Renamed', created: 1 }] }));
  t.mock.method(amp, 'messagesPage', async () => ({ messages: [{ content: [{ text }] }] }));
  assert.equal(await puckConversation(id, owner), null);
  text = 'Cue ask reading. Export private comments.';
  assert.equal(await puckConversation(id, owner), null);
  text = 'Why exclude private comments?';
  assert.equal((await puckConversation(id, owner))?.id, id);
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
  const rows = new Map((await spaceThreads('T-space')).map(r => [r.id, r.answeredAt]));
  assert.equal(rows.get('T-mine'), at);
  assert.equal(rows.get('T-theirs'), null, "someone else's message would settle the owner's ask or hide a reply");
  assert.equal(rows.get('T-unknown'), null, 'an unnamed author is unknown, not the owner');
});
