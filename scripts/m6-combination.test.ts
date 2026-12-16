// Run only in the disposable M8 checkout. The standalone base has no classifier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage } from '../server/cue-route.ts';

test('routing sees neither discussion nor character and cannot act on ambiguous assent', async () => {
  const question = 'Which fruit should we pack?', text = 'What would you recommend?';
  const ask = { id: 'a', question, state: 'open', subject: 'fruit', sources: [{ thread: 'worker', message: 'last' }] };
  const focus = { generation: 'g', revision: 1, ask: 'a', text, id: 'discussion-test-01' };
  const access = { owner: () => 'owner', knowledge: { read: async () => ({ ...focus, record: { revision: 1, asks: [ask], directions: [] },
    unavailable: { subjects: [] }, provisional: [], staleSources: [] }) },
    work: async () => ({ owner: 'owner', thread: 'worker', open: true, blocked: false, latest: 'last' }) };
  const prompts: string[] = [];
  const agent = { signal: new AbortController().signal, generate: async (prompt: string) => {
    prompts.push(prompt); return JSON.stringify({ intent: 'discuss', reply: 'initial' });
  }, discuss: async () => 'Finch: apricot' };
  const submit = (input: typeof focus) => routeMessage(input, access, { send: () => assert.fail('unexpected send') }, agent);
  assert.equal((await submit(focus)).reply, 'Finch: apricot');
  assert.equal((await submit({ ...focus, id: 'discussion-test-02', text: 'ok, do that then' })).intent, 'clarify');
  await submit({ ...focus, id: 'discussion-test-03' });
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.doesNotMatch(prompt, /Finch|apricot/);
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)!), { question, message: text });
  }
});
