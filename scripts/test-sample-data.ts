import assert from 'node:assert/strict';
import test from 'node:test';
import { ranked } from '../server/cue-loop.ts';
import { DEMO_STATES, demoAnswer, demoState, enterDemo } from '../ui/lib/demo-states.ts';
import { sampleAnswer, sampleCue, sampleOn, setSample } from '../ui/lib/sample-data.ts';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', { value: {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, v),
  removeItem: (k: string) => storage.delete(k),
} });
Object.assign(globalThis, { location: { origin: 'https://sample.invalid', assign() {}, reload() {} } });
test.beforeEach(() => storage.clear());

test('sample decks match helper order and urgency for every size and priority', () => {
  for (const level of ['none', 'few', 'normal', 'many'] as const) {
    const { pinned } = sampleAnswer('sidebar', level).body as { pinned: { id: string }[] };
    for (const focus of [undefined, 'amp', 'felt', 'consult'] as const) {
      const snapshot = sampleCue(level, focus);
      const expected = ranked(snapshot, new Set(pinned.map(p => p.id)));
      assert.deepEqual(snapshot.deck, expected.deck);
      assert.equal(snapshot.deck.length === 0, level === 'none');
      assert.ok(snapshot.deck.length < snapshot.record.asks.length, 'exclude history');
    }
  }
  const { deck } = sampleCue('normal');
  assert.ok(deck.some(d => d.urgent) && deck.some(d => !d.urgent));
  assert.notDeepEqual(sampleCue('normal', 'felt').deck, sampleCue('normal', 'amp').deck);
});

test('sample and standalone demos never fall through to personal reads, discussion, actions or voice', () => {
  for (const id of [null, ...DEMO_STATES.map(s => s.id)]) {
    storage.clear();
    if (id) enterDemo(id); else setSample(true);
    assert.ok(sampleOn());
    for (const path of ['cue/discussion', 'cue/discussion?ask=a-private', 'voice/models', 'account', 'puck/settings', 'sidebar', 'coordinator', 'future/private']) {
      const answer = demoAnswer(path, 'GET');
      assert.ok(answer && answer !== 'hang', `${id}: ${path}`);
      if (path.startsWith('cue/discussion') && answer.status === 200) assert.deepEqual(answer.body, []);
    }
    for (const path of ['cue', 'cue/discussion', 'cue/interval', 'cue/direction', 'cue/direction/plan', 'voice/models', 'voice/start', 'voice/offer', 'voice/typed']) {
      const answer = demoAnswer(path, 'POST');
      assert.ok(answer && answer !== 'hang' && answer.status === 409, `${id}: ${path}`);
    }
    const audio = demoState()?.answer?.('voice/transcribe', 'POST');
    assert.ok(audio && audio !== 'hang' && audio.status === 409);
  }
});

test('first run has an empty deck, and exiting an overlay preserves sample isolation until Live Data', () => {
  setSample(true);
  enterDemo('first');
  const first = demoAnswer('cue', 'GET');
  assert.ok(first && first !== 'hang');
  assert.deepEqual((first.body as { deck: unknown[] }).deck, []);
  enterDemo(null);
  assert.ok(demoAnswer('cue/discussion', 'GET'));
  setSample(false);
  assert.equal(demoAnswer('cue/discussion', 'GET'), undefined);
  assert.equal(demoAnswer('cue', 'POST'), undefined);
  assert.equal(demoState(), null);
});
