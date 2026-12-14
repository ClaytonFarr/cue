import assert from 'node:assert/strict';
import test from 'node:test';
import { amp } from '../server/amp/internal.ts';
import { ownWords } from '../server/amp/history.ts';
import type { Operation } from '../server/coordinator-journal.ts';
import { followups } from '../server/cue-followups.ts';
import { cueSourceHash, type CueDirection } from '../server/cue-store.ts';

const work = { id: 'T-work', title: 'Export', projectName: 'Files', projectId: 'P', updatedAt: '2026-12-11T12:00:00Z', finished: 'newest' };
const op: Operation = { id: 'op', recipient: work.id, messageId: 'parent', topic: 'topic', state: 'unconfirmed', payload: null, hash: '', created: 1, updated: 2 };
const direction: CueDirection = { id: 'd', ask: 'ask', text: 'Yes', question: null, createdAt: 1, corrects: null,
  legs: [{ operation: op.id, destination: work.id, text: 'Public only' }] };
const parent = { role: 'user', protocolMessageID: op.messageId, meta: { fromUserID: 'owner' }, content: [{ type: 'text', text: 'Public only' }] };
const reply = { role: 'assistant', messageId: 'reply', state: { type: 'complete' }, createdAt: '2026-12-04T12:00:00Z',
  content: [{ type: 'text', text: 'Exported 38.' }, { type: 'text', hidden: true, text: 'Hidden' }, { type: 'text', text: 'Send it?' }] };

test('without a decision only a received CLI turn with unchanged owner, ID, words and reviewed source links its report', async t => {
  const thread = 'T-00000000-0000-0000-0000-000000000011';
  const listed = { ...work, id: thread, standalone: true, ownerId: 'owner', updatedAt: '' };
  const prompt = { ...parent, protocolMessageID: 'M-prompt' };
  const prior = { ...reply, messageId: 'M-prior' };
  const id = 'cli-00000000-0000-0000-0000-000000000011-message';
  const receipt: Operation = { ...op, id, topic: id, recipient: thread, messageId: prompt.protocolMessageID, state: 'received',
    hash: cueSourceHash(JSON.stringify({ topic: id, recipient: thread, text: 'Public only', source: { thread, message: prior.messageId } })) };
  let messages: unknown[] = [parent, prior, prompt, reply];
  const page = t.mock.method(amp, 'messagesPage', async (destination: string) => {
    assert.equal(destination, thread);
    return { messages, nextMessageIndex: null };
  });
  const run = (change: Partial<Operation> = {}, item = listed) => followups('owner', [], [{ ...receipt, ...change }], [item]);
  for (const state of ['reserved', 'dispatching', 'unconfirmed', 'cancelled'] as const) assert.deepEqual(await run({ state }), []);
  assert.deepEqual(await run({ messageId: `pending:${id}` }), []);
  assert.deepEqual(await run({}, { ...listed, ownerId: 'other' }), []);
  assert.deepEqual(await run({}, { ...listed, standalone: false }), []);
  assert.equal(page.mock.callCount(), 0);
  assert.deepEqual((await run()).map(r => [r.message, r.replyTo]), [['reply', id]]);
  assert.deepEqual(await run({ messageId: 'M-wrong' }), []);
  for (const changed of [{ meta: {} }, { meta: { fromUserID: 'other' } }, { content: [{ type: 'text', text: 'Public only ' }] }]) {
    messages = [parent, prior, { ...prompt, ...changed }, reply];
    assert.deepEqual(await run(), []);
  }
  messages = [parent, { ...prior, messageId: 'M-replaced' }, prompt, reply];
  assert.deepEqual(await run(), []);
  messages = [parent, prior, prompt, { ...prompt, protocolMessageID: 'M-intervening' }, reply];
  assert.deepEqual(await run(), []);
  messages = [parent, prior, prompt, reply, prompt];
  await assert.rejects(run(), { code: 'CUE_INCOMPLETE_WORK' });
});

test('only personal messages can answer a decision in another thread', async t => {
  const messages = [{}, { fromAutomation: true }, { fromPuck: true }, { generatedByPlugin: true }, { fromSubagentToolUseID: 'tool' }]
    .map((origin, i) => ({ ...parent, protocolMessageID: `M-${i}`, meta: { ...parent.meta, sentAt: 50, ...origin } }));
  t.mock.method(amp, 'messagesPage', async (_id: string, from: number) => ({ messages: messages.slice(from), nextMessageIndex: null }));
  assert.deepEqual(await ownWords('T-personal', 'owner', 0, 51), [{ message: 'M-0', at: 50, text: 'Public only', first: true, previous: undefined }]);
});

