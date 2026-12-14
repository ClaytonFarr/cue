import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { CoordinatorOperations } from '../server/coordinator-operations.ts';
import { collectFamilyFacts, familyProgress, familyTurn, mergeFamilyDecisions, parentSilence, promptOrigin, spaceAsk,
  type RecipientSnapshot } from '../server/cue-family.ts';

const ownerId = 'user_me';
const first = { role: 'user', meta: { fromUserID: ownerId }, content: [{ type: 'text', text: 'Start' }] };
const work = (id: string) => ({ id, ownerId, first, recent: { id },
  thread: { id, creatorUserID: ownerId, archived: false, agentMode: 'smart' },
  item: { id, ownerId, model: 'smart', kind: 'chat' as const, startedBy: null, archived: false } });
const audience = { members: [ownerId], slack: [] };
const worker = (id: string) => ({ ...collectFamilyFacts(work(id)), audience, visibility: 'private', responsibleThreadId: id });
const review = (rows: RecipientSnapshot[]) => ({ rows, scope: ' Cue ', complete: true, missing: [] });
const a = { id: 'T-a', text: 'Choose A' }, b = { id: 'T-b', text: 'Choose B' };
const input = work(a.id);

// I: synthetic conversations only. IDs for addressing, reply correlation and
// responsibility below are hypothetical adapter output, not Amp wire fields.
const parent = 'T-release', spaceId = 'T-mobile';
const relay = { role: 'user', meta: { fromUserID: ownerId, fromExecutorThreadID: parent, fromToolUseID: 'tool-build' },
  content: [{ type: 'text', text: 'Check the signing profile and report back.' }] };
const report = { role: 'assistant', protocolMessageID: 'M-sign', content: [{ type: 'text', text: 'Release coordinator: renew this profile?' }] };
const scheduled = { ...first, meta: { fromUserID: ownerId, fromAutomation: true, automationType: 'schedule' },
  content: [{ type: 'text', text: 'Run the nightly signing check.' }] };

test('1: a scheduled prompt with the owner ID is neither personal nor a relay', () => {
  assert.equal(promptOrigin(ownerId, first), 'owner');
  assert.equal(promptOrigin(ownerId, relay), 'relay');
  for (const prompt of [scheduled, { ...scheduled, meta: { ...scheduled.meta, ...relay.meta } },
    { ...scheduled, meta: { fromUserID: ownerId, automationType: 'schedule' } }]) {
    assert.equal(promptOrigin(ownerId, prompt), 'unknown');
    assert.equal(familyProgress(ownerId, [first, prompt, report], 'M-sign', false, 2), 'unknown');
  }
});

test('2: a waiting child may be asking its parent, not the owner', () => {
  const child = { waitingOnInput: true, history: [relay, report] };
  assert.equal(familyProgress(ownerId, child.history, 'M-sign', false, 0), 'hold');
  const direct = { ...report, content: [{ type: 'text', text: '@me: may I renew this profile?' }] };
  assert.equal(familyProgress(ownerId, [relay, direct], 'M-sign', true, 0), 'read');
});

const post = { spaceId, addressedTo: ownerId, message: { ...report, protocolMessageID: 'M-ask',
  content: [{ type: 'text', text: '@me: release to beta?' }] } };
test('3: a shared flag alone or a question addressed to a teammate is not a personal ask', () => {
  const flag = { ...post, waitingOnInput: true, addressedTo: undefined };
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [flag]), 'unknown');
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [{ ...flag, addressedTo: 'teammate' }]), 'unknown');
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [post]), 'open');
});

test('4: two distinct successful silent reads after discovery, not a timeout, retries or another parent', () => {
  const start = Date.parse('2026-12-14T10:00:00Z');
  const read = { thread: parent, at: start + 30_000, reportsSinceDiscovery: [] };
  const checks = [{ ...read, at: start }, read, read, { ...read, thread: 'T-other', at: start + 40_000 },
    { thread: parent, at: start + 300_000 }];
  const count = parentSilence(parent, start, checks);
  assert.equal(count, 1);
  assert.equal(familyProgress(ownerId, [relay, report], 'M-sign', false, count), 'hold');
  const later = { ...read, at: start + 330_000 };
  const next = parentSilence(parent, start, [...checks, later]);
  assert.equal(next, 2);
  assert.equal(familyProgress(ownerId, [relay, report], 'M-sign', false, next), 'read');
  assert.equal(parentSilence(parent, start, [...checks, { ...later, reportsSinceDiscovery: [report] }]), undefined);
});

