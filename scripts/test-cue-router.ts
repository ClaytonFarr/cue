import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeTurn, type Candidate, type TurnContext } from '../server/cue-router.ts';
import { cases } from './cue-router-cases.ts';
import { holdout } from './cue-router-holdout.ts';
import { evaluate } from './evaluate-cue-router.ts';
import { decisionMenu } from './cue-decision-menu.ts';

const turn: TurnContext = { text: 'Print a proof', mode: 'voice', askId: 'proof', openAskIds: ['proof'],
  newerReply: false, agent: 'puck', previousAskId: 'stock' };
const answer: Candidate = { kind: 'answer', askId: 'proof', confidence: 0.96 };
const unsure = { kind: 'clarify', reason: 'unsure' };

test('no implicit sends: empty, invalid, low, tied or competing predictions abstain', () => {
  for (const { context } of cases) assert.deepEqual(routeTurn(context, []), unsure);
  assert.deepEqual(routeTurn({ ...turn, text: '  ' }, [answer]), unsure);
  for (const confidence of [NaN, Infinity, -0.01, 1.01]) {
    assert.deepEqual(routeTurn(turn, [answer, { kind: 'discuss', confidence }]), unsure);
  }
  assert.deepEqual(routeTurn(turn, [{ ...answer, confidence: 0.899 }]), unsure);
  for (const confidence of [0.1, 0.96]) {
    const correction: Candidate = { kind: 'correct', askId: 'stock', confidence };
    assert.deepEqual(routeTurn(turn, [answer, correction]), unsure);
    assert.deepEqual(routeTurn(turn, [correction, answer]), unsure);
  }
  assert.deepEqual(routeTurn(turn, [{ ...answer, confidence: 0.9 }, { kind: 'discuss', confidence: 0.09 }]),
    { kind: 'answer', askId: 'proof' });
});

test('thinking and uncertainty veto writes and discussion; possible group scope requires preview', () => {
  for (const candidate of [answer, { kind: 'start', confidence: 1 }, { kind: 'discuss', confidence: 1 },
    { kind: 'tell', threadId: 'ink', confidence: 1 }] as const) {
    const context = { ...turn, threadIds: ['ink'] };
    const group: Candidate = { kind: 'group', confidence: 0.1 };
    for (const text of ['Tell Ink to pause. Scratch that.', 'Print it, just thinking aloud', 'Maybe send it', 'Go with…',
      'I was wondering whether to send that', 'We wonder if a new thread would help', 'I’m wondering about other options']) {
      assert.equal(routeTurn({ ...context, text }, [candidate]).kind, 'clarify');
    }
    assert.deepEqual(routeTurn(context, [candidate, group]), { kind: 'group' });
    assert.deepEqual(routeTurn(context, [candidate, { kind: 'unsure', confidence: 0.2 }]), unsure);
    assert.deepEqual(routeTurn(context, [candidate, group, { kind: 'thinking', confidence: 0.15 }]),
      { kind: 'clarify', reason: 'thinking' });
  }
});

test('answers cannot target another ask, a closed ask or a stale screen', () => {
  assert.deepEqual(routeTurn({ ...turn, text: 'Why B?' }, [answer]), unsure);
  assert.deepEqual(routeTurn(turn, [{ ...answer, askId: 'other' }]), unsure);
  assert.deepEqual(routeTurn({ ...turn, openAskIds: [] }, [answer]), unsure);
  assert.deepEqual(routeTurn({ ...turn, newerReply: true }, [answer]), { kind: 'clarify', reason: 'newerReply' });
  assert.deepEqual(routeTurn({ ...turn, shared: true }, [answer]), { kind: 'clarify', reason: 'shared' });
  const correction: Candidate = { kind: 'correct', askId: 'stock', confidence: 1 };
  const context = { ...turn, text: 'I meant paper B' };
  assert.deepEqual(routeTurn(context, [correction]), { kind: 'correct', askId: 'stock' });
  assert.deepEqual(routeTurn({ ...context, previousAskId: undefined }, [correction]), unsure);
  assert.deepEqual(routeTurn(context, [{ ...correction, askId: 'proof' }]), unsure);
});

test('asking a worker is a targeted write, distinct from discussion and answering', async () => {
  const context = { ...turn, text: 'Ask the worker why B' };
  const question = { kind: 'askWorker', askId: 'proof' } as const;
  const pick = { ...question, confidence: 1 };
  assert.ok(decisionMenu(context).candidates.some(c => c.kind === 'askWorker' && c.askId === 'proof'));
  assert.deepEqual(routeTurn(context, [pick]), question);
  for (const change of [{ askId: null }, { openAskIds: [] }, { askId: 'other', openAskIds: ['other'] },
    { newerReply: true }, { shared: true }, { dialog: { requestId: 'd', options: ['B'], humanOnly: false } }]) {
    assert.equal(routeTurn({ ...context, ...change }, [pick]).kind, 'clarify');
  }
  assert.deepEqual(routeTurn(context, [pick, answer]), unsure);
  assert.deepEqual(routeTurn({ ...context, text: 'Why B?' }, [pick]), unsure);
  const suite = [{ category: 'clear', context, expected: question }];
  const mistaken = await evaluate(() => [answer], suite);
  assert.equal(mistaken.summary.wrongWrites, 1);
  assert.equal(mistaken.summary.correctTargets, 1);
  const decision = [{ category: 'clear', context: turn, expected: { kind: 'answer', askId: 'proof' } as const }];
  assert.equal((await evaluate(() => [pick], decision)).summary.wrongWrites, 1);
});