test('the outside check keeps raw worker words and the preceding protocol ID across info rows', async t => {
  const prompt = { ...parent, meta: { ...parent.meta, sentAt: 50 }, content: [{ type: 'text', text: '  Public only ' }] };
  const messages = [{ role: 'info' }, prompt, { ...reply, messageId: 18, protocolMessageID: 'M-source' }, { role: 'info' },
    { ...prompt, protocolMessageID: 'M-next' }];
  t.mock.method(amp, 'messagesPage', async (_id: string, from: number) => ({ messages: messages.slice(from), nextMessageIndex: null }));
  assert.deepEqual(await ownWords('T-worker', 'owner', 0, 51), [
    { message: 'parent', at: 50, text: '  Public only ', first: true, previous: undefined },
    { message: 'M-next', at: 50, text: '  Public only ', first: false, previous: 'M-source' },
  ]);
});

test('a shared thread cannot reuse another account’s answer or a replaced prompt', async t => {
  const messages = [{ ...parent, meta: { ...parent.meta, sentAt: 50 } }];
  const page = t.mock.method(amp, 'messagesPage', async (_id: string, from: number) => ({ messages: messages.slice(from), nextMessageIndex: null }));
  const read = (owner: string, activity = 51) => ownWords('T-replaced', owner, 0, activity);
  assert.equal((await read('owner')).length, 1);
  const count = page.mock.callCount();
  assert.equal((await read('owner')).length, 1);
  assert.equal(page.mock.callCount(), count);
  assert.deepEqual(await read('teammate'), []);
  messages[0].meta.fromUserID = 'teammate';
  assert.deepEqual(await read('owner', 52), []);
  assert.equal((await read('teammate', 52)).length, 1);
});

test('late evidence after Not Sent triggers recovery even when a newer prompt displaced the reply', async t => {
  const messages = [parent, reply, { ...parent, protocolMessageID: 'newer' }];
  const page = t.mock.method(amp, 'messagesPage', async () => ({ messages, nextMessageIndex: null }));
  const recovered: string[] = [];
  const run = (notSent: number) => followups('owner', [direction], [{ ...op, state: 'cancelled', notSent }], [work], undefined,
    async thread => { recovered.push(thread); });
  assert.deepEqual(await run(0), []);
  assert.equal(page.mock.callCount(), 0);
  assert.deepEqual((await run(1)).map(r => r.message), ['reply']);
  assert.deepEqual(recovered, [work.id]);
});

test('one paged read for two operations, including a displaced reply before receipt and a newer reply', async t => {
  const messages = [parent, { ...reply, messageId: 'progress', content: [{ type: 'text', text: 'Starting' }, { type: 'tool_use' }] },
    { role: 'user', messageId: 'tool', content: [{ type: 'tool_result' }] }, { role: 'user', messageId: 'sub', meta: { fromSubagentToolUseID: 'tool' }, content: parent.content },
    reply, { ...parent, protocolMessageID: 'other' }, { ...reply, messageId: 'unrelated' },
    { ...parent, protocolMessageID: 'second' }, { ...reply, messageId: 'newest' }];
  const page = t.mock.method(amp, 'messagesPage', async (id: string, from: number) => {
    assert.equal(id, work.id);
    return { messages: messages.slice(from, from + 3), nextMessageIndex: from + 3 < messages.length ? from + 3 : null };
  });
  const second = { ...direction, legs: [{ ...direction.legs[0], operation: 'second-op' }] };
  const ops = [op, { ...op, id: 'second-op', messageId: 'second' }];
  const run = () => followups('owner', [direction, second], ops, [work, { ...work, id: 'T-unaffected' }]);
  const result = await run();
  const expected = { thread: work.id, title: work.title, project: { id: 'P', name: 'Files' }, message: 'reply', content: reply.content,
    text: 'Exported 38.\n\nSend it?', at: Date.parse(reply.createdAt), replyTo: op.id };
  assert.deepEqual(result, [expected, { ...expected, message: 'newest', replyTo: 'second-op' }]);
  ops[0] = { ...op, state: 'received' };
  assert.deepEqual(await run(), result);
  assert.equal(page.mock.callCount(), 3);
});

