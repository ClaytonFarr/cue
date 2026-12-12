import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectFamilyFacts, familyProgress, familyTurn, mergeFamilyDecisions } from '../server/cue-family.ts';

const ownerId = 'me';
const first = { role: 'user', meta: { fromUserID: ownerId }, content: [{ type: 'text', text: 'Start' }] };
const work = (id: string) => ({ id, ownerId, first, recent: { id },
  thread: { id, creatorUserID: ownerId, archived: false, agentMode: 'smart' },
  item: { id, ownerId, model: 'smart', kind: 'chat' as const, startedBy: null, archived: false } });
const audience = { members: [ownerId], slack: [] };
const worker = (id: string) => ({ ...collectFamilyFacts(work(id)), audience });
const a = { id: 'T-a', text: 'Choose A' }, b = { id: 'T-b', text: 'Choose B' };
const input = work(a.id);

test('keep conflicting links, including hand-added links, without electing a parent', () => {
  const facts = collectFamilyFacts({ ...input, ancestors: ['T-ancestor'],
    first: { ...first, meta: { ...first.meta, fromExecutorThreadID: 'T-executor' } },
    item: { ...input.item, startedBy: 'T-listed' }, recent: { id: a.id, parentThreadID: 'T-parent',
      parentSetByUser: true, joinedSpaceThreadID: 'T-space', origin: { sourceThreadID: 'T-origin' } } });
  assert.deepEqual(facts.related, ['T-ancestor', 'T-executor', 'T-listed', 'T-origin', 'T-parent', 'T-space']);
  assert.equal(facts.handAdded, true);
  assert.equal(facts.independent, false);
});

test('missing, foreign, archived, automated, special and related work cannot qualify', () => {
  assert.equal(collectFamilyFacts(input).independent, true);
  const changes: Partial<Parameters<typeof collectFamilyFacts>[0]>[] = [
    { first: undefined }, { item: undefined }, { recent: undefined }, { thread: undefined },
    { ownerId: 'other' }, { recent: { id: b.id } }, { recent: { id: a.id, creatorUserID: 'other' } },
    { recent: { id: a.id, multiplayerExpiresAt: 'later' } }, { thread: { ...input.thread, origin: { sourceToolUseID: 'tool' } } },
    { thread: { ...input.thread, archived: true } }, { recent: { id: a.id, meta: { deleted: true } } },
    { item: { ...input.item, ownerId: 'other' } }, { item: { ...input.item, model: 'subagent' } },
    { first: { ...first, content: [] } }, { first: { ...first, content: [{ type: 'text', text: 'Start', hidden: true }] } },
    { thread: { ...input.thread, createdByThreadID: b.id } }, { recent: { id: a.id, startedBy: b.id } },
    { ancestors: ['T-x'] }, { item: { ...input.item, startedBy: b.id } }, { item: { ...input.item, kind: 'space' } },
    ...['puck', 'project-puck', 'subagent'].map(agentMode => ({ thread: { ...input.thread, agentMode } })),
    ...[{ fromPuck: true }, { generatedByPlugin: true }, { fromAutomation: true }, { fromToolUseID: 'tool' }, { fromExecutorThreadID: b.id }, { fromUserID: 'other' }]
      .map(meta => ({ first: { ...first, meta: { ...first.meta, ...meta } } })),
    ...[{ parentSetByUser: true }, { parentThreadID: b.id }, { joinedSpaceThreadID: b.id }, { origin: { sourceThreadID: b.id } }]
      .map(fields => ({ recent: { id: a.id, ...fields } })),
  ];
  for (const change of changes) assert.equal(collectFamilyFacts({ ...input, ...change }).independent, false, JSON.stringify(change));
});

