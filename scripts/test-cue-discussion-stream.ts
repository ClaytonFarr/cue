import assert from 'node:assert/strict';
import test from 'node:test';
import { readDiscussionStream } from '../ui/lib/cue-discussion-stream.ts';

const lines = [{ role: 'user', text: 'Why?', at: 1 }, { role: 'agent', text: 'A\n🌿', at: 2 }];
const frames = [{ text: 'A\n' }, { text: '🌿' }, { lines }].map(event => JSON.stringify(event) + '\n');

test('UTF-8 and frame boundaries are independent; only a matching terminal transcript completes', async () => {
  const response = new Response(new ReadableStream({ start(controller) {
    for (const byte of new TextEncoder().encode(frames.join(''))) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } }));
  const seen: string[] = [];
  assert.deepEqual(await readDiscussionStream(response, () => {}, text => seen.push(text)), lines);
  assert.deepEqual(seen, ['A\n', 'A\n🌿']);
  for (const body of [frames[0], frames[0] + frames[2], frames.join('').trimEnd(), frames.join('') + frames[0], '{"tool":true}\n', 'secret\n']) {
    await assert.rejects(readDiscussionStream(new Response(body), () => {}, () => {}), /Discussion interrupted/);
  }
});

test('revocation stops even already-buffered frames', async () => {
  const signal = new AbortController(), seen: string[] = [];
  await assert.rejects(readDiscussionStream(new Response(frames.join('')), () => signal.signal.throwIfAborted(), text => {
    seen.push(text);
    signal.abort();
  }), { name: 'AbortError' });
  assert.deepEqual(seen, ['A\n']);
});
