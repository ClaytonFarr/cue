import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const home = process.env.CUE_HOME = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/m4-'));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
process.env.CUE_AMP_BIN = path.join(home, 'amp');
process.env.CUE_CLI_SECRETS = path.join(home, 'unused');
process.env.AMP_API_KEY = 'fake';
fs.writeFileSync(process.env.CUE_AMP_BIN, `#!/bin/sh
case "$1" in account) echo '* (user_owner)';; projects) echo '[]';; *) exit 1;; esac
`, { mode: 0o700 });
const { amp } = await import('../server/amp/internal.ts');
const { sidebar, spaceThreads, trialAnswerAt } = await import('../server/sidebar.ts');
const { ownWords, lastReply } = await import('../server/amp/history.ts');
const owner = 'user_owner', at = 1800000000000, iso = new Date(at).toISOString();
const text = [{ type: 'text', text: 'Use slate.' }];
const variants = {
  direct: {}, relay: { fromExecutorThreadID: 'T-other' }, tool: { fromToolUseID: 'tool' },
  schedule: { fromAutomation: true }, teammate: { fromUserID: 'user_else' }, unavailable: {},
};
const message = (meta: object) => ({ role: 'user', protocolMessageID: 'M', content: text, meta: { sentAt: at, fromUserID: owner, ...meta } });

test('non-trial: first turn identifies the starter, not a later relay or placement', async t => {
  const starts = new Map([['child', 'S'], ['grandchild', 'child'], ['other', 'P']]);
  const threads = ['S', 'P', 'child', 'grandchild', 'other', 'personal', 'missing', 'loop1', 'loop2'].map(id => ({
    id, title: id, creatorUserID: owner, created: 1, agentMode: id === 'S' ? 'project-puck' : 'gpt',
    parentThreadID: ({ grandchild: 'child', loop1: 'loop2', loop2: 'loop1' } as Record<string, string>)[id],
    statusMessage: { text: 'Which tile?', waitingOnInput: true, updatedAt: iso },
  }));
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: threads, sourceThreadAncestors: { child: ['P'], personal: ['P'] } }));
  t.mock.method(amp, 'startedThreads', async () => [{ threadID: 'child' }]);
  t.mock.method(amp, 'messagesPage', async (id: string, from: number, limit: number) => {
    if (id === 'missing') throw Error('offline');
    const turns = [message({ fromExecutorThreadID: starts.get(id) }), message({ fromExecutorThreadID: 'P' })];
    return { messages: turns.slice(from, from + limit), nextMessageIndex: null };
  });
  const { work } = await sidebar();
  assert.equal(work.length, threads.length);
  for (const w of work) assert.deepEqual(Reflect.get(w, 'starter'), starts.has(w.id) ? { id: starts.get(w.id), title: starts.get(w.id) } : undefined, w.id);
});

test('identical words on Space workers: only a direct owner turn clears the wait', async t => {
  const before = new Date(at - 1000).toISOString();
  const workers = Object.entries(variants).map(([id, meta]) => ({ id, creatorUserID: owner, created: 1, parentThreadID: 'space', messageCount: 1,
    statusMessage: { text: 'Which tile?', waitingOnInput: true, updatedAt: before },
    meta: { lastUserMessageAt: iso, lastUserMessageBy: message(meta).meta.fromUserID, lastKnownAgentState: { state: 'idle', updatedAt: before } } }));
  t.mock.method(amp, 'threads', async () => ({ threads: workers }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: workers }));
  t.mock.method(amp, 'startedThreads', async () => workers.map(w => ({ threadID: w.id })));
  t.mock.method(amp, 'messagesPage', async (id: keyof typeof variants) => {
    if (id === 'unavailable') throw Error('offline');
    return { messages: [message(variants[id])], nextMessageIndex: null };
  });
  const rows = await spaceThreads('space');
  assert.equal(rows.length, workers.length);
  for (const w of rows) {
    assert.equal(w.asking, w.id === 'direct' ? null : 'Which tile?', w.id);
    assert.equal(w.answeredAt, w.id === 'direct' ? iso : null, w.id);
  }
});

test('same text: trial and cross-work settlement exclude relays and automation, independent of starter', async t => {
  const turns = Object.entries(variants).filter(([k]) => k !== 'unavailable').map(([id, meta]) => ({ ...message(meta), protocolMessageID: id }));
  const history = [message({ fromExecutorThreadID: 'T-space', sentAt: at - 5000 }), ...turns];
  t.mock.method(amp, 'messagesPage', async (_: string, from: number, limit: number) => ({ messages: history.slice(from, from + limit), nextMessageIndex: null }));
  assert.deepEqual((await ownWords('worker', owner, at - 1, at)).map(w => w.message), ['direct']);
  for (const m of turns) {
    assert.equal(trialAnswerAt([m], owner, 'worker'), m.protocolMessageID === 'direct' ? iso : undefined, m.protocolMessageID);
    history.splice(1, history.length, m, { role: 'assistant', state: { type: 'complete' }, content: text, protocolMessageID: 'reply' } as any);
    assert.equal(Boolean((await lastReply('worker'))?.relay), ['relay', 'tool'].includes(m.protocolMessageID));
  }
});
