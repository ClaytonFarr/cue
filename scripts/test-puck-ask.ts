/** The Puck asker over a scripted Puck: replies are matched to prompts only by order, so prompts must take turns. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { puckAsker } from '../server/puck-ask.ts';

/**
 * Puck answers during the asker's wait step, newest pending prompt first, so without turns a later prompt's answer
 * lands before an earlier one's. `silent` prompts get no answer until `release()`, which models a late reply.
 */
function scripted() {
  const state = new Map<string, { thread: string; chars: number }>();
  const replies = new Map<string, { message: string; text: string }[]>();
  const pending: { thread: string; prompt: string }[] = [];
  const silent = new Set<string>();
  let n = 0;
  const answer = (p: { thread: string; prompt: string }) => replies.get(p.thread)!.push({ message: `M-${p.prompt}`, text: `answer to ${p.prompt}` });
  const io = {
    load: (name: string) => state.get(name) ?? null,
    save: (name: string, s: { thread: string; chars: number }) => { state.set(name, s); },
    usable: async () => true,
    start: async () => { const t = `T-${++n}`; replies.set(t, []); return t; },
    last: async (thread: string) => replies.get(thread)!.at(-1),
    send: async (thread: string, prompt: string) => { pending.push({ thread, prompt }); },
    budget: 1000,
    wait: async () => {
      await new Promise(r => setImmediate(r));
      const i = pending.findLastIndex(p => !silent.has(p.prompt));
      if (i >= 0) answer(pending.splice(i, 1)[0]);
    },
    timeoutMs: 0,
  };
  return { io, state, silent, release: (prompt: string) => { const i = pending.findIndex(p => p.prompt === prompt); answer(pending.splice(i, 1)[0]); } };
}

test('two prompts at once each get the answer to their own prompt', async () => {
  const s = scripted();
  s.io.timeoutMs = 60_000;
  const ask = puckAsker(s.io);
  await ask('planner', 'Planning', 'W'); // the planning conversation already exists, as in use
  const [a, b] = await Promise.all([ask('planner', 'Planning', 'X'), ask('planner', 'Planning', 'Y')]);
  assert.equal(a, 'answer to X');
  assert.equal(b, 'answer to Y');
});

test('a prompt that times out retires its conversation, so its late reply never answers the next prompt', async () => {
  const s = scripted();
  const ask = puckAsker(s.io);
  s.silent.add('X');
  await assert.rejects(ask('planner', 'Planning', 'X'), (e: any) => e.status === 504);
  const first = s.state.get('planner')!.thread;
  s.release('X'); // the late answer to X lands in the old conversation
  s.io.timeoutMs = 60_000;
  assert.equal(await ask('planner', 'Planning', 'Y'), 'answer to Y');
  assert.notEqual(s.state.get('planner')!.thread, first, 'a new conversation was started');
});