test('5: only the exact later personal Space reply could settle the named post', () => {
  const message = { ...first, messageId: 'M-yes', content: [{ type: 'text', text: 'Yes, beta only.' }] };
  const reply = { spaceId, replyTo: 'M-ask', message };
  for (const other of [{ ...reply, replyTo: 'M-other' }, { ...reply, spaceId: 'T-other' },
    ...[scheduled.meta, relay.meta, { fromUserID: 'teammate' }].map(meta => ({ ...reply, message: { ...message, meta } }))]) {
    assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [post, other]), 'open');
  }
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [reply, post]), 'open');
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [post, reply]), 'answered');
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [post, reply, reply]), 'unknown');
  assert.equal(spaceAsk(ownerId, spaceId, 'M-ask', [reply]), 'unknown');
});

test('6: a plain parent can be the prompt source; no proof of a return relay or authority', () => {
  const facts = collectFamilyFacts({ ...input, first: relay, recent: { id: a.id, parentThreadID: parent } });
  assert.deepEqual(facts.related, [parent]);
  assert.equal(facts.space, false);
  // Same words in the parent's history don't establish how they got there.
  const copied = { ...first, content: report.content };
  assert.equal(promptOrigin(ownerId, copied), 'owner');
  assert.equal(promptOrigin(ownerId, { ...copied, meta: { fromExecutorThreadID: a.id } }), 'relay');
  const turn = familyTurn(ownerId);
  turn.add(a);
  const preview = turn.finish({ ...review([facts]), destinations: [worker(parent)] });
  assert.equal(preview.reviewable, false);
  assert.deepEqual(preview.groups, []);
});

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
  assert.deepEqual(turn.confirm(review(rows), [a]), []);
  turn.add(b);
  turn.add(a);
  assert.equal(turn.finish(review(rows)).eligible, true);
  assert.deepEqual(turn.confirm(review([...rows].reverse()), [a, b]), [a, b]);
  assert.deepEqual(turn.confirm(review(rows), [a, b]), []);
  assert.throws(() => turn.finish(review(rows)));
});

test('a child and its plain parent, a Space, or unresolved ownership block the entire turn', () => {
  for (const recent of [{ parentThreadID: b.id }, { agentMode: 'project-puck' }, { creatorUserID: 'other' }]) {
    const rows = [worker(b.id), { ...worker(a.id), ...collectFamilyFacts({ ...input, recent: { id: a.id, ...recent } }) }];
    const turn = familyTurn(ownerId);
    turn.add(b);
    turn.add(a);
    const result = turn.finish(review(rows));
    assert.deepEqual(result.blocked, [a.id]);
    assert.deepEqual(result.recipients, []);
    assert.deepEqual(turn.confirm(review(rows), [b, a]), []);
  }
});

test('unknown audience and changed membership, Slack, account, or evidence invalidate the preview irreversibly', () => {
  const row = worker(a.id);
  for (const fresh of [[], [row, row], [row, worker(b.id)], [collectFamilyFacts(input)], [{ ...row, ownerId: 'other' }],
    [{ ...row, visibility: undefined }], [{ ...row, visibility: 'shared' }], [{ ...row, responsibleThreadId: undefined }],
    [{ ...row, responsibleThreadId: b.id }], [{ ...row, audience: undefined }],
    [{ ...row, audience: { members: [ownerId] } }], [{ ...row, audience: { slack: [] } }],
    [{ ...row, audience: { ...audience, members: [ownerId, 'other'] } }],
    [{ ...row, audience: { ...audience, slack: ['channel'] } }], [{ ...row, related: [b.id] }]]) {
    const turn = familyTurn(ownerId);
    turn.add(a);
    assert.equal(turn.finish(review([row])).eligible, true);
    assert.deepEqual(turn.confirm(review(fresh), [a]), []);
    assert.deepEqual(turn.confirm(review([row]), [a]), []);
    const blocked = familyTurn(ownerId);
    blocked.add(a);
    assert.equal(blocked.finish(review(fresh)).eligible, false);
    assert.deepEqual(blocked.confirm(review([row]), [a]), []);
  }
});

