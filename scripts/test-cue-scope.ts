import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewScope } from '../ui/lib/cue-scope.ts';

const chat = (id: string, startedBy?: string) => ({ id, title: 'Review', kind: 'chat' as const, projectName: 'Cue', startedBy });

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
});
