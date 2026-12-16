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
const { cueStale } = await import('../server/cue-producer.ts');
const owner = 'user_owner', at = 1800000000000, iso = new Date(at).toISOString();
const text = [{ type: 'text', text: 'Use slate.' }];
const variants = {
  direct: {}, relay: { fromExecutorThreadID: 'T-other' }, tool: { fromToolUseID: 'tool' },
  schedule: { fromAutomation: true }, subagent: { fromSubagentToolUseID: 'sub' }, teammate: { fromUserID: 'user_else' }, unavailable: {},
};
const message = (meta: object) => ({ role: 'user', protocolMessageID: 'M', content: text, meta: { sentAt: at, fromUserID: owner, ...meta } });

test('non-trial: first turn identifies the starter, not a later relay or placement', async t => {
  const starts = new Map([['child', 'S'], ['grandchild', 'child'], ['other', 'P'], ['loop1', 'loop2'], ['loop2', 'loop1'], ['excluded', 'outside']]);
  const threads = ['S', 'moved', 'P', 'personal', 'missing', ...starts.keys()].map(id => ({
    id, title: `Title ${id}`, creatorUserID: owner, created: 1, agentMode: ['S', 'moved'].includes(id) ? 'project-puck' : 'gpt',
    joinedSpaceThreadID: id === 'child' ? 'moved' : undefined,
    parentThreadID: ({ child: 'moved', grandchild: 'child', loop1: 'loop2', loop2: 'loop1' } as Record<string, string>)[id],
    statusMessage: { text: 'Which tile?', waitingOnInput: true, updatedAt: iso },
  }));
  t.mock.method(amp, 'threads', async () => ({ threads }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: threads, sourceThreadAncestors: { child: ['P'], personal: ['P'] } }));
  t.mock.method(amp, 'startedThreads', async (id: string) => id === 'moved' ? [{ threadID: 'child' }] : []);
  const calls: string[] = [];
  t.mock.method(amp, 'messagesPage', async (id: string, from: number, limit: number) => {
    calls.push(`${id}:${from}:${limit}`);
    if (id === 'missing') throw Error('offline');
    const turns = [message({ fromExecutorThreadID: starts.get(id) }), message({ fromExecutorThreadID: 'P' })];
    return { messages: turns.slice(from, from + limit), nextMessageIndex: null };
  });
  const { work } = await sidebar();
  assert.equal(work.length, threads.length);
  const starter = (id: string) => Reflect.get(work.find(w => w.id === id)!, 'starter');
  for (const w of work) {
    const id = starts.get(w.id);
    assert.deepEqual(starter(w.id), id && id !== 'outside' ? { id, title: `Title ${id}` } : undefined, w.id);
  }
  assert.equal(starter(starter('grandchild').id).id, 'S');
  await sidebar();
  assert(!calls.some(c => c.startsWith('outside:')));
  assert.deepEqual(calls.filter(c => c.startsWith('child:')), ['child:0:1']);
});

test('identical words on Space workers: only a direct owner turn clears the wait', async t => {
  const before = new Date(at - 1000).toISOString();
  const workers = Object.entries(variants).map(([id, meta]) => ({ id, creatorUserID: owner, created: 1, parentThreadID: 'space', messageCount: 10000,
    statusMessage: { text: 'Which tile?', waitingOnInput: true, updatedAt: before },
    meta: { lastUserMessageAt: iso, lastUserMessageBy: message(meta).meta.fromUserID, lastKnownAgentState: { state: 'idle', updatedAt: before } } }));
  t.mock.method(amp, 'threads', async () => ({ threads: workers }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: workers }));
  t.mock.method(amp, 'startedThreads', async () => workers.map(w => ({ threadID: w.id })));
  const reads: number[][] = [];
  t.mock.method(amp, 'messagesPage', async (id: keyof typeof variants, from: number, limit: number) => {
    reads.push([from, limit]);
    if (id === 'unavailable') throw Error('offline');
    if (from === 0) return { messages: [message({ fromExecutorThreadID: 'space' })], nextMessageIndex: 1 };
    return { messages: [message(variants[id])], nextMessageIndex: null };
  });
  for (const rows of [(await sidebar()).work, await spaceThreads('space')]) {
    assert.equal(rows.length, workers.length);
    for (const w of rows) {
      assert.equal(w.asking, w.id === 'direct' ? null : 'Which tile?', w.id);
      assert.equal(w.answeredAt, w.id === 'direct' ? iso : null, w.id);
    }
    const asks = rows.map(w => ({ id: w.id, state: 'open', openedAt: at - 1000, sources: [{ thread: w.id, message: 'ask' }] })) as Parameters<typeof cueStale>[0]['asks'];
    const now = new Map(rows.map(w => [w.id, { gone: false, answeredAt: w.answeredAt ?? null, latest: { message: 'new-reply', at: new Date(at + 1000).toISOString() } }]));
    assert.deepEqual(cueStale({ asks, directions: [] }, now).map(a => a.id), ['direct']);
  }
  assert(reads.length <= workers.length * 3);
  assert(reads.every(([from, limit]) => from === 0 ? limit === 1 : from >= 9900 && limit <= 100));
});