test('conflicting words and late requests cannot bypass the preview', () => {
  for (const late of [false, true]) {
    const turn = familyTurn(ownerId), rows = [worker(a.id)];
    turn.add(a);
    if (!late) turn.add({ ...a, text: 'Choose B' });
    turn.finish(review(rows));
    if (late) turn.add(b);
    assert.deepEqual(turn.confirm(review(rows), [a]), []);
  }
});

test('confirmation requires complete scope, no missing targets and exactly the approved wording and IDs', () => {
  const original = review([worker(a.id), worker(b.id)]);
  const exact = { ...a, text: ' Choose A\n' };
  for (const change of [{ complete: false }, { missing: ['not loaded'] }, { scope: ' ' }]) {
    const turn = familyTurn(ownerId);
    turn.add(exact);
    turn.add(b);
    assert.equal(turn.finish({ ...original, ...change }).eligible, false);
  }
  for (const [change, approved] of [[{ complete: false }, [exact, b]], [{ missing: ['not loaded'] }, [exact, b]],
    [{ scope: 'Cue' }, [exact, b]], [{}, [a, b]], [{}, [exact]], [{}, [exact, exact]]] as const) {
    const turn = familyTurn(ownerId);
    turn.add(exact);
    turn.add(b);
    const preview = turn.finish(original);
    assert.equal(preview.scope, original.scope);
    assert.deepEqual(preview.recipients, [exact, b]);
    assert.deepEqual(turn.confirm({ ...original, ...change }, approved), []);
    assert.deepEqual(turn.confirm(original, [exact, b]), []);
  }
});

const shared = { members: [ownerId, 'sam'], slack: ['workspace:mobile-releases'] };
const mobile = work(spaceId);
const space = { ...collectFamilyFacts({ ...mobile, thread: { ...mobile.thread, agentMode: 'project-puck', visibility: 'shared' },
  item: { ...mobile.item, kind: 'space', model: 'project-puck' } }), responsibleThreadId: spaceId, visibility: 'shared', audience: shared };
const child = (id: string, target: string) => ({ ...collectFamilyFacts({ ...work(id),
  recent: target === spaceId ? { id, joinedSpaceThreadID: target } : { id, parentThreadID: target } }), responsibleThreadId: target });
const words = 'Hold the beta release until signing is fixed.';
const mixed = { ...review([worker('T-notes'), child('T-sign', parent), child('T-build', parent), child('T-ios', spaceId)]),
  destinations: [worker(parent), space] };
function mixedTurn() {
  const turn = familyTurn(ownerId);
  for (const { id } of mixed.rows) turn.add({ id, text: words });
  turn.add({ id: 'T-ios', text: words });
  return turn;
}

test('separate requests preview the worker, plain parent once and shared Space audience; no partial private send', () => {
  const turn = mixedTurn();
  const result = turn.finish(mixed);
  assert.equal(result.reviewable, true);
  assert.deepEqual(result.groups, [
    { id: 'T-notes', matches: ['T-notes'], text: words, visibility: 'private', ...audience },
    { id: parent, matches: ['T-sign', 'T-build'], text: words, visibility: 'private', ...audience },
    { id: spaceId, matches: ['T-ios'], text: words, visibility: 'shared', ...shared },
  ]);
  assert.deepEqual(result.recipients, []);
  assert.equal(turn.compareGroups(structuredClone(mixed), result.groups), true);
  assert.equal(turn.compareGroups(mixed, result.groups), false);
  const other = mixedTurn();
  other.finish(mixed);
  assert.deepEqual(other.confirm(mixed, mixed.rows.map(({ id }) => ({ id, text: words }))), []);
});

