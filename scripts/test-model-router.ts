import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { suggest, type Screen } from '../server/model-router.ts';

const focus: Screen = { ask: 'roof', question: 'Which roof material should we order?', commands: ['show:cost', 'show:lifespan'] };
const worker = [0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
test('only one confident, current choice may be suggested', async () => {
  const ask = (scores: number[], text = 'Ask the worker for a quote.', screen = focus) => suggest(screen, text, async () => scores);
  assert.deepEqual(await ask(worker), { kind: 'askWorker', ask: 'roof' });
  assert.deepEqual(await ask([0,0,0,0,0,0,0,1,0,0], 'Buy it.'), { kind: 'answer', ask: 'roof' });
  assert.deepEqual(await ask([1,0,0,0,0,0,0,0,0,0], 'Why?'), { kind: 'discuss' });
  for (const scores of [[], worker.slice(1), [...worker, 0], worker.with(0, NaN), worker.with(0, -1), worker.with(6, .5), worker.with(6,.9).with(0,.1)]) {
    assert.equal((await ask(scores)).kind, 'clarify');
  }
  for (const text of ['Maybe send it.', 'Order it. Scratch that.', 'Do not forward this.', 'Yes', 'Use that idea.', 'Wait ...']) {
    assert.equal((await ask(worker, text)).kind, 'clarify');
  }
  for (const screen of [{ ...focus, blocked: true }, { ...focus, commands: ['show:x', 'show:x'] }]) {
    assert.equal((await ask(worker, 'Send a question.', screen as Screen)).kind, 'clarify');
  }
  assert.equal((await suggest(focus, 'Hello', async () => { throw new Error('missing'); })).kind, 'clarify');
});

test('the Studio score replay preserves target and intent, including all abstentions', async () => {
  const cases = readFileSync('docs/router-studio.md', 'utf8').split('```text\n')[1].split('\n```')[0].split('\n');
  const rows = readFileSync('docs/router-studio.csv', 'utf8').split('\n').filter(row => row.startsWith('gliner,'));
  assert.equal(rows.length, 32);
  assert.equal(cases.length, 32);
  let correct = 0;
  for (const [index, line] of cases.entries()) {
    const [state, expected, text] = line.split('|');
    const [, n, outcome, , ...raw] = rows[index].split(',');
    assert.equal(+n, index + 1);
    const screen: Screen = state === 'H' ? { commands: ['filter:North','filter:South'] } : { ...focus, blocked: state !== 'F' };
    const result = await suggest(screen, text, async () => raw.filter(Boolean).map(Number));
    if (result.kind === 'clarify') {
      assert.ok(['thinking', 'unsure'].includes(outcome));
    } else {
      assert.ok(index < 20);
      assert.equal(result.kind === 'command' ? result.command : result.kind, expected);
      assert.equal(result.kind === 'command' ? result.command.split(':')[1] : result.kind, outcome);
      if ('ask' in result) assert.equal(result.ask, 'roof');
      correct++;
    }
  }
  assert.equal(correct, 7);
});