test('bind relay markers to the precise prompt; two further silent checks, none for a direct question', () => {
  const reply = { role: 'assistant', protocolMessageID: 'M-answer' };
  const tool = { ...first, meta: { fromSubagentToolUseID: 'result' } };
  for (const meta of [{ fromExecutorThreadID: b.id }, { fromToolUseID: 'tool' }]) {
    const history = [first, { ...first, meta }, tool, reply, first];
    assert.deepEqual([0, 1, 2].map(n => familyProgress(ownerId, history, 'M-answer', false, n)), ['hold', 'hold', 'read']);
    assert.equal(familyProgress(ownerId, history, 'M-answer', true, 0), 'read');
  }
  assert.equal(familyProgress(ownerId, [first, reply], 'M-answer', false, 0), 'read');
  for (const history of [[reply], [first], [{ ...first, meta: { fromUserID: 'other' } }, reply],
    [first, { ...first, content: [] }, reply], [first, reply, reply],
    [first, { ...first, meta: { ...first.meta, generatedByPlugin: true } }, reply],
    [first, { ...first, meta: { fromUserID: 'other', fromToolUseID: 'tool' } }, reply],
    [{ ...first, meta: { ...first.meta, fromAutomation: true, fromToolUseID: 'tool' } }, reply]]) {
    assert.equal(familyProgress(ownerId, history, 'M-answer', true, 3), 'unknown');
  }
});

test('same decision keeps first wording and target through replay, revisions and added dialog evidence', () => {
  const source = { thread: a.id, message: 'M-1', hash: 'original' };
  const saved = { decisionId: 'one', question: 'Which?', destination: a.id, sources: [source] };
  const parent = { ...saved, question: 'Pick one', destination: b.id, sources: [{ ...source, thread: b.id }] };
  const more = { ...saved, sources: [{ ...source, hash: 'edited' }, { ...source, dialog: 'request' }] };
  const separate = { ...saved, decisionId: 'two' };
  const merged = mergeFamilyDecisions([saved, separate, parent, parent, more]);
  assert.deepEqual(merged, [{ ...saved, sources: [source, ...parent.sources, ...more.sources] }, separate]);
  assert.deepEqual(mergeFamilyDecisions([...merged, parent, more]), merged);
  assert.equal(saved.sources.length, 1);
});

test('different calls aggregate before confirmation; repeated recipients and repeated confirmation do not duplicate', () => {
  const turn = familyTurn(ownerId), rows = [worker(a.id), worker(b.id)];
  turn.add(a);
  assert.deepEqual(turn.confirm(rows), []);
  turn.add(b);
  turn.add(a);
  assert.equal(turn.finish(rows).eligible, true);
  assert.deepEqual(turn.confirm([...rows].reverse()), [a, b]);
  assert.deepEqual(turn.confirm(rows), []);
  assert.throws(() => turn.finish(rows));
});

test('a child and its plain parent, a Space, or unresolved ownership block the entire turn', () => {
  for (const recent of [{ parentThreadID: b.id }, { agentMode: 'project-puck' }, { creatorUserID: 'other' }]) {
    const rows = [worker(b.id), { ...collectFamilyFacts({ ...input, recent: { id: a.id, ...recent } }), audience }];
    const turn = familyTurn(ownerId);
    turn.add(b);
    turn.add(a);
    assert.deepEqual(turn.finish(rows).blocked, [a.id]);
    assert.deepEqual(turn.confirm(rows), []);
  }
});

test('unknown audience and changed membership, Slack, account, or evidence invalidate the preview irreversibly', () => {
  const row = worker(a.id);
  for (const fresh of [[], [row, row], [row, worker(b.id)], [collectFamilyFacts(input)], [{ ...row, ownerId: 'other' }],
    [{ ...row, audience: { ...audience, members: [ownerId, 'other'] } }],
    [{ ...row, audience: { ...audience, slack: ['channel'] } }], [{ ...row, related: [b.id] }]]) {
    const turn = familyTurn(ownerId);
    turn.add(a);
    assert.equal(turn.finish([row]).eligible, true);
    assert.deepEqual(turn.confirm(fresh), []);
    assert.deepEqual(turn.confirm([row]), []);
    const blocked = familyTurn(ownerId);
    blocked.add(a);
    assert.equal(blocked.finish(fresh).eligible, false);
    assert.deepEqual(blocked.confirm([row]), []);
  }
});

test('conflicting words and late requests cannot bypass the preview', () => {
  for (const late of [false, true]) {
    const turn = familyTurn(ownerId), rows = [worker(a.id)];
    turn.add(a);
    if (!late) turn.add({ ...a, text: 'Choose B' });
    turn.finish(rows);
    if (late) turn.add(b);
    assert.deepEqual(turn.confirm(rows), []);
  }
});