test('mixed group approval binds all destinations, matches, wording, people and linked Slack, even if still shared', () => {
  for (const change of [
    { rows: mixed.rows.slice(1) }, { rows: [...mixed.rows, worker('T-new')] }, { missing: ['T-unreachable'] },
    { rows: [...mixed.rows.slice(0, -1), child('T-ios', parent)] }, { scope: 'all projects' },
    ...[{ members: [ownerId, 'pat'], slack: shared.slack }, { members: shared.members, slack: ['workspace:public'] },
      { members: shared.members }, { members: shared.members, slack: [] }]
      .map(audience => ({ destinations: [worker(parent), { ...space, audience }] })),
  ]) {
    const turn = mixedTurn();
    const { groups } = turn.finish(mixed);
    assert.equal(turn.compareGroups({ ...mixed, ...change }, groups), false);
    assert.equal(turn.compareGroups(mixed, groups), false);
  }
  for (const edit of [{ text: 'Ship now.' }, { matches: ['T-sign'] }, { slack: [] }]) {
    const turn = mixedTurn();
    const { groups } = turn.finish(mixed);
    assert.equal(turn.compareGroups(mixed, [...groups.slice(0, 2), { ...groups[2], ...edit }]), false);
  }
  const turn = mixedTurn();
  assert.equal(turn.compareGroups(mixed, turn.finish(mixed).groups.slice(0, 2)), false);
});

test('private Space and visible multiplayer are hypotheses; foreign Space, hand-added and missing assignment require clarification', () => {
  const privateSpace = { ...space, ...collectFamilyFacts({ ...mobile, item: { ...mobile.item, kind: 'space' } }),
    visibility: 'private', audience };
  const multiplayer = { ...space, ...collectFamilyFacts({ ...mobile, recent: { id: spaceId, visibility: 'shared',
    multiplayerExpiresAt: '2026-12-16T00:00:00Z' } }) };
  const ios = child('T-ios', spaceId);
  for (const dest of [privateSpace, multiplayer, space]) {
    const turn = familyTurn(ownerId);
    turn.add({ id: ios.id, text: words });
    const preview = turn.finish({ ...review([ios]), destinations: [dest] });
    assert.equal(preview.reviewable, true);
    assert.equal(preview.eligible, false);
  }
  const archived = collectFamilyFacts({ ...mobile, thread: { ...mobile.thread, archived: true }, item: { ...mobile.item, kind: 'space' } });
  for (const [row, dest] of [[ios, { ...space, ...archived }], [ios, { ...space, creator: 'sam' }], [{ ...ios, handAdded: true }, space],
    [{ ...ios, responsibleThreadId: undefined }, space], [ios, { ...space, visibility: undefined }],
    [ios, { ...space, audience: { members: shared.members } }], [ios, { ...space, responsibleThreadId: parent }]] as const) {
    const turn = familyTurn(ownerId);
    turn.add({ id: ios.id, text: words });
    const preview = turn.finish({ ...review([row]), destinations: [dest] });
    assert.ok(preview.unresolved.includes(ios.id));
    assert.equal(preview.reviewable, false);
  }
});

test('requesting a parent and its child collapses identical instructions, rejects conflicting ones', () => {
  for (const text of [words, 'Ship now.']) {
    const turn = familyTurn(ownerId);
    turn.add({ id: parent, text: words });
    turn.add({ id: a.id, text });
    const preview = turn.finish(review([worker(parent), child(a.id, parent)]));
    assert.equal(preview.reviewable, text === words);
    assert.deepEqual(preview.groups.map(group => group.id), [parent]);
    assert.deepEqual(preview.recipients, []);
  }
});

