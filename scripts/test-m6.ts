import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { Discussions } from '../server/discussions.ts';

function fixture() {
  const db = new Database(':memory:');
  const history = new Map<string, any[]>();
  let available = true, fresh = true, sends = 0;
  const open = (scope = 'me') => new Discussions(db, scope, {
    create: async () => {
      const id = `puck-${history.size}`;
      history.set(id, []);
      return id;
    },
    owned: async () => available,
    history: async id => [...history.get(id)!],
    send: async (id, mid, prompt) => {
      sends++;
      history.get(id)!.push({ role: 'user', protocolMessageID: mid, content: [{ type: 'text', text: prompt }] },
        { role: 'assistant', protocolMessageID: `reply-${sends}`, state: { type: 'complete', stopReason: 'end_turn' }, content: [{ type: 'text', text: `advice ${sends}` }] });
    },
  });
  const turn = (d: Discussions, ask: string, text: string) => d.discuss({ ask, question: `question ${ask}`, text, id: `id-${text}` }, async () => fresh);
  return { open, turn, history, count: () => sends, unavailable: () => available = false, stale: () => fresh = false };
}

test('A/B/A resumes by ask, not work or owner; character is scoped and reversible', async () => {
  const { open, turn, history } = fixture();
  const d = open();
  d.character({ name: 'Finch', style: 'brief' });
  await turn(d, 'a', 'apricot');
  await turn(d, 'b', 'blueberry');
  const resumed = open();
  assert.deepEqual(resumed.character(), { name: 'Finch', style: 'brief' });
  assert.equal(open('other').character(), null);
  assert.deepEqual(await open('other').view('a'), []);
  assert.deepEqual(await resumed.view('next'), []);
  resumed.character(null);
  await turn(resumed, 'a', 'recall');
  assert.equal(history.size, 2);
  const [a, b] = [...history.values()];
  assert.match(a[0].content[0].text, /Finch/);
  assert.match(a[0].content[0].text, /brief/i);
  assert.doesNotMatch(a[2].content[0].text, /Finch/);
  assert.doesNotMatch(JSON.stringify(a), /blueberry|question b|advice 2/);
  assert.doesNotMatch(JSON.stringify(b), /apricot|question a|recall/);
  assert.deepEqual(await resumed.view('a'), [
    { name: 'Finch', text: 'apricot', reply: 'advice 1' }, { name: 'Puck', text: 'recall', reply: 'advice 3' },
  ]);
});

test('no second send on race, replay, loss of access or stale ask', async () => {
  const f = fixture(), d = f.open();
  const results = await Promise.allSettled([f.turn(d, 'a', 'one'), f.turn(f.open(), 'a', 'two')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(f.turn(f.open(), 'a', 'one'));
  f.unavailable();
  await assert.rejects(d.view('a'));
  await assert.rejects(f.turn(d, 'a', 'again'));
  f.stale();
  await assert.rejects(f.turn(d, 'b', 'changed'));
  assert.equal(f.count(), 1);
});

test('a foreign message breaks continuity rather than lending its reply to the next turn', async () => {
  const f = fixture(), d = f.open();
  await f.turn(d, 'a', 'one');
  f.history.get('puck-0')!.push({ role: 'user', protocolMessageID: 'outside' });
  await assert.rejects(f.turn(d, 'a', 'two'));
  assert.equal(f.count(), 1);
});