test('authorless Cue answer requires an exact received ID on the same worker and no relay', async t => {
  const workers = ['received', 'relay-copy', 'wrong-worker', 'wrong-id', 'other-author', 'ambiguous'].map(id => ({
    id, creatorUserID: owner, created: 1, messageCount: 60, v: 70,
    meta: { lastUserMessageAt: iso, lastUserMessageBy: id === 'received' ? undefined : owner,
      lastKnownAgentState: { state: 'idle', updatedAt: new Date(at + 5000).toISOString() } },
  }));
  const open = new Set(workers.map(w => w.id));
  const receipts = new Map(workers.map(w => [`M-${w.id}`, w.id]));
  t.mock.method(amp, 'threads', async () => ({ threads: workers }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: workers }));
  let tails = 0;
  t.mock.method(amp, 'messagesPage', async (id: string, from: number) => {
    if (!from) return { messages: [message({})], nextMessageIndex: 1 };
    tails++;
    const protocolMessageID = id === 'wrong-worker' ? 'M-received' : id === 'wrong-id' ? 'unconfirmed' : `M-${id}`;
    const meta = { sentAt: at, ...(id === 'relay-copy' ? { fromExecutorThreadID: 'parent' } : id === 'other-author' ? { fromUserID: 'user_else' } : {}) };
    const messages = [{ role: 'user', protocolMessageID, meta, content: text }];
    if (id === 'ambiguous') messages.push(message({ fromExecutorThreadID: 'parent' }));
    return { messages, nextMessageIndex: null };
  });
  const check = async (seen: Map<string, string>) => (await sidebar(seen, open)).work.filter(w => w.answeredAt === iso).map(w => w.id);
  assert.deepEqual(await check(new Map()), []);
  assert.deepEqual(await check(receipts), ['received']);
  const reads = tails;
  assert.deepEqual(await check(receipts), ['received']);
  assert.equal(tails, reads, 'unchanged turns should not require another read');
  assert.deepEqual(await check(new Map()), [], 'never cache authorization');
});

test('a later relay in the same thread cannot inherit an earlier direct answer', async t => {
  const row = { id: 'changed', creatorUserID: owner, created: 1, messageCount: 55, v: 90,
    meta: { lastUserMessageAt: iso, lastUserMessageBy: owner } };
  t.mock.method(amp, 'threads', async () => ({ threads: [row] }));
  t.mock.method(amp, 'sidebar', async () => ({ recentThreads: [row] }));
  let tails = 0;
  t.mock.method(amp, 'messagesPage', async (_: string, from: number) => {
    if (!from) return { messages: [message({})], nextMessageIndex: 1 };
    tails++;
    const sentAt = Date.parse(row.meta.lastUserMessageAt);
    const relay = row.v !== 90 || sentAt !== at;
    return { messages: [message({ sentAt, ...(relay ? { fromExecutorThreadID: 'other' } : {}) })], nextMessageIndex: null };
  });
  const answer = async () => (await sidebar(undefined, new Set([row.id]))).work[0].answeredAt;
  assert.equal(await answer(), iso);
  assert.equal(await answer(), iso);
  assert.equal(tails, 1);
  row.meta.lastUserMessageAt = new Date(at + 1000).toISOString();
  assert.equal(await answer(), null);
  assert.equal(tails, 2);
  row.meta.lastUserMessageAt = iso;
  assert.equal(await answer(), iso);
  row.v++;
  assert.equal(await answer(), null);
  assert.equal(tails, 4);
});

test('same text: trial and cross-work settlement exclude relays and automation, independent of starter', async t => {
  const turns = Object.entries(variants).filter(([k]) => k !== 'unavailable').map(([id, meta]) => ({ ...message(meta), protocolMessageID: id }));
  const history = [message({ fromExecutorThreadID: 'T-space', sentAt: at - 5000 }), ...turns];
  t.mock.method(amp, 'messagesPage', async (_: string, from: number, limit: number) => ({ messages: history.slice(from, from + limit), nextMessageIndex: null }));
  assert.deepEqual((await ownWords('worker', owner, at - 1, at)).map(w => w.message), ['direct']);
  for (const m of turns) {
    assert.equal(trialAnswerAt([m], owner, 'worker'), m.protocolMessageID === 'direct' ? iso : undefined, m.protocolMessageID);
    history.splice(1, history.length, m, { role: 'assistant', state: { type: 'complete' }, content: text, protocolMessageID: 'reply' } as any);
    // A subagent result is not a new prompt. The reply still answers the Space's initial relay.
    assert.equal(Boolean((await lastReply('worker'))?.relay), ['relay', 'tool', 'subagent'].includes(m.protocolMessageID), m.protocolMessageID);
  }
});