test('an uncertain legacy group outlives its payload without cancelling ordinary directions', async () => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/group-'));
  const scope = { ownerId, kind: 'personal' as const, helperId: 'family', base: '/' };
  const legacy = 'group-12345678-1234-1234-1234-123456789abc-0';
  const normal = 'group-12345678-1234-1234-1234-123456789def-1';
  const journal = new CoordinatorJournal(dir, scope);
  journal.acknowledgeBoundary();
  journal.reserve({ id: legacy, topic: legacy, recipient: b.id, text: b.text, source: null });
  journal.reserve({ id: normal, topic: normal, recipient: a.id, text: a.text, source: { thread: a.id, message: 'M-original' } },
    Date.now(), { ask: 'ordinary', evidence: 'current', predecessor: null, questionOnly: false });
  journal.close();
  // Simulate the old helper stopping after claiming a random-topic group leg.
  const db = new Database(path.join(dir, 'coordinator-operations-v1.sqlite'));
  db.prepare("UPDATE operations SET state = 'dispatching', sentAt = updated WHERE id = ?").run(legacy);
  db.close();
  const sends: string[] = [];
  try {
    for (const expired of [false, true]) {
      const reopened = new CoordinatorJournal(dir, scope);
      const ops = new CoordinatorOperations(reopened, { check() {}, recipient: async () => true, source: async () => true },
        { create: async () => assert.fail(), send: async id => { sends.push(id); }, receipt: async () => true }, { profile: 'cue-direction' });
      try {
        assert.equal(reopened.get(normal)?.state, 'reserved');
        assert.equal(reopened.get(legacy)?.state, 'unconfirmed');
        assert.equal(reopened.get(legacy)?.payload === null, expired);
        const turn = familyTurn(ownerId);
        turn.add(a); turn.add(b);
        const current = { ...review([worker(a.id), worker(b.id)]), ready: true };
        turn.finish(current);
        const ids = await turn.deliver(ops, [a, b], async () => current);
        assert.deepEqual(sends, []);
        assert.deepEqual(ids.map(id => reopened.get(id)?.state), ['cancelled', 'cancelled']);
        reopened.expire(Date.now() + 8 * 86400000);
      } finally { ops.close(); }
    }
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('private group: reserve all first, recheck each claim, recover individual receipts without replay', async () => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const scope = { ownerId, kind: 'personal' as const, helperId: 'family', base: '/' };
  const snapshot = { ...review([worker(a.id), worker(b.id)]), ready: true };
  for (const scenario of ['success', 'lost receipt', 'new dialog', 'new audience', 'changed scope', 'unreachable', 'revoked', 'crash', 'failed read', 'mixed']) {
    const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/group-'));
    const sent: string[][] = [];
    let checks = 0;
    const access = { check() {}, recipient: async (id: string) => id !== b.id ||
      (scenario !== 'unreachable' && (scenario !== 'revoked' || ++checks !== 2)), source: async () => true };
    let journal = new CoordinatorJournal(dir, scope);
    const counts: number[] = [];
    const transport = { create: async () => assert.fail(), send: async (...args: string[]) => {
      counts.push(journal.list().length);
      sent.push(args);
    }, receipt: async () => scenario !== 'lost receipt' };
    const open = () => new CoordinatorOperations(journal, access, transport, { profile: 'cue-direction' });
    let ops = open();
    try {
      ops.acknowledge(journal.generation);
      const turn = familyTurn(ownerId);
      turn.add(a); turn.add(b); turn.add(a);
      const current = scenario === 'mixed' ? { ...snapshot, rows: [worker(a.id), child(b.id, a.id)] } : snapshot;
      turn.finish(current);
      let reads = 0;
      const deliver = () => turn.deliver(ops, [a, b], async () => {
        reads++;
        if (scenario === 'failed read') throw new Error('offline');
        if (scenario === 'crash' && reads === 3) { ops.close(); throw new Error('interrupted'); }
        if (scenario === 'changed scope' && reads === 2) return { ...current, scope: 'Other project' };
        if (scenario === 'success' && reads === 2) {
          const [first, second] = journal.list();
          const binding = JSON.parse(first.payload!).binding;
          assert.match(binding.groupReview, /^[a-f0-9]{64}$/);
          const other = JSON.parse(second.payload!).binding;
          assert.equal(other.groupReview, binding.groupReview);
          assert.notEqual(other.claimHash, binding.claimHash);
          assert(!first.payload!.includes(b.text));
          assert.equal(journal.claim(first.id), null);
          assert.equal(journal.claim(first.id, Date.now(), 'another review'), null);
          assert.equal((await ops.dispatch(second.id, async () => true)).state, 'reserved');
          assert.equal((await ops.dispatch(second.id, async op => JSON.parse(op.payload!).binding)).state, 'reserved');
          assert.equal((await ops.dispatch(second.id, async () => ({ groupKey: other.claimHash }))).state, 'reserved');
        }
        if (scenario === 'new dialog' && reads === 2) return { ...current, ready: false };
        if (scenario === 'new audience' && reads === 3) return { ...current, rows: [worker(a.id), { ...worker(b.id), audience: shared }] };
        return current;
      });
      if (scenario === 'crash') {
        await assert.rejects(deliver());
        journal = new CoordinatorJournal(dir, scope);
        ops = open();
        assert.deepEqual(journal.list().map(row => row.state), ['received', 'cancelled']);
        for (const row of journal.list()) await ops.dispatch(row.id);
        assert.equal(sent.length, 1);
        continue;
      }
      if (scenario === 'unreachable' || scenario === 'failed read' || scenario === 'revoked') {
        await assert.rejects(deliver(), scenario === 'failed read' ? /offline/ : /unavailable/);
        assert.deepEqual(await deliver(), []);
        assert.equal(sent.length, 0);
        if (scenario === 'revoked') assert.equal(journal.list().length, 2);
        assert(journal.list().every(row => row.state === 'cancelled'));
        continue;
      }
      const [ids, duplicate] = await Promise.all([deliver(), deliver()]);
      assert.deepEqual(duplicate, []);
      assert.equal(ids.length, scenario === 'mixed' ? 0 : 2);
      const n = scenario === 'success' ? 2 : scenario === 'lost receipt' || scenario === 'new audience' ? 1 : 0;
      assert.deepEqual(counts, Array(n).fill(2));
      assert.deepEqual(sent, [a,b].slice(0,n).map(({ id,text }, i) => [id, journal.get(ids[i])!.messageId, text]));
      ops.close();
      journal = new CoordinatorJournal(dir, scope);
      ops = open();
      if (ids.length) {
        const prefix = ids[0].slice(0, -1);
        assert.deepEqual(journal.list().filter(row => row.id.startsWith(prefix)).map(row => row.recipient), [a.id, b.id]);
      }
      if (scenario === 'lost receipt') {
        const next = familyTurn(ownerId);
        // The unresolved recipient is last this time. Do not send the first leg either.
        next.add(b); next.add(a); next.finish(snapshot);
        const retry = await next.deliver(ops, [a, b], async () => snapshot);
        assert.equal(retry.length, 2);
        assert(retry.every(id => journal.get(id)?.state === 'cancelled'));
        assert.notEqual(JSON.parse(journal.get(retry[0])!.payload!).binding.groupReview,
          JSON.parse(journal.get(ids[0])!.payload!).binding.groupReview);
        const normal = 'group-12345678-1234-1234-1234-123456789abc-1';
        await ops.reserve({ id: normal, topic: normal, recipient: a.id, text: 'Unrelated', source: { thread: a.id, message: 'M-source' } },
          undefined, { ask: 'independent', evidence: 'revision', questionOnly: false, predecessor: null });
        ops.close();
        journal = new CoordinatorJournal(dir, scope);
        ops = open();
        assert.equal(journal.claim(normal)?.state, 'dispatching');
        assert.equal(sent.length, 1);
      }
      for (const [i,id] of ids.entries()) {
        const expected = i >= n ? 'cancelled' : scenario === 'lost receipt' ? 'unconfirmed' : 'received';
        assert.equal((await ops.dispatch(id)).state, expected);
        transport.receipt = async () => true;
        assert.equal((await ops.reconcile(id)).state, i < n ? 'received' : 'cancelled');
      }
      assert.equal(sent.length, n);
    } finally { ops.close(); fs.rmSync(dir, { recursive: true }); }
  }
});