test('recover a displaced report under its source only when the exact answer has no author', async t => {
  const messageId = 'M-direction';
  const answer = { ...parent, protocolMessageID: messageId, messageId: 41, meta: {} };
  const later = { ...parent, protocolMessageID: 'M-later' };
  const messages = [answer, { ...reply, messageId: 42, protocolMessageID: 'M-blue' }, later];
  t.mock.method(amp, 'messagesPage', async () => ({ messages, nextMessageIndex: null }));
  const recovered: string[] = [];
  const run = () => followups('owner', [direction], [{ ...op, messageId, state: 'cancelled', notSent: 1 }],
    [{ ...work, updatedAt: '' }], undefined, async id => { recovered.push(id); });
  const reports = await run();
  assert.deepEqual(reports.map(r => [r.thread, r.message, r.text]), [[work.id, 'M-blue', 'Exported 38.\n\nSend it?']]);
  assert.equal('replyTo' in reports[0], false);
  assert.deepEqual(recovered, [work.id]);
  messages.splice(1, 0, messages.pop()!);
  assert.deepEqual(await run(), []);
});

test('a late receipt rechecks an unattributed reply without a sidebar change', async t => {
  const rows = [{ ...parent, meta: {} }, reply];
  const page = t.mock.method(amp, 'messagesPage', async () => ({ messages: rows, nextMessageIndex: null }));
  const run = (state: Operation['state']) => followups('owner', [direction], [{ ...op, state }], [{ ...work, updatedAt: 'unchanged' }]);
  assert.equal((await run('unconfirmed'))[0].replyTo, undefined);
  rows[0] = parent;
  assert.equal((await run('received'))[0].replyTo, op.id);
  assert.equal((await run('received'))[0].replyTo, op.id);
  assert.equal(page.mock.callCount(), 2);
});

test('a later time is not proof: require owner, exact leg and destination, no intervening prompt, relay or automation', async t => {
  const invalid = [{ ...parent, protocolMessageID: 'wrong' }, { ...parent, meta: { fromUserID: null } },
    { ...parent, content: [{ type: 'text', text: direction.text }] }, { ...parent, meta: { fromUserID: 'someone' } },
    ...[{ fromAutomation: true }, { fromPuck: true }, { generatedByPlugin: true }, { fromToolUseID: 'tool' }, { fromExecutorThreadID: 'thread' }]
      .map(meta => ({ ...parent, meta: { ...parent.meta, ...meta } }))];
  const cases = [...invalid.map(m => [m, reply]), [parent, invalid[0], reply],
    ...['error', 'cancelled', 'streaming'].map(type => [parent, { ...reply, state: { type } }]),
    [parent, { ...reply, meta: { fromAutomation: true } }], [parent, { ...reply, meta: { automationType: 'event' } }]];
  let messages = cases[0];
  const page = t.mock.method(amp, 'messagesPage', async () => ({ messages, nextMessageIndex: null }));
  const run = (owner: string, operation: Operation) => followups(owner, [direction], [operation], [{ ...work, updatedAt: String(cases.indexOf(messages)) }]);
  assert.deepEqual(await run('', op), []);
  assert.deepEqual(await run('owner', { ...op, messageId: '' }), []);
  assert.deepEqual(await run('owner', { ...op, recipient: 'T-other' }), []);
  assert.equal(page.mock.callCount(), 0);
  for (messages of cases) assert.deepEqual(await run('owner', op), []);
  assert.equal(page.mock.callCount(), cases.length);
});

test('a changed thread invalidates a cached reply even with the same IDs; failed reads propagate and retry', async t => {
  const changed = { ...work, updatedAt: '2026-12-12T12:00:00Z' };
  const page = t.mock.method(amp, 'messagesPage', async () => {
    if (page.mock.callCount() === 1) throw new Error('history unavailable');
    return { messages: [parent, page.mock.callCount() ? { ...reply, content: [{ type: 'text', text: 'Corrected' }] } : reply], nextMessageIndex: null };
  });
  const run = (item: typeof work, owner = 'owner') => followups(owner, [direction], [op], [item]);
  const initial = { ...work, updatedAt: reply.createdAt };
  assert.equal((await run(initial))[0].text, 'Exported 38.\n\nSend it?');
  await assert.rejects(run(changed), /history unavailable/);
  assert.equal((await run(changed))[0].text, 'Corrected');
  assert.deepEqual(await run(changed, 'someone'), []);
  assert.equal(page.mock.callCount(), 4);
});

