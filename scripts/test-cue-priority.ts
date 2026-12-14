import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedPriority, priorityRequest, reviewPriority } from '../ui/lib/cue-priority.ts';

const columns = [{ name: 'Big Team', id: 'b' }, { name: 'Atlas', id: 'a' }, { name: 'Cue', id: 'c' }];
const input = { columns, order: 'atlas first, then Big  Team, then Cue', until: '', priorities: [], now: Date.parse('2030-01-01T12:00') };

test('discussion prefill copies only a complete user line and still requires local order validation', () => {
  const line = { role: 'user' as const, text: input.order, selection: 'Cue first', spoken: 'Atlas first', at: 1 };
  assert.equal(priorityRequest(line), input.order);
  assert.equal(priorityRequest({ ...line, role: 'agent' }), null);
  for (const text of [' ', 'Atlas\r first', 'Atlas\n first', 'a'.repeat(301)]) {
    assert.equal(priorityRequest({ ...line, text }), null);
  }
  const text = 'Send Atlas first';
  const order = priorityRequest({ ...line, text });
  assert.equal(order, text);
  assert.ok('error' in reviewPriority({ ...input, order }));
});

test('local review preserves requested order and approval returns only canonical priority fields', () => {
  const result = reviewPriority(input);
  assert.ok('draft' in result);
  assert.deepEqual(approvedPriority(result.draft, input), {
    projects: ['a', 'b', 'c'], text: 'Atlas → Big Team → Cue first', origin: 'user', expiresAt: null,
  });
  for (const [order, projects] of [['Cue first', ['c']], ['Cue before Atlas', ['c', 'a']], ['Atlas then Cue', ['a', 'c']]] as const) {
    const review = reviewPriority({ ...input, order });
    assert.ok('draft' in review);
    assert.deepEqual(review.draft.projects, projects);
  }
});

test('never extracts a partial order, interprets sends, guesses expiry or repeats projects', () => {
  for (const order of ['', 'Atlas', 'Send Atlas first', 'Atlas then send to Cue', 'Atlas first until Friday', 'Cue then CUE', 'Cue then At', 'Missing first']) {
    assert.ok('error' in reviewPriority({ ...input, order }), order);
  }
});

test('rejects ambiguous names, order-like names, duplicate, missing and malformed IDs', () => {
  for (const extra of [{ name: ' BIG team ', id: null }, { name: 'Atlas', id: 'd' }, { name: 'Other', id: 'a' }, { name: 'Atlas first', id: 'f' }]) {
    assert.ok('error' in reviewPriority({ ...input, columns: [...columns, extra] }));
  }
  for (const id of [null, '', 'bad id']) {
    assert.ok('error' in reviewPriority({ ...input, columns: [{ name: 'Atlas', id }], order: 'Atlas first' }));
  }
});

test('approval rejects changed inputs, changed view, altered draft, and expired or invalid dates', () => {
  const timed = { ...input, until: '2030-01-01T12:01' };
  const result = reviewPriority(timed);
  assert.ok('draft' in result);
  const { draft } = result;
  assert.equal(approvedPriority(draft, timed)?.expiresAt, input.now + 60000);
  assert.deepEqual(approvedPriority(draft, { ...timed, columns: [...columns].reverse() }), approvedPriority(draft, timed));
  assert.equal(approvedPriority({ ...draft, projects: ['b'] }, timed), null);
  const existing = { id: 'p', origin: 'user' as const, text: 'Cue', projects: ['c'], expiresAt: null, retiredAt: null };
  for (const change of [{ order: 'Cue first' }, { until: '' }, { now: input.now + 60000 }, { priorities: [existing] },
    { columns: columns.map(c => ({ ...c, id: c.id + '2' })) }, { columns: columns.slice(1) }]) {
    assert.equal(approvedPriority(draft, { ...timed, ...change }), null);
  }
  for (const until of ['invalid', '2030-01-01T12:00', '2029-12-31T12:00']) assert.ok('error' in reviewPriority({ ...input, until }));
  assert.ok('error' in reviewPriority({ ...input, priorities: [{ ...existing, expiresAt: input.now }] }));
});
