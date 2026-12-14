import assert from 'node:assert/strict';
import test from 'node:test';
import { localRecipientReview, reviewScope } from '../ui/lib/cue-scope.ts';

const chat = (id: string, startedBy?: string) => ({ id, title: 'Review', kind: 'chat' as const, projectId: 'p', projectName: 'Cue', archived: false, startedBy });

test('exact scope keeps same-name identities, deduplicates overlaps and discloses missing lines', () => {
  const work = [chat('T-A'), chat('T-B'), { ...chat('T-C'), title: 'Review later', projectName: null }];
  const result = reviewScope(work, ' review \nCue\nT-B\nt-c\nMissing');
  assert.deepEqual([...result.groups.keys()], ['T-A', 'T-B']);
  assert.equal(result.count, 2);
  assert.equal(result.excluded, 1);
  assert.deepEqual(result.missing, ['t-c', 'Missing']);
  assert.equal(reviewScope(work, '  ').count, 0);
});

test('links group through unmatched work without adding it, even with a cycle or missing parent', () => {
  const work = [chat('child', 'middle'), chat('middle', 'parent'), chat('parent'), chat('a', 'b'), chat('b', 'a'), chat('c', 'b'), chat('d', 'absent')];
  const result = reviewScope(work, 'child\nparent\nb\nc\na\nd');
  assert.deepEqual([...result.groups.values()].map(group => group.map(row => row.id)), [['child', 'parent'], ['b', 'c', 'a'], ['d']]);
  assert.equal(result.excluded, 1);
  assert.deepEqual([...result.outside], [['child', [work[1]]]]);
});

test('only matched archives count as unavailable; linked work stays outside the selection', () => {
  const work = [chat('a'), { ...chat('b', 'a'), archived: true }, { ...chat('c', 'b'), title: 'Linked review', archived: true }];
  const result = reviewScope(work, 'Review\nb\nMissing');
  assert.equal(result.count, 2);
  assert.equal(result.unavailable, 1);
  assert.deepEqual(result.missing, ['Missing']);
  assert.deepEqual([...result.outside], [['a', [work[2]]]]);
  assert.deepEqual(reviewScope(work, 'a').outside.get('a'), work.slice(1));
  assert.equal(reviewScope(work, 'a').unavailable, 0);
});

test('unknown and foreign owners cannot match, supply names or bridge groups', () => {
  const mine = (id: string) => ({ ...chat(id, 'foreign'), ownerId: 'owner' });
  const work = [mine('a'), mine('b'), { ...chat('foreign'), ownerId: 'other' }, chat('unknown', 'a')];
  const result = reviewScope(work, 'Review', 'owner');
  assert.deepEqual([...result.groups.keys()], ['a', 'b']);
  assert.equal(result.outside.size, 0);
  assert.equal(result.excluded, 0);
  const draft = localRecipientReview(work, 'a', 'Wait.', 'owner');
  assert.deepEqual(draft?.observed.map(row => row.id), ['a']);
  assert.equal(draft?.eligible, false);
});

test('review tracks the linked chain without treating unrelated rows as recipients', () => {
  const child = chat('child', 'parent'), parent = chat('parent');
  const review = (...work: ReturnType<typeof chat>[]) => localRecipientReview(work, 'child', 'Export the file.');
  const draft = review(child, parent);
  assert.notDeepEqual(review(child), draft);
  assert.notDeepEqual(review(child, { ...parent, archived: true }), draft);
  assert.deepEqual(review(child, parent, chat('other')), draft);
});

test('multiple observed links group matches and invalidate review when the relationship changes', () => {
  const child = { ...chat('child', 'one'), related: ['one', 'other'], standalone: false, privateVisibility: true };
  const work = [child, chat('one'), chat('other', 'two'), chat('two')];
  const scope = 'child\none\ntwo';
  assert.deepEqual([...reviewScope(work, scope).groups.values()].map(group => group.map(r => r.id)), [['child', 'one', 'two']]);
  const review = (change: object) => localRecipientReview([{ ...child, ...change }, ...work.slice(1)], scope, 'Wait.');
  const before = review({});
  assert.equal(before?.eligible, false);
  for (const change of [{ related: ['one'] }, { handAdded: true }, { privateVisibility: false }, { sharing: true }, { asking: 'New question?' }]) {
    assert.notDeepEqual(review(change), before);
  }
});

test('local review preserves the draft and detects edits and match changes without qualifying any row', () => {
  const work = [{ ...chat('T-A'), standalone: true, ownerId: 'owner' }];
  const scope = ' Review \nMissing\n', wording = ' Do this\n  exactly. ';
  const draft = localRecipientReview(work, scope, wording)!;
  assert.equal(draft.scope, scope);
  assert.equal(draft.wording, wording);
  assert.deepEqual(draft.missing, ['Missing']);
  assert.equal(draft.eligible, false);
  assert.equal(localRecipientReview(work, 'T-A', wording)?.eligible, false);
  assert.equal(localRecipientReview(work, ' ', wording), null);
  assert.equal(localRecipientReview(work, scope, '\n'), null);
  for (const changed of [localRecipientReview(work, scope.trim(), wording), localRecipientReview(work, scope, wording.trim()),
    ...[{ ownerId: 'other' }, { archived: true }, { projectId: 'another' }].map(change =>
      localRecipientReview([{ ...work[0], ...change }], scope, wording)),
    localRecipientReview([...work, chat('T-B')], scope, wording), localRecipientReview([chat('T-A', 'parent')], scope, wording)]) {
    assert.notEqual(JSON.stringify(changed), JSON.stringify(draft));
  }
});