test('a noncontiguous page cannot link a reply across a missing prompt; gaps do not discard other threads', async t => {
  const destinations = ['T-gap', 'T-lookup-failed', 'T-ok'];
  const legs = destinations.map(destination => ({ ...direction.legs[0], operation: destination, destination }));
  const ops = destinations.map(id => ({ ...op, id, recipient: id }));
  const listed = ['T-gap', 'T-ok'].map(id => ({ ...work, id }));
  t.mock.method(amp, 'threads', async () => { throw new Error('lookup unavailable'); });
  let broken = true;
  const page = t.mock.method(amp, 'messagesPage', async (id: string, start: number) => {
    if (id !== 'T-gap') return { messages: [parent, reply], nextMessageIndex: null };
    return start === 0 ? { messages: [parent], nextMessageIndex: broken ? 2 : 1 } : { messages: [reply], nextMessageIndex: null };
  });
  const gaps: string[] = [];
  const run = () => followups('owner', [{ ...direction, legs }], ops, listed, id => gaps.push(id));
  assert.deepEqual((await run()).map(r => r.thread), ['T-ok']);
  assert.deepEqual(gaps, ['T-gap', 'T-lookup-failed']);
  broken = false;
  assert.deepEqual((await run()).map(r => r.thread), ['T-gap', 'T-ok']);
  assert.equal(page.mock.callCount(), 4, 'retry the gap, not the successful history');
});

test('recover only an exact, owned, independent work destination outside the sidebar; recheck before cache reuse', async t => {
  const row = { id: work.id, creatorUserID: 'owner', agentMode: 'smart', title: 'Recovered', project: { id: 'P', name: 'Files' }, v: 1 };
  let fields: object = {};
  const lookup = t.mock.method(amp, 'threads', async () => ({ threads: [{ ...row, ...fields }] }));
  const page = t.mock.method(amp, 'messagesPage', async () => ({ messages: [parent, reply], nextMessageIndex: null }));
  const gaps: string[] = [];
  const run = () => followups('owner', [direction], [op], [], id => gaps.push(id));
  assert.equal((await run())[0].title, 'Recovered');
  assert.deepEqual(lookup.mock.calls[0].arguments, [{ limit: 1, threadIDs: [work.id], includeArchived: true }]);
  assert.equal((await run())[0].replyTo, op.id);
  for (fields of [{ creatorUserID: 'someone' }, { creatorUserID: undefined }, { agentMode: null }, { agentMode: 'puck' },
    { sharedUserIDs: ['other'] }, { meta: { multiplayerExpiresAt: 1 } }, { visibility: 'workspace' }, { origin: { sourceToolUseID: 'tool' } },
    { agentMode: 'project-puck' }, { agentMode: 'subagent' }, { parentThreadID: 'T-a' }, { origin: { sourceThreadID: 'T-a' } },
    { joinedSpaceThreadID: 'T-a' }, { parentSetByUser: true }, { createdByThreadID: 'T-a' }, { id: 'T-other' }]) {
    assert.deepEqual(await run(), []);
  }
  assert.deepEqual(gaps, [work.id]);
  assert.equal(page.mock.callCount(), 1);
});

test('do not retry excluded sidebar rows as unlisted or attribute a later direction on a relay-started thread', async t => {
  const lookup = t.mock.method(amp, 'threads', async () => ({ threads: [] }));
  const child = { ...parent, protocolMessageID: 'initial', meta: { fromExecutorThreadID: 'T-parent' } };
  const page = t.mock.method(amp, 'messagesPage', async () => ({ messages: [child, parent, reply], nextMessageIndex: null }));
  const listed = { ...work, ownerId: 'owner', model: 'smart', kind: 'chat', updatedAt: '2026-12-12T14:00:00Z' };
  assert.deepEqual(await followups('owner', [direction], [op], [{ ...listed, standalone: false }]), []);
  assert.equal(page.mock.callCount(), 0);
  for (const fields of [{ startedBy: 'T-other' }, { ownerId: 'other' }, { kind: 'space' }, { model: 'puck' }, { model: 'subagent' }, {}]) {
    assert.deepEqual(await followups('owner', [direction], [op], [{ ...listed, ...fields }]), []);
  }
  assert.equal(page.mock.callCount(), 1);
  assert.equal(lookup.mock.callCount(), 0);
});
