/** The one-shot Puck reading over a scripted Puck: each prompt gets its own conversation, archived once it ends. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { puckAsker } from '../server/puck-ask.ts';
import { puckReply } from '../server/amp/history.ts';

for (const job of ['ask reading', 'answer check']) test(`${job} accepts only the matching timestamp-only Puck echo`, async () => {
  const prompt = `Cue ${job}.\nExact wording.`;
  for (const variant of ['timestamp', 'owner', 'changed', 'foreign', 'wrong ID']) {
    const { io, archived } = scripted();
    const echo = { role: 'user', messageId: 42, protocolMessageID: variant === 'wrong ID' ? 'M-other' : 'M-local',
      meta: { sentAt: 123, ...(['owner', 'foreign'].includes(variant) && { fromUserID: variant }) },
      content: [{ type: 'text', text: variant === 'changed' ? prompt + ' ' : prompt }] };
    const answer = { role: 'assistant', protocolMessageID: 'M-answer', state: { type: 'complete' }, content: [{ type: 'text', text: 'Final' }] };
    const ask = puckAsker({ ...io, timeoutMs: -1, send: async () => 'M-local',
      last: async (_, id, text) => puckReply([echo, answer], id, 'owner', text) });
    const result = ask('Cue (background)', prompt);
    if (variant === 'timestamp' || variant === 'owner') assert.equal(await result, 'Final');
    else await assert.rejects(result, { status: 504 });
    assert.deepEqual(archived, ['T-1']);
  }
});

/** Puck answers a prompt during the asker's wait step, unless the prompt is silent (a reply that never comes in time). */
function scripted() {
  const replies = new Map<string, { message: string; text: string }[]>();
  const pending: { thread: string; prompt: string }[] = [];
  const silent = new Set<string>();
  const archived: string[] = [], titles: string[] = [];
  let n = 0;
  const io = {
    start: async (title: string) => { titles.push(title); const t = `T-${++n}`; replies.set(t, []); return t; },
    last: async (thread: string) => replies.get(thread)!.at(-1),
    send: async (thread: string, prompt: string) => { pending.push({ thread, prompt }); return `M-${prompt}`; },
    archive: async (thread: string) => { archived.push(thread); },
    wait: async () => {
      await new Promise(r => setImmediate(r));
      const i = pending.findLastIndex(p => !silent.has(p.prompt));
      if (i >= 0) { const p = pending.splice(i, 1)[0]; replies.get(p.thread)!.push({ message: `M-${p.prompt}`, text: `answer to ${p.prompt}` }); }
    },
    timeoutMs: 60_000,
  };
  return { io, silent, archived, titles };
}

test('two prompts at once each get their own conversation and their own answer, and both are archived', async () => {
  const s = scripted();
  const ask = puckAsker(s.io);
  const [a, b] = await Promise.all([ask('Cue (background)', 'X'), ask('Cue (background)', 'Y')]);
  assert.equal(a, 'answer to X');
  assert.equal(b, 'answer to Y');
  assert.deepEqual(s.titles, ['Cue (background)', 'Cue (background)']);
  assert.deepEqual(s.archived.sort(), ['T-1', 'T-2']);
});

test('a prompt that times out is archived too, and the next prompt starts fresh', async () => {
  const s = scripted();
  s.io.timeoutMs = 0;
  const ask = puckAsker(s.io);
  s.silent.add('X');
  await assert.rejects(ask('Cue (background)', 'X'), (e: any) => e.status === 504);
  assert.deepEqual(s.archived, ['T-1']);
  s.io.timeoutMs = 60_000;
  assert.equal(await ask('Cue (background)', 'Y'), 'answer to Y');
  assert.deepEqual(s.archived, ['T-1', 'T-2']);
});

test('a failed archive does not lose the answer', async () => {
  const s = scripted();
  s.io.archive = async () => { throw new Error('archiveThread: 500'); };
  const ask = puckAsker(s.io);
  assert.equal(await ask('Cue (background)', 'X'), 'answer to X');
});

test('a reading still running is not archived by a second reading that starts beside it', async () => {
  const s = scripted();
  const ask = puckAsker(s.io);
  s.silent.add('X');
  const first = ask('Cue (background)', 'X');
  await new Promise(r => setImmediate(r));
  assert.equal(await ask('Cue (background)', 'Y'), 'answer to Y');
  assert.deepEqual(s.archived, ['T-2']);
  s.silent.delete('X');
  assert.equal(await first, 'answer to X');
  assert.deepEqual(s.archived, ['T-2', 'T-1']);
});