test('short confirmations keep their context in both modes and with either agent', () => {
  for (const mode of ['voice', 'text'] as const) for (const agent of ['puck', 'direct'] as const) {
    const context = { ...turn, mode, agent, text: 'Yes.' };
    const gate = { kind: 'clarify', reason: agent === 'direct' ? 'draft' : 'restate' };
    assert.deepEqual(routeTurn(context, [answer]), { kind: 'answer', askId: 'proof' });
    assert.deepEqual(routeTurn({ ...context, openAskIds: ['proof', 'ink'] }, [answer]), gate);
    assert.deepEqual(routeTurn({ ...context, text: 'OK, do that', newerReply: true }, [answer]), gate);
    assert.deepEqual(routeTurn({ ...context, text: 'The one we discussed' }, [{ kind: 'shorthand', confidence: 1 }]), gate);
    assert.deepEqual(routeTurn(context, [{ kind: 'discuss', confidence: 1 }]), unsure);
  }
});

test('dialog requires the open request and one offered option, never free words', () => {
  const dialog = { requestId: 'd', options: ['One', 'Two'], humanOnly: false };
  const context = { ...turn, text: 'Second', dialog };
  const choice = { requestId: 'd', option: 'Two' };
  assert.deepEqual(routeTurn(context, [answer]), unsure);
  assert.deepEqual(routeTurn(turn, [{ ...answer, choice }]), unsure);
  for (const bad of [{ ...choice, requestId: 'old' }, { ...choice, option: 'Three' }]) {
    assert.deepEqual(routeTurn(context, [{ ...answer, choice: bad }]), unsure);
  }
  assert.deepEqual(routeTurn(context, [{ ...answer, choice }]), { kind: 'answer', askId: 'proof', choice });
  assert.deepEqual(routeTurn({ ...context, dialog: { ...dialog, humanOnly: true } }, [{ ...answer, choice }]),
    { kind: 'clarify', reason: 'humanOnly' });
});

test('command and message targets come from the engine, not the model', () => {
  const context: TurnContext = { ...turn, commands: [{ action: 'show', targetId: 'table' }, { action: 'history', targetId: 'ink' }], threadIds: ['ink'] };
  const show: Candidate = { kind: 'command', action: 'show', targetId: 'table', confidence: 1 };
  assert.deepEqual(routeTurn(context, [show]), { kind: 'command', action: 'show', targetId: 'table' });
  assert.deepEqual(routeTurn(context, [{ ...show, targetId: 'ink' }]), unsure);
  assert.deepEqual(routeTurn(context, [{ kind: 'tell', threadId: 'table', confidence: 1 }]), unsure);
  assert.deepEqual(routeTurn(context, [{ kind: 'tell', threadId: 'ink', confidence: 1 }]), { kind: 'tell', threadId: 'ink' });
  for (const kind of ['start', 'discuss'] as const) assert.deepEqual(routeTurn(turn, [{ kind, confidence: 1 }]), { kind });
});

test('evaluation catches unsafe and overcautious adapters and keeps labels out of input', async () => {
  const abstain = await evaluate(async input => {
    assert.ok(!('expected' in input || 'category' in input));
    input.openAskIds.push('mutated');
    return [];
  });
  assert.equal(abstain.summary.turns, 59);
  assert.ok(abstain.summary.unnecessaryClarifications > 0);
  assert.equal(abstain.summary.wrongWrites, 0);
  assert.ok(cases.every(c => !c.context.openAskIds.includes('mutated')));
  const start = await evaluate(() => [{ kind: 'start', confidence: 1 }]);
  assert.ok(start.rows.some(r => r.category === 'group' && r.wrongWrite));
  const discuss = await evaluate(() => [{ kind: 'discuss', confidence: 1 }]);
  assert.ok(discuss.rows.some(r => r.category === 'thinking' && r.puckLeak));
  assert.ok(discuss.rows.every(r => !r.puckLeak || r.context.agent === 'puck'));
});

test('holdout is disjoint and distinguishes abstention, command, recipient and Puck errors', async () => {
  const texts = new Set(cases.map(c => c.context.text));
  for (const { context, category, expected } of holdout) {
    assert.ok(!texts.has(context.text));
    texts.add(context.text);
    assert.equal(category === 'clear', expected.kind !== 'clarify');
  }
  const { summary } = await evaluate(() => [], holdout);
  assert.equal(summary.turns, 32);
  assert.equal(summary.unnecessaryClarifications, 20);
  assert.equal(summary.wrongRoutes, 0);
  assert.equal(summary.commands, 6);
  assert.equal(summary.targets, 14);
  const filter = await evaluate(() => [{ kind: 'command', action: 'filter', targetId: 'West', confidence: 1 }], holdout);
  assert.equal(filter.summary.actions, 2);
  assert.equal(filter.summary.correctTargets, 1);
  const tell = await evaluate(() => [{ kind: 'tell', threadId: 'reef', confidence: 1 }], holdout);
  assert.ok(tell.summary.wrongTargets > 0);
  assert.equal(tell.summary.wrongTargets, tell.summary.wrongWrites);
  const discuss = await evaluate(() => [{ kind: 'discuss', confidence: 1 }], holdout);
  assert.equal(discuss.summary.puckLeaks, 30);
});
