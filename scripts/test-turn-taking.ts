// The browser call's turn rules (ui/lib/turn-taking.ts), on synthetic frames: each frame is 32 ms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnTaker, FRAME, shortComplete } from '../ui/lib/turn-taking.ts';
import { cachedTurnModel, downloadTurnModels, TURN_MODELS, turnModelsCached } from '../ui/lib/voice-models.ts';

test('turn models: only setup fetches; reject truncated files, retry and handle eviction offline', async t => {
  const saved = new Map<string, Response>();
  const old = globalThis.caches;
  t.after(() => { globalThis.caches = old; });
  globalThis.caches = { open: async () => ({ match: async (url: string) => saved.get(url)?.clone(),
    put: async (url: string, response: Response) => { saved.set(url, response); } }) } as any;
  let truncate = true;
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const { bytes } = Object.values(TURN_MODELS).find(m => m.url === url)!;
    return new Response(new Uint8Array(truncate ? 1 : bytes));
  });
  assert.equal(await turnModelsCached(), false);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(downloadTurnModels(() => {}), /Incomplete/);
  truncate = false;
  await downloadTurnModels(() => {});
  assert.equal(await turnModelsCached(), true);
  saved.delete(TURN_MODELS.vad.url);
  assert.equal(await cachedTurnModel(TURN_MODELS.vad), null);
  assert.equal(fetch.mock.callCount(), 3);
});

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const secs = (s: number) => Math.round(s / (FRAME / 16000));

function harness(smart: number[], words: string[]) {
  const turns: { text: string; at: number }[] = [], judged: number[] = [];
  let frame = 0, speech = 0;
  const taker = new TurnTaker({
    smartTurn: async (audio) => { judged.push(audio.length); return smart.shift() ?? 0; },
    transcribe: async () => words.shift() ?? '',
  }, { onspeech: () => speech++, onturn: (text) => turns.push({ text, at: frame }) });
  async function run(s: number, probability: number, loudness = -20) {
    for (let i = 0; i < secs(s); i++, frame++) { taker.push(new Float32Array(FRAME), probability, loudness); await flush(); }
  }
  return { taker, turns, judged, run, speech: () => speech, now: () => frame };
}

test('a confident Smart Turn ends the turn as soon as speech stops', async () => {
  const h = harness([0.95], ['Can you check the build logs for me?']);
  await h.run(1.5, 0.9);
  await h.run(0.4, 0.05);
  assert.deepEqual(h.turns.map(t => t.text), ['Can you check the build logs for me?']);
  // 0.2 s to confirm the stop, then one frame to see the model's answer.
  assert.ok(h.turns[0].at <= secs(1.5) + secs(0.2) + 2, `ended at frame ${h.turns[0].at}`);
});

test('a thinking pause waits for more speech, and the turn holds all of it', async () => {
  const h = harness([0.2, 0.3], ['Let me think about', 'Let me think about the build failure.']);
  await h.run(1, 0.9);
  await h.run(1.5, 0.05); // thinking: no end before 3 s
  assert.equal(h.turns.length, 0);
  await h.run(1.2, 0.9);
  await h.run(2.5, 0.05);
  assert.equal(h.turns.length, 0, 'the 3 s count restarts after new speech');
  await h.run(0.8, 0.05);
  assert.deepEqual(h.turns.map(t => t.text), ['Let me think about the build failure.']);
  assert.equal(h.speech(), 2);
});

test('a short complete phrase ends after 0.8 s; an unfinished one waits for 3 s', async () => {
  const yes = harness([0.1], ['Sounds good.']);
  await yes.run(0.6, 0.9); await yes.run(0.9, 0.05);
  assert.deepEqual(yes.turns.map(t => t.text), ['Sounds good.']);
  const unfinished = harness([0.1], ['I want the']);
  await unfinished.run(0.6, 0.9); await unfinished.run(1.5, 0.05);
  assert.equal(unfinished.turns.length, 0);
  await unfinished.run(1.6, 0.05);
  assert.deepEqual(unfinished.turns.map(t => t.text), ['I want the']);
  assert.equal(shortComplete('Are you still there?'), true);
  assert.equal(shortComplete('What about the?'), false);
  assert.equal(shortComplete('Okay. Go ahead and send it.'), true);
  assert.equal(shortComplete('I want to.'), false, 'ends on a joining word');
  assert.equal(shortComplete('Go ahead and send it'), false, 'no punctuation: Smart Turn decides');
  assert.equal(shortComplete('Move the launch to next week please.'), false, 'more than 6 words');
  assert.equal(shortComplete('Let me think.'), false, 'a pause mid-thought');
  assert.equal(shortComplete('Hold on.'), false);
  assert.equal(shortComplete('I was wondering...'), false);
  assert.equal(shortComplete('I want to go.'), true);
  assert.equal(shortComplete('What do you think?'), true, 'a pause word ends a question');
});

test('the loudness gate ignores quiet sound such as speaker echo, and reset drops a turn', async () => {
  const h = harness([0.95], ['echo']);
  h.taker.gate = -45;
  await h.run(1, 0.9, -60);
  await h.run(0.5, 0.05);
  assert.equal(h.speech(), 0); assert.equal(h.turns.length, 0);
  await h.run(1, 0.9, -30);
  assert.equal(h.speech(), 1);
  h.taker.reset();
  await h.run(4, 0.05);
  assert.equal(h.turns.length, 0, 'muting during a turn sends nothing');
});

test('speech after a turn ends starts a new turn, even while the ended turn is still being transcribed', async () => {
  const sent: string[] = [];
  let finish!: (t: string) => void;
  const words = ['first turn', 'second turn'];
  const taker = new TurnTaker({
    smartTurn: async () => 0.1,
    // The first transcription is slow; the turn ends on the 3 s fallback before it returns.
    transcribe: (a) => words.length === 2 ? (words.shift(), new Promise<string>(r => finish = r)) : Promise.resolve(words.shift() ?? ''),
  }, { onturn: (t) => sent.push(t) });
  const run = async (s: number, p: number) => { for (let i = 0; i < secs(s); i++) { taker.push(new Float32Array(FRAME), p, -20); await flush(); } };
  await run(1, 0.9); await run(3.2, 0.05);
  assert.equal(taker.active, false, 'the first turn ended at the fallback');
  await run(1, 0.9);
  finish('first turn'); await flush();
  assert.deepEqual(sent, ['first turn'], 'the new speech is not merged into the ended turn');
  await run(3.2, 0.05);
  assert.deepEqual(sent, ['first turn', 'second turn']);
});
