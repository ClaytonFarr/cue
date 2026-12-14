/** The sidebar's reading of Amp's thread list, over a faked Amp. State goes to a disposable folder. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { localRecipientReview, reviewScope } from '../ui/lib/cue-scope.ts';

const parent = path.resolve('.amp/in/orb-backup');
fs.mkdirSync(parent, { recursive: true });
const home = (process.env.CUE_HOME = fs.mkdtempSync(path.join(parent, 'cue-sidebar-test-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
process.env.CUE_AMP_BIN = path.join(home, 'amp');
process.env.CUE_CLI_SECRETS = path.join(home, 'missing');
process.env.AMP_API_KEY = 'fake-sidebar-only';
fs.writeFileSync(process.env.CUE_AMP_BIN, `#!/bin/sh
case "$*" in
  'account list') echo '* Test (user_owner)' ;;
  'projects list --json') echo '[]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
const { amp } = await import('../server/amp/internal.ts');
const { sidebar, spaceThreads, puckConversation } = await import('../server/sidebar.ts');
process.env.PATH = home; // No system Keychain or real CLI.

test('normal sidebar → local review separates ownership, links and audience without loading histories', async t => {
  const owner = 'user_owner';
  const chat = (id: string) => ({ id, creatorUserID: owner, created: 1, archived: false, agentMode: 'smart', title: id, visibility: 'private' });
  const threads = [chat('worker'), chat('parent'), { ...chat('child'), parentThreadID: 'parent' },
    { ...chat('manual'), parentSetByUser: true, parentThreadID: 'space' },
    { ...chat('space'), agentMode: 'project-puck', visibility: 'workspace', sharedUserIDs: ['private-member'] },
    { ...chat('shared'), multiplayerExpiresAt: 123 }, chat('nested'),
    { ...chat('foreign'), creatorUserID: 'user_other', title: 'private-title', agentMode: 'project-puck' },
    { ...chat('pinned'), parentThreadID: 'foreign', pinned: true },
    { ...chat('unknown'), creatorUserID: undefined, title: 'private-unknown' }, chat('conflict')];
  const recentThreads = threads.map(row => row.id === 'conflict' ? { ...row, creatorUserID: 'user_other', statusMessage: { text: 'private-status' } } :
    row.id === 'child' ? { ...row, statusMessage: { waitingOnInput: true } } : row);
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads, recentThreadsHasMore: false }));
  const children = t.mock.method(amp, 'startedThreads', async () => [{ threadID: 'nested' }]);
  const history = t.mock.method(amp, 'messagesPage', async () => assert.fail('unexpected history'));
  const snapshot = await sidebar();
  assert.deepEqual(children.mock.calls.map(c => c.arguments[0]), ['space']);
  assert.equal(history.mock.callCount(), 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-|user_other/);
  assert.equal(snapshot.coverage.excludedForeign, 2);
  assert.equal(snapshot.coverage.excludedUnknown, 1);
  const work = snapshot.work;
  const row = (id: string) => work.find(r => r.id === id)!;
  assert.equal(row('worker').standalone, true);
  assert.equal(row('worker').family?.visibility, 'private');
  assert.equal(row('space').family?.visibility, 'non-private');
  assert.equal(row('space').sharing, true);
  assert.equal(row('shared').family?.multiplayer, true);
  assert.equal(row('manual').handAdded, true);
  assert.deepEqual(row('manual').family?.spaceLinks, ['space']);
  assert.deepEqual(row('nested').family?.spaceLinks, ['space']);
  assert.equal(row('pinned').family?.foreignLink, true);
  assert.deepEqual([...reviewScope(work, 'parent', owner).plainParents], ['parent']);
  assert.deepEqual(row('child').family?.plainParents, ['parent']);
  assert.equal(row('child').waitingOnInput, true);
  const draft = localRecipientReview(work, threads.map(r => r.id).join('\n'), 'Wait', owner)!;
  assert.deepEqual(draft.missing, ['foreign', 'unknown', 'conflict']);
  assert.equal(draft.eligible, false);
  for (const { family } of draft.observed) {
    assert.equal(family?.responsibility, 'unknown');
    assert.equal(family?.members, 'unknown');
    assert.equal(family?.slack, 'unknown');
  }

  // Removing an unverified Space must not turn possible members into
  // independent work. Changing only a linked row must invalidate the draft.
  const before = localRecipientReview(work, 'parent', 'Wait', owner);
  recentThreads.find(r => r.id === 'child')!.visibility = 'workspace';
  const changed = await sidebar();
  assert.equal(changed.work.find(r => r.id === 'child')?.family?.visibility, 'conflicting');
  assert.notDeepEqual(localRecipientReview(changed.work, 'parent', 'Wait', owner), before);
  recentThreads.push({ ...chat('foreign'), agentMode: 'project-puck' });
  const reversed = await sidebar();
  assert.equal(reversed.relationshipsComplete, false);
  assert.ok(reversed.work.every(r => !r.standalone && r.id !== 'foreign'));
  recentThreads.pop();
  threads.find(r => r.id === 'unknown')!.agentMode = 'project-puck';
  const incomplete = await sidebar();
  assert.equal(incomplete.relationshipsComplete, false);
  assert.ok(incomplete.work.every(r => !r.standalone));
  assert.equal(children.mock.callCount(), 1);
});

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
