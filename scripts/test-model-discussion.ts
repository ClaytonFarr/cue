import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discussion } from '../server/model-discussion.ts';
import { proveProposal } from './model-proof.ts';

const focus = { generation: 'g', revision: 1, ask: 'day' };
const draft = { intent: 'answer', text: 'Friday.' };
const signal = AbortSignal.timeout(15000);

test('the sign-in trial requires one exact synthetic proposal and returned challenge', async () => {
  await proveProposal(async (_, propose) => propose(draft));
  await assert.rejects(proveProposal(async () => 'Friday.'), /No proposal/);
  await assert.rejects(proveProposal(async (_, propose) => { await propose(draft); return 'private fixture'; }), {message:'Fresh label mismatch.'});
  await assert.rejects(proveProposal(async (_, propose) => propose({ ...draft, target: 'other' })));
  await assert.rejects(proveProposal(async (_, propose) => {
    const first = await propose(draft);
    await propose(draft).catch(() => {});
    return first;
  }));
});

test('bind drafts to unchanged questions and discussion history to ask, owner and provider session', async () => {
  let key = 'session A', owner = 'owner', question = 'What day?', change = () => {};
  const prompts: string[] = [];
  const chat = discussion(() => owner, async () => question, () => key, async (text, propose) => {
    prompts.push(text);
    await propose(draft);
    change();
    return 'Ready for review.';
  });
  const run = () => chat(focus, 'Draft Friday.', signal);
  assert.deepEqual(await run(), { reply: 'Ready for review.', draft });
  await run();
  assert.match(prompts[1], /Ready for review/);
  key = 'session B';
  await run();
  assert.doesNotMatch(prompts[2], /Ready for review|session|owner/);
  change = () => { question = 'Which month?'; };
  await assert.rejects(run());
  change = () => { owner = 'someone else'; };
  await assert.rejects(run());
  assert.doesNotMatch(prompts[4], /What day|"draft"/);
  assert.deepEqual(JSON.parse(prompts[4]).history, [{ name: 'Puck', text: 'Draft Friday.', reply: 'Ready for review.' }]);
  change = () => { key = 'session C'; };
  await assert.rejects(run());
  key = '';
  await assert.rejects(run());
  assert.equal(prompts.length, 6);
});

test('discard invalid, extra and duplicate proposals even when the agent catches the rejection', async () => {
  for (const value of [null, { ...draft, text: ' ' }, { ...draft, intent: 'send' }, { ...draft, destination: 'other' }, draft]) {
    let calls = 0;
    const chat = discussion(() => 'owner', async () => 'When?', () => 'account', async (_, propose) => {
      calls++;
      await propose(value).catch(() => {});
      if (value === draft) await propose(draft).catch(() => {});
      return 'Success';
    });
    await assert.rejects(chat(focus, 'Draft Friday.', signal));
    assert.equal(calls, 1);
  }
});

test('no stale, concurrent or cancelled turn can add a reply or start a fallback', async () => {
  let calls = 0, valid = false;
  const controller = new AbortController();
  const chat = discussion(() => 'owner', async () => valid ? 'When?' : null, () => 'account', async () => {
    calls++;
    controller.abort();
    return 'late';
  });
  await assert.rejects(chat(focus, 'Discuss', signal));
  valid = true;
  await Promise.all([assert.rejects(chat(focus, 'Discuss', controller.signal)), assert.rejects(chat(focus, 'Again', signal))]);
  assert.equal(calls, 1);
});
