import test from 'node:test';
import assert from 'node:assert/strict';
import { CueLoop, CueUrgency, ranked } from '../server/cue-loop.ts';
import { deckRequest, sessionDeck } from '../server/cue-ranking.ts';

test('temporary project requests preserve urgency, stable peers and the original deck', () => {
  const rows = ['a1', 'b2', 'a3', 'a4', 'b5'];
  const select = (mode: 'first' | 'only') => sessionDeck(rows, { mode, project: 'b', name: 'Felt' }, id => id[0], id => Number(id[1]) < 4);
  assert.deepEqual(select('first'), ['b2', 'a1', 'a3', 'b5', 'a4']);
  assert.deepEqual(select('only'), ['b2', 'b5']);
  assert.deepEqual(rows, ['a1', 'b2', 'a3', 'a4', 'b5']);
  assert.deepEqual(deckRequest('Show Felt’s asks'), { mode: 'only', name: 'Felt' });
  assert.deepEqual(deckRequest('Do the Northwind ones first'), { mode: 'first', name: 'Northwind' });
  assert.deepEqual(deckRequest('Show all asks'), { mode: 'reset' });
  assert.deepEqual(deckRequest('What else waits on Felt?'), { mode: 'waiting', name: 'Felt', others: true });
  assert.deepEqual(deckRequest('What is waiting on Amp Client?'), { mode: 'waiting', name: 'Amp Client', others: false });
  assert.equal(deckRequest('What waits on Felt? Send it.'), undefined);
  assert.equal(deckRequest('Show Felt’s asks and approve'), undefined);
});

test('two windows share a check, hidden slows, visible wakes, errors back off independently', async () => {
  let calls = 0, fail = false;
  const loop = new CueLoop(30_000, async () => { calls++; if (fail) throw Error('offline'); });
  const a = loop.visible(), b = loop.visible();
  await loop.run(); assert.equal(calls, 1);
  a(); assert.equal(loop.delay, 30_000);
  b(); assert.equal(loop.delay, 300_000);
  fail = true; loop.visible(); await loop.run(); assert.equal(calls, 2);
  assert.equal(loop.delay, 60_000);
  for (let i=0; i<5; i++) await loop.run();
  assert.equal(loop.delay, 300_000);
  fail = false; loop.setInterval(60_000); await loop.run(); assert.equal(loop.delay, 60_000);
  loop.stop(); await loop.run(); assert.equal(calls, 8);
});

test('a pin cannot outrank urgency, and a question to the worker stays open', () => {
  const ask = (id: string, openedAt: number, dueAt: number | null = null) => ({ id, subject:id, question:id, summary:'', blocking:null, dueAt, sources:[{thread:id,message:'m',hash:'x'}], state:'open' as const, openedAt, updatedAt:0, outcome:null, returnAt:null, pending:null });
  const edge = 100 + 3 * 86400000;
  const direction = {id:'q', question:null, text:'?', createdAt:0, corrects:null, legs:[{operation:'op',destination:'sent',text:'?'}]};
  const read = { generation:'x', unavailable:{asks:[],subjects:[],visits:[]}, staleSources:[], record:{ revision:1, asks:[ask('later',1,edge+1),ask('urgent',3,edge),ask('sent',0),ask('pin',2)], subjects:[],priorities:[],visits:[],directions:[{...direction,ask:'sent'},{...direction,ask:'urgent',questionOnly:true}] } };
  assert.deepEqual(ranked(read,new Set(['pin']),100).deck.map(a=>a.id),['urgent','pin','later']);
  const restored = ranked(read, new Set(['pin']), 100, new Set(['op']));
  assert.deepEqual(restored.deck.map(a => a.id), ['urgent','pin','sent','later']);
  assert.equal(restored.record.directions.length, 2, 'keep the warning and receipt history');
});

const source = (id: string) => ({ thread: id, message: 'private message', hash: 'hash' });
function snapshot(...ids: string[]) {
  const asks = ids.map(id => ({ id, subject: id, question: 'private question', summary: '', blocking: null,
    dueAt: id === 'routine' ? null : 0, sources: [source(id)], state: 'open' as const, openedAt: 0,
    updatedAt: 0, outcome: null, returnAt: null, pending: null }));
  return ranked({ generation: 'g', staleSources: [], unavailable: { asks: [], subjects: [], visits: [] },
    record: { revision: 1, subjects: [], priorities: [], visits: [], directions: [], asks } }, new Set());
}
function fakeWindow(urgency: CueUrgency, visible: boolean, mac: boolean, acknowledge = true) {
  const notices: unknown[] = [];
  let token = '';
  const close = urgency.connect({ visible, mac, send(event, data) {
    if (event === 'cue-urgent') {
      notices.push(data);
      if (acknowledge) urgency.gap(token, 10, false, false, true);
    }
    else if (data) { assert.match(data, /^[a-f0-9-]{36}$/); token = data; }
  } });
  return { notices, close, token: () => token, gap: (seq: number, ready = true, focused = false) => urgency.gap(token, seq, ready, focused) };
}

test('a busy or disconnected recipient yields the notice, and overlapping observations retry the freshness check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let checks = 0;
  const urgency = new CueUrgency(async () => {
    if (++checks === 1) { urgency.observe(snapshot('new')); return false; }
    return true;
  });
  const front = fakeWindow(urgency, true, false, false), mac = fakeWindow(urgency, false, true);
  urgency.observe(snapshot()); urgency.observe(snapshot('new'));
  front.gap(1); mac.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.equal(front.notices.length, 0);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.equal(front.notices.length, 1);
  urgency.gap(front.token(), 2, false, true, false);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.equal(checks, 2);
  front.gap(3);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.equal(front.notices.length, 2);
  front.close();
  t.mock.timers.tick(500); await Promise.resolve();
  assert.equal(mac.notices.length, 1);
  assert.equal(checks, 4);
});

test('no startup recap or routine notices; a burst waits for every window and goes only to the focused one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const urgency = new CueUrgency(async () => true);
  const mac = fakeWindow(urgency, false, true), other = fakeWindow(urgency, true, false), front = fakeWindow(urgency, true, true);
  urgency.observe(snapshot('old'), [source('backlog')]);
  urgency.observe(snapshot('old', 'backlog', 'routine'));
  assert.equal(mac.token(), '');
  urgency.observe(snapshot('old', 'backlog', 'new'));
  urgency.observe(snapshot('old', 'backlog', 'new', 'another'));
  mac.gap(1); other.gap(1); front.gap(2, false, true); front.gap(1, true, true);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual([...mac.notices, ...other.notices, ...front.notices], []);
  front.gap(3, true, true);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual(front.notices, [null]);
  assert.deepEqual([...mac.notices, ...other.notices], []);
  urgency.observe(snapshot('old', 'backlog', 'new', 'another'));
  assert.equal(fakeWindow(urgency, true, false).token(), '');
});

test('hidden browsers never notify; only one hidden Mac wins, and visibility handoff beats a pending notification', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const urgency = new CueUrgency(async () => true);
  const web = fakeWindow(urgency, false, false);
  urgency.observe(snapshot()); urgency.observe(snapshot('new')); web.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  const mac = fakeWindow(urgency, false, true), second = fakeWindow(urgency, false, true);
  mac.gap(1); second.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual(web.notices, []);
  assert.deepEqual([...mac.notices, ...second.notices], [null]);
  urgency.observe(snapshot('new', 'more')); web.gap(2); mac.gap(2); second.gap(2);
  web.close();
  const foreground = fakeWindow(urgency, true, false);
  foreground.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual(foreground.notices, [null]);
  assert.deepEqual([...mac.notices, ...second.notices], [null]);
});

test('a newly urgent existing ask is rechecked at the gap; resolution or lost evidence cancels, recovery does not replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const urgency = new CueUrgency(async () => {
    urgency.observe({ ...snapshot(), unavailable: { asks: ['routine'], subjects: [], visits: [] } });
    return true;
  });
  const front = fakeWindow(urgency, true, false);
  const deck = snapshot('routine');
  urgency.observe(deck); deck.deck[0].urgent = true; urgency.observe(deck);
  assert.ok(front.token()); front.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  urgency.observe(deck);
  assert.equal(fakeWindow(urgency, true, false).token(), '');
  assert.deepEqual(front.notices, []);
});

test('failure at the gap stays quiet; the next good check retries without needing another arrival', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let online = false;
  const urgency = new CueUrgency(async () => online);
  const mac = fakeWindow(urgency, false, true);
  urgency.observe(snapshot()); urgency.observe(snapshot('new')); mac.gap(1);
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual(mac.notices, []);
  online = true; urgency.observe(snapshot('new'));
  t.mock.timers.tick(500); await Promise.resolve();
  assert.deepEqual(mac.notices, [null]);
});
