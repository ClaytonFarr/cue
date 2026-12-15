/** Direction on Cue asks over the real store, service, journal and operations; only the work transport is fake. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CueStore, cueSourceHash } from '../server/cue-store.ts';
import { CueService } from '../server/cue-service.ts';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { CoordinatorOperations } from '../server/coordinator-operations.ts';
import { sendDirection } from '../server/coordinator-service.ts';
import { CueDirections, externalAfterQuestion, replyAfter } from '../server/cue-direction.ts';
import { cueCatchUp, cueHeard, cueStale, type CueWatch } from '../server/cue-producer.ts';

const scope = { ownerId: 'user_directionA', kind: 'personal' as const, helperId: 'cue-direction-test', base: '/' };
const body = (text: string) => JSON.stringify([{ type: 'text', text }]);
type Mode = 'ok' | 'late' | 'stall' | 'drop' | 'connect';

async function setup() {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-direction-test-'));
  const live = new Map([['T-price/M-price', body('Checkout charges $249. Change it?')], ['T-copy/M-copy', body('Copy is ready. Publish?')]]);
  const fresh: string[] = [];
  const service = new CueService(new CueStore(path.join(dir, 'cue'), scope), { check: () => {}, source: async (s, now) => { if (now) fresh.push(s.thread); return live.get(`${s.thread}/${s.message}`); }, visit: async () => false });
  for (const [id, thread, message, question] of [['pricing', 'T-price', 'M-price', 'Change checkout?'], ['copy', 'T-copy', 'M-copy', 'Publish copy?']]) {
    let r = await service.read();
    await service.change(r.generation, r.record.revision, { kind: 'subject', subject: { id, title: id === 'pricing' ? 'Annual Pricing' : 'Launch Copy', project: null } });
    r = await service.read();
    await service.change(r.generation, r.record.revision, { kind: 'ask', id: `ask-${id}`, subject: id, content: { question, summary: 'Summary.', blocking: null, dueAt: null, sources: [{ thread, message, hash: cueSourceHash(live.get(`${thread}/${message}`)!) }] } });
  }
  // The work side: what actually arrived, by recipient and message ID. "late" arrives but its receipt shows only after reveal().
  const arrived = new Set<string>(), hidden = new Set<string>();
  const modes: Record<string, Mode> = {};
  const attempts: string[] = [];
  const sends: string[] = [], texts: [string, string][] = [];
  const gone = new Set<string>(); // arrived, then unlisted for a while (vanish), until listLate()
  const transport = {
    create: async () => { throw new Error('directions never create conversations'); },
    send: async (recipient: string, messageId: string, text: string) => {
      if (modes[recipient] === 'connect') return sendDirection({
        hold: () => () => {}, open: async () => { throw new Error('timeout'); }, mode: () => null,
        sendBlocks: async () => { attempts.push(messageId); },
      }, messageId, text, 'test');
      attempts.push(messageId);
      if (modes[recipient] === 'drop') throw new Error('connection dropped before the message arrived');
      sends.push(recipient); texts.push([recipient, text]);
      arrived.add(`${recipient}/${messageId}`);
      if (modes[recipient] === 'late') hidden.add(`${recipient}/${messageId}`);
      if (modes[recipient] === 'stall') await new Promise(() => {});
    },
    receipt: async (recipient: string, messageId: string) => arrived.has(`${recipient}/${messageId}`) && !hidden.has(`${recipient}/${messageId}`),
    // A hidden (late) message arrived but is not listed: it reads as waiting, never as absent.
    absence: async (recipient: string, messageId: string) => {
      if (lookFails) throw new Error('getThreadMessagesPage: 200 request rejected');
      const k = `${recipient}/${messageId}`;
      return !arrived.has(k) ? 'absent' as const : hidden.has(k) ? 'queued' as const : 'present' as const;
    },
  };
  let lookFails = false;
  const allowed = new Set(['T-price', 'T-copy']);
  const access = { check: () => {}, recipient: async (t: string) => allowed.has(t), source: async (s: { thread: string; message: string }) => live.has(`${s.thread}/${s.message}`) };
  let ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction' });
  const make = () => new CueDirections(service, { operations: () => ops });
  let directions = make();
  const settle = async () => {
    for (let i = 0; i < 100; i++) { const v = await directions.view(); if (!v.directions.some(d => d.legs.some(l => l.state === 'dispatching' || (l.state === 'reserved' && !l.held)))) return v; await new Promise(r => setTimeout(r, 10)); }
    return directions.view();
  };
  return { dir, live, service, modes, fresh, allowed, vanish: () => { for (const k of hidden) { arrived.delete(k); gone.add(k); } hidden.clear(); }, listLate: () => { for (const k of gone) arrived.add(k); gone.clear(); }, failLooks: (v: boolean) => { lookFails = v; }, attempts, sends, texts: (r: string) => texts.filter(x => x[0] === r).map(x => x[1]), get directions() { return directions; }, settle,
    reveal: () => hidden.clear(),
    restart: () => { ops.close(); ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction' }); directions = make(); },
    close: () => { ops.close(); service.close(); } };
}
const legs = (v: Awaited<ReturnType<CueDirections['view']>>, id: string) => Object.fromEntries(v.directions.find(d => d.id === id)!.legs.map(l => [l.destination, l]));
const D1 = 'd-pricing-0000000000001';

test('Discuss uses Puck alone, never accepts a destination and never falls back to sending', async () => {
  const t = await setup();
  try {
    const prompts: string[] = [];
    const d = new CueDirections(t.service, { operations: t.directions['ports'].operations, discuss: async prompt => {
      prompts.push(prompt);
      if (prompts.length > 1) throw new Error('Puck unavailable');
      return 'Consider tax.';
    } });
    const ask = 'ask-pricing', text = 'Change the price now.';
    await assert.rejects(d.discuss({ ask, text, destination: 'T-price' }), { status: 400 });
    await assert.rejects(d.discuss({ ask: 'missing', text }), { status: 404 });
    assert.deepEqual(await d.discuss({ ask, text }), { reply: 'Consider tax.' });
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Change checkout\?/);
    assert.ok(prompts[0].includes(text));
    assert.doesNotMatch(prompts[0], /T-price|T-copy|Publish copy/);
    await assert.rejects(d.discuss({ ask, text }), /Puck unavailable/);
    assert.deepEqual(t.attempts, []);
    assert.deepEqual((await d.view()).directions, []);
    await d.send({ id: D1, intent: 'answer', ask, text, legs: [{ destination: 'T-price', text }], corrects: null });
    assert.equal((await t.settle()).directions[0].intent, 'answer');
    assert.deepEqual(t.texts('T-price'), [text]);
    assert.equal(prompts.length, 2, 'Answer made no call to Puck');
  } finally { t.close(); }
});

test('Ask Worker survives a lost receipt, restart, worker reply and repeated checks; only the later answer settles', async () => {
  const t = await setup();
  try {
    const ask = 'ask-pricing', text = '  Why $249?\nWhat about tax?  ', destination = 'T-price';
    const q = { id: D1, intent: 'ask-worker', ask, text, corrects: null, legs: [{ destination, text }] };
    for (const bad of [{ intent: 'discuss' }, { legs: [{ destination: 'T-copy', text }] }, { legs: [{ destination, text: text.trim() }] }, { legs: [...q.legs, { destination: 'T-copy', text }] }])
      await assert.rejects(t.directions.send({ ...q, ...bad }), { status: 400 });
    assert.deepEqual(t.attempts, []);
    t.modes[destination] = 'late';
    await Promise.all([t.directions.send(q), t.directions.send(q)]);
    assert.equal((await t.settle()).directions[0].legs[0].state, 'unconfirmed');
    t.restart(); t.reveal();
    await t.directions.check();
    await t.directions.send(q);
    await assert.rejects(t.directions.send({ ...q, intent: 'answer' }), { status: 409 });
    await assert.rejects(t.directions.send({ ...q, intent: 'answer', id: D1 + '2', corrects: D1 }), { status: 400 });
    const [question] = (await t.settle()).directions;
    assert.equal(question.intent, 'ask-worker');
    assert.equal(question.legs[0].state, 'received');
    assert.deepEqual(t.sends, [destination]);
    assert.deepEqual(t.texts(destination), [text]);
    assert.equal(t.attempts.length, 1);
    const sentAt = Date.now() + 1000, answeredAt = new Date(sentAt).toISOString();
    const latest = { message: 'M-explanation', at: new Date(sentAt + 1000).toISOString() };
    const prompt = { role: 'user', messageId: t.attempts[0], meta: { fromUserID: scope.ownerId, sentAt }, content: JSON.parse(body(text)) };
    const reply = { role: 'assistant', messageId: latest.message, state: { type: 'complete', stopReason: 'end_turn' }, content: JSON.parse(body('Tax is included.')) };
    const ops = t.directions['ports'].operations;
    const d = new CueDirections(t.service, { operations: ops, history: async () => [prompt, reply] });
    assert.equal((await d.view(ask)).directions[0].legs[0].reply, 'Tax is included.');
    const operations = (await ops()!.discover()).operations;
    assert.equal(externalAfterQuestion([prompt, reply], operations, scope.ownerId, answeredAt), undefined);
    const external = { ...prompt, messageId: 'M-external', meta: { ...prompt.meta, sentAt: sentAt + 2000 } };
    const later = new Date(external.meta.sentAt).toISOString();
    assert.equal(externalAfterQuestion([external], operations, scope.ownerId, later), undefined);
    assert.equal(externalAfterQuestion([prompt, reply, external], operations, 'another-user', later), undefined);
    const externalAfter = externalAfterQuestion([prompt, reply, external], operations, scope.ownerId, later);
    assert.equal(externalAfter, question.legs[0].operation);
    const record = (await t.service.read()).record;
    assert.equal(cueStale(record, new Map([[destination, { gone: false, answeredAt: later, latest, externalAfter }]]))[0]?.outcome, 'Settled: you replied in its work.');
    let watch: CueWatch | null = null;
    const readings: string[] = [];
    const check = (replyToOperation?: string) => cueCatchUp(t.service, {
      look: async () => new Map([[destination, { gone: false, answeredAt, latest, replyToOperation }]]),
      work: async () => [{ thread: destination, title: 'Pricing', project: null, signal: latest.message, updatedAt: latest.at }],
      report: async () => ({ message: latest.message, text: 'Tax is included.', content: reply.content }),
      interpret: async p => { readings.push(p); return '{"asks":[]}'; },
      delivered: async () => new Set([question.legs[0].operation]),
      state: { read: () => watch, write: v => { watch = v; } }, gapMs: 0,
    });
    await check(); await check(question.legs[0].operation);
    assert.equal(readings.length, 1);
    assert.doesNotMatch(readings[0], /my-direction-to-it|Why \$249/);
    const state = async () => (await t.service.read()).record.asks.find(a => a.id === ask)?.state;
    assert.equal(await state(), 'open');
    t.modes[destination] = 'ok';
    const answer = 'Keep $249.';
    await d.send({ ...q, id: D1 + '3', intent: 'answer', text: answer, legs: [{ destination, text: answer }] });
    const answered = (await t.settle()).directions[1];
    await check();
    assert.equal(await state(), 'open', 'the earlier explanation cannot count for Answer');
    assert.deepEqual(t.texts(destination), [text, answer]);
    const answeredHistory = [prompt, reply, { ...prompt, messageId: t.attempts[1] }, { ...reply, messageId: 'M-done' }];
    assert.equal(replyAfter(answeredHistory, t.attempts[1], latest.message), null);
    latest.message = 'M-done';
    assert.equal(replyAfter(answeredHistory, t.attempts[1], latest.message), 'Tax is included.');
    await check(answered.legs[0].operation);
    assert.equal(await state(), 'resolved');
  } finally { t.close(); }
});

test('discussion is not an answer elsewhere, but a later independent decision still settles after Ask Worker', async () => {
  const t = await setup();
  try {
    const text = 'Explain tax?';
    await t.directions.send({ id: D1, intent: 'ask-worker', ask: 'ask-pricing', text, corrects: null, legs: [{ destination: 'T-price', text }] });
    await t.settle();
    const now = Date.now() + 10000;
    const said = { thread: 'T-elsewhere', title: 'Other', message: 'M-other', at: now - 1, text: 'Keep $249.' };
    const hear = (words: string) => cueHeard(t.service, {
      said: async () => [{ ...said, text: words }],
      interpret: async p => { assert.doesNotMatch(p, /Cue discussion/); return JSON.stringify({ answered: [{ ask: 1, said: 1, quote: said.text }] }); },
    }, undefined, now, 0, a => a.openedAt);
    await hear('Cue discussion. Keep $249.');
    assert.equal((await t.service.read()).record.asks[0].state, 'open');
    await hear(said.text);
    assert.equal((await t.service.read()).record.asks[0].state, 'resolved');
  } finally { t.close(); }
});

test('the words go as written: straight to the work that asked only', async () => {
  const t = await setup();
  try {
    const words = 'Check tax first; ready the copy but do not publish.';
    const one = await t.directions.plan({ ask: 'ask-pricing', text: words });
    assert.deepEqual(one.legs, [{ destination: 'T-price', text: words }]);
    assert.equal(one.straight, true);
    await assert.rejects(t.directions.plan({ ask: 'ask-copy', text: words, several: true }), (e: any) => e.status === 400);
    for (const bad of [{ ask: 'ask-pricing', text: words, several: 'yes' }, { ask: 'ask-pricing', text: words, legs: [] }, { ask: 'ask-pricing', text: '  ' }])
      await assert.rejects(t.directions.plan(bad), (e: any) => e.status === 400, JSON.stringify(bad));
    const extra = { destination: 'T-copy', text: words };
    for (const legs of [[...one.legs, extra], [extra], [{ destination: 'T-price', text: 'Edited' }]])
      await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: words, corrects: null, legs }), (e: any) => e.status === 400);
    assert.equal(t.sends.length, 0, 'planning sends nothing');
  } finally { t.close(); }
});

test('a single answer keeps spaces and line breaks and the record holds no delivery state', async () => {
  const t = await setup();
  try {
    const text = '  Check tax.\nKeep $249. ';
    const { legs } = await t.directions.plan({ ask: 'ask-pricing', text });
    await t.directions.send({ id: D1, ask: 'ask-pricing', text, corrects: null, legs });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), [text]);
    assert.equal(JSON.stringify((await t.service.read()).record.directions).includes('received'), false);
  } finally { t.close(); }
});

test('repeating a send changes nothing, and sent words cannot be rewritten', async () => {
  const t = await setup();
  try {
    const send = { id: D1, ask: 'ask-pricing', text: 'Check tax.', corrects: null, legs: [{ destination: 'T-price', text: 'Check tax.' }] };
    await t.directions.send(send);
    await t.settle();
    await t.directions.send(send);
    await t.settle();
    assert.equal(t.sends.length, 1);
    await assert.rejects(t.directions.send({ ...send, legs: [{ destination: 'T-price', text: 'Change the price now.' }] }), (e: any) => e.status === 409);
    assert.equal((await t.service.read()).record.directions[0].legs[0].text, 'Check tax.');
    await assert.rejects(t.directions.send({ ...send, id: 'd-other-000000000000002', legs: [{ destination: 'T-elsewhere', text: 'x' }] }), (e: any) => e.status === 400, 'only work with an open ask');
  } finally { t.close(); }
});

test('a restart during sending leaves the leg unconfirmed; checking finds what arrived without sending again', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'stall';
    await t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Check tax.', corrects: null, legs: [{ destination: 'T-price', text: 'Check tax.' }] });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(legs(await t.directions.view(), D1)['T-price'].state, 'dispatching');
    t.modes['T-price'] = 'ok';
    t.restart();
    assert.equal(legs(await t.directions.view(), D1)['T-price'].state, 'unconfirmed');
    await t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Check tax.', corrects: null, legs: [{ destination: 'T-price', text: 'Check tax.' }] });
    assert.equal(legs(await t.settle(), D1)['T-price'].state, 'unconfirmed', 'sending again never replays an uncertain leg');
    await t.directions.check();
    assert.equal(legs(await t.directions.view(), D1)['T-price'].state, 'received');
    assert.equal(t.sends.length, 1);
  } finally { t.close(); }
});

test('a correction is a new direction, held behind an unconfirmed one to the same work until that is settled', async () => {
  const t = await setup();
  try {
    t.modes['T-copy'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-copy', text: 'Publish Friday.', corrects: null, legs: [{ destination: 'T-copy', text: 'Publish Friday.' }] });
    await t.settle();
    const D2 = 'd-copy-correction-000002';
    await assert.rejects(t.directions.send({ id: D2, ask: 'ask-copy', text: 'x', corrects: 'd-missing-0000000000000', legs: [{ destination: 'T-copy', text: 'x' }] }), (e: any) => e.status === 404);
    await t.directions.send({ id: D2, ask: 'ask-copy', text: 'Do not publish yet.', corrects: D1, legs: [{ destination: 'T-copy', text: 'Do not publish yet.' }] });
    let v = await t.settle();
    assert.equal(legs(v, D2)['T-copy'].state, 'reserved');
    assert.equal(legs(v, D2)['T-copy'].held, true);
    assert.equal(t.sends.length, 1, 'nothing goes behind an uncertain direction');
    await assert.rejects(t.directions.send({ id: 'd-copy-second-fix-00003', ask: 'ask-copy', text: 'Publish now.', corrects: D1, legs: [{ destination: 'T-copy', text: 'Publish now.' }] }), (e: any) => e.status === 409, 'a direction is corrected once; the next correction corrects the newest');
    const D3 = 'd-copy-correction-000003';
    await t.directions.send({ id: D3, ask: 'ask-copy', text: 'Publish Monday.', corrects: D2, legs: [{ destination: 'T-copy', text: 'Publish Monday.' }] });
    v = await t.settle();
    assert.equal(legs(v, D3)['T-copy'].held, true, 'a newer correction waits behind the older unsent one');
    t.reveal(); t.modes['T-copy'] = 'ok';
    await t.directions.check();
    v = await t.settle();
    assert.equal(legs(v, D2)['T-copy'].state, 'received', 'once the earlier leg is confirmed, the held correction goes by itself');
    assert.equal(legs(v, D3)['T-copy'].state, 'received');
    assert.deepEqual(t.texts('T-copy'), ['Publish Friday.', 'Do not publish yet.', 'Publish Monday.'], 'the work receives directions in the order they were given');
    const saved = (await t.service.read()).record.directions;
    assert.deepEqual(saved.map(d => [d.id, d.corrects, d.legs[0].text]), [[D1, null, 'Publish Friday.'], [D2, D1, 'Do not publish yet.'], [D3, D2, 'Publish Monday.']], 'history keeps every direction, in order');
  } finally { t.close(); }
});

test('changed evidence holds direction; the browser record route cannot write directions', async () => {
  const t = await setup();
  try {
    t.live.set('T-price/M-price', body('Checkout now charges $290.'));
    await assert.rejects(t.directions.plan({ ask: 'ask-pricing', text: 'Change it.' }), (e: any) => e.status === 409);
    await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Change it.', corrects: null, legs: [{ destination: 'T-price', text: 'Change it.' }] }), (e: any) => e.status === 409);

    assert.equal(t.sends.length, 0);
    // The hold covers the work itself, not only its own ask: another ask cannot direct it, and it is not offered.
    await assert.rejects(t.directions.send({ id: 'd-copy-to-price-000000001', ask: 'ask-copy', text: 'Change the price now.', corrects: null, legs: [{ destination: 'T-price', text: 'Change the price now.' }] }), (e: any) => e.status === 409);
    const plan = await t.directions.plan({ ask: 'ask-copy', text: 'Ready the copy and change the price.' });
    assert.deepEqual(plan.legs.map(l => l.destination), ['T-copy']);
    assert.equal(t.sends.length, 0);
    const r = await t.service.read();
    await assert.rejects(t.service.update({ generation: r.generation, revision: r.record.revision, change: { kind: 'direction', direction: { id: D1, ask: 'ask-copy', text: 'x', corrects: null, legs: [{ operation: 'op-000000000000000001', destination: 'T-copy', text: 'x' }] } } }), (e: any) => e.status === 400);
  } finally { t.close(); }
});

test('without a send transport, direction is refused and nothing is planned', async () => {
  const t = await setup();
  try {
    const off = new CueDirections(t.service, { operations: () => null });
    await assert.rejects(off.plan({ ask: 'ask-pricing', text: 'Check tax.' }), (e: any) => e.status === 501);
    await assert.rejects(off.send({ id: D1, ask: 'ask-pricing', text: 'x', corrects: null, legs: [{ destination: 'T-price', text: 'x' }] }), (e: any) => e.status === 501);
    assert.deepEqual(await off.view(), { enabled: false, directions: [] });
  } finally { t.close(); }
});

test('a record saved before directions existed still opens, with no directions', async () => {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-direction-test-'));
  new CueStore(dir, scope).close();
  const db = new Database(path.join(dir, 'cue-record-v1.sqlite'));
  const row = db.prepare('SELECT body FROM cue_records').get() as { body: string };
  const old = JSON.parse(row.body); delete old.directions;
  db.prepare('UPDATE cue_records SET body = ?').run(JSON.stringify(old)); db.close();
  const store = new CueStore(dir, scope);
  try { assert.deepEqual(store.read().directions, []); } finally { store.close(); }
});

test('a queued leg waits while its work has changed evidence, and goes after Review Update', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Check tax first.', corrects: null, legs: [{ destination: 'T-price', text: 'Check tax first.' }] });
    await t.settle();
    const D2 = 'd-price-correction-000002';
    await t.directions.send({ id: D2, ask: 'ask-pricing', text: 'Set the price to $290.', corrects: D1, legs: [{ destination: 'T-price', text: 'Set the price to $290.' }] });
    // New evidence arrives as a pending update on the pricing ask.
    let r = await t.service.read();
    const next = body('Checkout now charges $290 already.');
    t.live.set('T-price/M-price2', next);
    await t.service.change(r.generation, r.record.revision, { kind: 'ask', id: 'ask-pricing', subject: 'pricing', content: { question: 'Keep $290?', summary: 'Changed.', blocking: null, dueAt: null, sources: [{ thread: 'T-price', message: 'M-price2', hash: cueSourceHash(next) }] } });
    t.reveal(); t.modes['T-price'] = 'ok';
    await t.directions.check();
    let v = await t.settle();
    assert.equal(legs(v, D2)['T-price'].state, 'reserved');
    assert.equal(legs(v, D2)['T-price'].review, true);
    assert.deepEqual(t.texts('T-price'), ['Check tax first.'], 'nothing goes to work whose evidence changed');
    r = await t.service.read();
    await t.service.change(r.generation, r.record.revision, { kind: 'review', id: 'ask-pricing' });
    await t.directions.view();
    v = await t.settle();
    assert.equal(legs(v, D2)['T-price'].state, 'received', 'after review, the next look at the directions sends it');
    assert.deepEqual(t.texts('T-price'), ['Check tax first.', 'Set the price to $290.']);
  } finally { t.close(); }
});

test('a cancelled correction does not use up the one correction', async () => {
  const t = await setup();
  try {
    t.modes['T-copy'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-copy', text: 'Publish Friday.', corrects: null, legs: [{ destination: 'T-copy', text: 'Publish Friday.' }] });
    await t.settle();
    const D2 = 'd-copy-correction-000002';
    await t.directions.send({ id: D2, ask: 'ask-copy', text: 'Hold it.', corrects: D1, legs: [{ destination: 'T-copy', text: 'Hold it.' }] });
    await t.directions.cancel(`${D2}-1`);
    await t.directions.send({ id: 'd-copy-correction-000003', ask: 'ask-copy', text: 'Publish Monday.', corrects: D1, legs: [{ destination: 'T-copy', text: 'Publish Monday.' }] });
    const both = await Promise.allSettled([
      t.directions.send({ id: 'd-copy-race-a-0000000004', ask: 'ask-copy', text: 'A.', corrects: 'd-copy-correction-000003', legs: [{ destination: 'T-copy', text: 'A.' }] }),
      t.directions.send({ id: 'd-copy-race-b-0000000005', ask: 'ask-copy', text: 'B.', corrects: 'd-copy-correction-000003', legs: [{ destination: 'T-copy', text: 'B.' }] })]);
    assert.deepEqual(both.map(b => b.status).sort(), ['fulfilled', 'rejected'], 'two simultaneous corrections of one direction: one wins');
  } finally { t.close(); }
});

test('a send refused after its legs were reserved is never delivered; a retry with the same ID records and sends it once', async () => {
  const t = await setup();
  try {
    const change = t.service.change.bind(t.service);
    let refuse = true;
    (t.service as any).change = async (g: string, r: number, c: any) => {
      if (c.kind === 'direction' && refuse) { refuse = false; throw Object.assign(new Error('Review the updated evidence before giving direction'), { status: 409 }); }
      return change(g, r, c);
    };
    const discarded = { id: D1, ask: 'ask-pricing', text: 'DISCARDED: set $290 now', corrects: null, legs: [{ destination: 'T-price', text: 'DISCARDED: set $290 now' }] };
    await assert.rejects(t.directions.send(discarded), (e: any) => e.status === 409);
    await t.directions.send({ id: 'd-pricing-later-00000002', ask: 'ask-pricing', text: 'Verify tax first.', corrects: null, legs: [{ destination: 'T-price', text: 'Verify tax first.' }] });
    const v = await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Verify tax first.'], 'the refused direction never reaches the work');
    assert.equal(v.directions.length, 1);
    assert.equal(v.directions[0].legs[0].held, false, 'an unrecorded reservation holds nothing back');
    await t.directions.send(discarded);
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Verify tax first.', 'DISCARDED: set $290 now'], 'a retry of the same split is recorded, then sent once');
    assert.equal((await t.service.read()).record.directions.find(d => d.id === D1)!.question, 'Change checkout?', 'a direction keeps the question it answered');
  } finally { t.close(); }
});

test('a split refused before the evidence changed asks for a fresh answer instead of failing forever', async () => {
  const t = await setup();
  try {
    const change = t.service.change.bind(t.service);
    let refuse = true;
    (t.service as any).change = async (g: string, r: number, c: any) => {
      if (c.kind === 'direction' && refuse) {
        refuse = false;
        // A catch-up lands between reserving and recording: the pricing ask gets new evidence.
        const read = await t.service.read();
        const next = body('Checkout now charges $290.');
        t.live.set('T-price/M-price2', next);
        await change(read.generation, read.record.revision, { kind: 'ask', id: 'ask-pricing', subject: 'pricing', content: { question: 'Keep $290?', summary: 'Changed.', blocking: null, dueAt: null, sources: [{ thread: 'T-price', message: 'M-price2', hash: cueSourceHash(next) }] } });
        throw Object.assign(new Error('Review the updated evidence before giving direction'), { status: 409 });
      }
      return change(g, r, c);
    };
    const split = { id: D1, ask: 'ask-pricing', text: 'Set $290 now.', corrects: null, legs: [{ destination: 'T-price', text: 'Set $290 now.' }] };
    await assert.rejects(t.directions.send(split), (e: any) => e.status === 409);
    const r = await t.service.read();
    await t.service.change(r.generation, r.record.revision, { kind: 'review', id: 'ask-pricing' });
    await assert.rejects(t.directions.send(split), (e: any) => e.status === 409 && /fresh answer/.test(e.message));
    await t.directions.send({ ...split, id: 'd-pricing-fresh-00000002' });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Set $290 now.'], 'the fresh answer is sent once; the stale one never');
  } finally { t.close(); }
});

test('sending checks sources fresh: a failed check refuses the send rather than trusting an earlier one', async () => {
  const t = await setup();
  try {
    const fresh: boolean[] = [];
    const original = (t.service as any).access.source;
    (t.service as any).access.source = async (s: any, f?: boolean) => { fresh.push(Boolean(f)); if (f) throw Object.assign(new Error('request rejected'), { status: 502 }); return original(s); };
    await t.service.read();
    assert.ok(fresh.every(f => !f), 'display reads may use a recent check');
    await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: 'x', corrects: null, legs: [{ destination: 'T-price', text: 'x' }] }), (e: any) => e.status === 502);
    assert.equal(t.sends.length, 0);
  } finally { t.close(); }
});

test('a send re-reads only the evidence it depends on, not every source on the record', async () => {
  const t = await setup();
  try {
    t.fresh.length = 0;
    await t.directions.send({ id: 'd-fresh-0000000000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    const v = await t.settle();
    assert.equal(legs(v, 'd-fresh-0000000000000001')['T-price'].state, 'received');
    assert.ok(t.fresh.includes('T-price'), 'the destination evidence is re-read before sending');
    // Re-reading every source at once is the burst Amp rejected on the first live send (2026-12-08).
    assert.ok(!t.fresh.includes('T-copy'), 'unrelated work is not re-read');
  } finally { t.close(); }
});

test('a direction to archived work is refused before anything is reserved or sent', async () => {
  const t = await setup();
  try {
    const closed = new CueDirections(t.service, { operations: () => (t.directions as any).ports.operations(), open: async thread => thread !== 'T-copy' });
    await assert.rejects(closed.send({ id: 'd-archived-000000000001', ask: 'ask-copy', text: 'Publish.', corrects: null,
      legs: [{ destination: 'T-copy', text: 'Publish.' }] }), (e: any) => e.status === 409 && /archived/.test(e.message));
    const v = await t.settle();
    assert.equal(v.directions.length, 0, 'no direction is recorded');
    assert.deepEqual(t.sends, [], 'no leg goes, not even the one to open work');
  } finally { t.close(); }
});

test('a queued leg to work archived since stays reserved and cancellable, never claimed', async () => {
  const t = await setup();
  try {
    const archived = new Set<string>();
    const ops = () => (t.directions as any).ports.operations();
    const d = new CueDirections(t.service, { operations: ops, open: async thread => !archived.has(thread) });
    t.modes['T-price'] = 'late';
    await d.send({ id: 'd-arch-first-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    await d.send({ id: 'd-arch-second-0000000001', ask: 'ask-pricing', text: 'Also note it.', corrects: null, legs: [{ destination: 'T-price', text: 'Also note it.' }] });
    archived.add('T-price');
    t.reveal();
    await d.check();
    for (let i = 0; i < 20; i++) { await d.view(); await new Promise(r => setTimeout(r, 10)); }
    const v = await d.view();
    assert.equal(legs(v, 'd-arch-first-00000000001')['T-price'].state, 'received');
    assert.equal(legs(v, 'd-arch-second-0000000001')['T-price'].state, 'reserved', 'not claimed, so not left unconfirmed');
    assert.equal(legs(v, 'd-arch-second-0000000001')['T-price'].archived, true, 'the view says why it waits');
    assert.equal(legs(v, 'd-arch-first-00000000001')['T-price'].archived, false, 'a received leg is never marked waiting');
    assert.equal(t.sends.length, 1, 'nothing more went to archived work');
    assert.equal((await d.cancel('d-arch-second-0000000001-1')).directions.find(x => x.id === 'd-arch-second-0000000001')!.legs[0].state, 'cancelled');
  } finally { t.close(); }
});

test('a received leg to work that is gone since does not block discovery or other sends', async () => {
  const t = await setup();
  try {
    await t.directions.send({ id: 'd-gone-copy-000000000001', ask: 'ask-copy', text: 'Publish.', corrects: null, legs: [{ destination: 'T-copy', text: 'Publish.' }] });
    await t.settle();
    t.allowed.delete('T-copy');
    await t.directions.send({ id: 'd-gone-price-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    const v = await t.settle();
    assert.equal(legs(v, 'd-gone-copy-000000000001')['T-copy'].state, 'received');
    assert.equal(legs(v, 'd-gone-price-00000000001')['T-price'].state, 'received');
  } finally { t.close(); }
});

test('Not confirmed and queued legs to work that is gone since block nothing, and the queued one can be cancelled', async () => {
  const t = await setup();
  try {
    t.modes['T-copy'] = 'late';
    await t.directions.send({ id: 'd-gone2-first-0000000001', ask: 'ask-copy', text: 'Publish.', corrects: null, legs: [{ destination: 'T-copy', text: 'Publish.' }] });
    await t.settle();
    await t.directions.send({ id: 'd-gone2-second-000000001', ask: 'ask-copy', text: 'Add the FAQ.', corrects: null, legs: [{ destination: 'T-copy', text: 'Add the FAQ.' }] });
    t.allowed.delete('T-copy');
    await t.directions.send({ id: 'd-gone2-price-0000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    let v = await t.settle();
    assert.equal(legs(v, 'd-gone2-first-0000000001')['T-copy'].state, 'unconfirmed');
    assert.equal(legs(v, 'd-gone2-second-000000001')['T-copy'].state, 'reserved');
    assert.equal(legs(v, 'd-gone2-second-000000001')['T-copy'].archived, true, 'the view says it waits on unavailable work');
    assert.equal(legs(v, 'd-gone2-price-0000000001')['T-price'].state, 'received', 'other work still takes direction');
    v = await t.directions.cancel('d-gone2-second-000000001-1');
    assert.equal(legs(v, 'd-gone2-second-000000001')['T-copy'].state, 'cancelled');
    assert.equal(t.texts('T-copy').length, 1, 'nothing more went to the work that is gone');
  } finally { t.close(); }
});

const price = { id: D1, ask: 'ask-pricing', text: 'Check tax.', corrects: null, legs: [{ destination: 'T-price', text: 'Check tax.' }] };

test('a resumed connection submits the original ID and exact text once, then releases the socket', async () => {
  const events: unknown[] = [];
  const text = '  A single task.\nKeep the example short.  ';
  const result = await sendDirection({
    hold: () => { events.push('held'); return () => events.push('released'); },
    open: async () => { events.push('resumed'); }, mode: () => 'worker',
    sendBlocks: async (...args) => { events.push(args); },
  }, 'M-answer', text, 'old');
  assert.equal(result, undefined);
  assert.deepEqual(events, ['held', 'resumed', [[{ type: 'text', text }], 'worker', { messageId: 'M-answer' }], 'released']);
});

test('only a timeout before submission is immediately Not Sent', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'connect';
    await t.directions.send(price);
    assert.equal(legs(await t.settle(), D1)['T-price'].state, 'cancelled');
    t.restart();
    await t.directions.check();
    assert.equal(legs(await t.settle(), D1)['T-price'].state, 'cancelled');
    assert.deepEqual(t.attempts, []);
    let attempts = 0;
    await assert.rejects(sendDirection({
      hold: () => () => {}, open: async () => {}, mode: () => null,
      sendBlocks: async () => { attempts++; throw new Error('timeout'); },
    }, 'M-answer', 'Yes', 'test'), /timeout/);
    assert.equal(attempts, 1);
  } finally { t.close(); }
});

for (const fault of ['missing original', 'earlier unsettled answer']) test(`approval refuses a correction with ${fault}`, async () => {
  const D2 = 'd-pricing-0000000000002', D3 = 'd-pricing-0000000000003';
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send(price);
    await t.settle();
    let original = D1;
    if (fault === 'earlier unsettled answer') {
      original = D2;
      await t.directions.send({ ...price, id: D2, corrects: D1 });
      await t.directions.cancel(`${D2}-1`);
    }
    await t.directions.send({ ...price, id: D3, corrects: original });
    if (fault === 'missing original') {
      const db = new Database(path.join(t.dir, 'journal', 'coordinator-operations-v1.sqlite'));
      assert.equal(db.prepare('DELETE FROM operations WHERE id = ?').run(`${D1}-1`).changes, 1);
      db.close();
    }
    t.restart();
    const v = await t.directions.view();
    assert.equal(legs(v, original)['T-price'].state, original === D1 ? 'missing' : 'cancelled');
    const correction = legs(v, D3)['T-price'];
    assert.equal(correction.held, true);
    assert.equal(correction.approval, false);
    await assert.rejects(t.directions.approve(correction.operation), { status: 409 });
    assert.equal(t.attempts.length, 1);
  } finally { t.close(); }
});

test('Not Sent holds the correction across restart until explicit approval, exactly once', async ctx => {
  ctx.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const t = await setup();
  try {
    t.modes['T-price'] = 'drop';
    await t.directions.send(price);
    await t.settle();
    t.modes['T-price'] = 'ok';
    const id = 'd-price-correction-0001';
    await t.directions.send({ ...price, id, text: 'Check VAT.', corrects: D1, legs: [{ destination: 'T-price', text: 'Check VAT.' }] });
    ctx.mock.timers.tick(600_000);
    await t.directions.check();
    const pending = legs(await t.directions.view(), id)['T-price'];
    assert.equal(pending.held, true);
    assert(!pending.approval);
    await assert.rejects(t.directions.approve(pending.operation), { status: 409 });
    ctx.mock.timers.tick(120_000);
    await t.directions.check();
    const v = await t.settle();
    assert.equal(legs(v, D1)['T-price'].state, 'cancelled');
    assert.equal(legs(v, id)['T-price'].state, 'reserved');
    t.restart();
    await t.directions.check();
    const held = legs(await t.settle(), id)['T-price'];
    assert(held.held && held.approval);
    assert.equal(t.attempts.length, 1);
    await assert.rejects(t.directions.approve(`${D1}-1`), { status: 409 });
    const archived = new CueDirections(t.service, { operations: t.directions['ports'].operations, open: async (_, fresh) => !fresh });
    await assert.rejects(archived.approve(held.operation), { status: 409 });
    assert.equal(t.attempts.length, 1);
    await t.directions.approve(held.operation);
    await t.settle();
    await assert.rejects(t.directions.approve(held.operation), { status: 409 });
    t.restart();
    await t.directions.check();
    assert.equal(legs(await t.settle(), id)['T-price'].state, 'received');
    assert.deepEqual(t.texts('T-price'), ['Check VAT.']);
    assert.equal(t.attempts.length, 2);
  } finally { t.close(); }
});

test('one Uncertain notice at ten minutes, no replay, two complete absent looks two minutes apart', async ctx => {
  ctx.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const t = await setup();
  try {
    t.modes['T-price'] = 'drop';
    await t.directions.send(price);
    await t.settle();
    const tick = async (ms: number, count: number, state = 'unconfirmed') => {
      ctx.mock.timers.tick(ms);
      await t.directions.check();
      const rows = (await t.directions.view()).directions.flatMap(d => d.legs);
      assert.equal(rows.filter(l => l.uncertain).length, count);
      assert.equal(rows[0].state, state);
      assert.equal(t.attempts.length, 1);
    };
    await tick(599_999, 0);
    t.failLooks(true);
    await tick(1, 1);
    await tick(120_000, 1);
    t.failLooks(false);
    await tick(0, 1);
    t.restart();
    await tick(120_000, 1);
    await tick(119_999, 1);
    await tick(1, 0, 'cancelled');
    await tick(600_000, 0, 'cancelled');
  } finally { t.close(); }
});

test('queue sighting restarts the margin and late history wins over absence', async ctx => {
  ctx.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send(price);
    await t.settle();
    ctx.mock.timers.tick(600_000);
    await t.directions.check();
    t.vanish();
    ctx.mock.timers.tick(599_999);
    await t.directions.check();
    assert.equal(legs(await t.directions.view(), D1)['T-price'].uncertain, false);
    ctx.mock.timers.tick(1);
    await t.directions.check();
    assert.equal(legs(await t.directions.view(), D1)['T-price'].uncertain, true);
    t.listLate();
    ctx.mock.timers.tick(120_000);
    await t.directions.check();
    assert.equal(legs(await t.directions.view(), D1)['T-price'].state, 'received');
    assert.equal(t.attempts.length, 1);
  } finally { t.close(); }
});

test('an unrelated ask on the same worker passes a held correction without replaying either answer', async () => {
  const t = await setup();
  try {
    const r = await t.service.read();
    const source = r.record.asks.find(a => a.id === price.ask)!.sources[0];
    await t.service.change(r.generation, r.record.revision, { kind: 'subject', subject: { id: 'color', title: 'Button color', project: null } });
    await t.service.change(r.generation, r.record.revision + 1, { kind: 'ask', id: 'ask-color', subject: 'color', content: { question: 'Button color?', summary: 'Choose.', blocking: null, dueAt: null, sources: [source] } });
    t.modes['T-price'] = 'late';
    await t.directions.send(price);
    await t.settle();
    t.modes['T-price'] = 'ok';
    const correction = 'd-price-correction-0001';
    const other = 'd-color-answer-0001';
    await t.directions.send({ ...price, id: correction, text: 'Check VAT.', corrects: D1, legs: [{ destination: 'T-price', text: 'Check VAT.' }] });
    await t.directions.send({ ...price, id: other, ask: 'ask-color', text: 'Green.', legs: [{ destination: 'T-price', text: 'Green.' }] });
    await t.settle();
    t.restart();
    await t.directions.check();
    const v = await t.directions.view();
    assert.equal(legs(v, correction)['T-price'].held, true);
    assert.equal(legs(v, other)['T-price'].state, 'received');
    assert.deepEqual(t.texts('T-price'), ['Check tax.', 'Green.']);
    t.reveal();
    await t.directions.check();
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Check tax.', 'Green.', 'Check VAT.']);
    assert.equal(new Set(t.attempts).size, 3);
    assert.equal(t.attempts.length, 3);
  } finally { t.close(); }
});

test('reply belongs to the exact answer and stops at the next prompt', () => {
  const answer = { role: 'user', protocolMessageID: 'M-answer', content: [{ type: 'text', text: 'Answer' }] };
  const reply = { role: 'assistant', content: [{ type: 'text', text: 'Done' }, { type: 'text', hidden: true, text: 'Hidden' }], state: { type: 'complete', stopReason: 'end_turn' } };
  const tool = { ...reply, state: { type: 'complete', stopReason: 'tool_use' }, content: [{ type: 'text', text: 'Checking' }] };
  const result = { role: 'user', content: [{ type: 'tool_result' }] };
  const other = { ...answer, protocolMessageID: 'M-later' };
  assert.equal(replyAfter([reply, answer, tool, result, reply, other, reply], 'M-answer'), 'Done');
  assert.equal(replyAfter([answer, tool, result, other, reply], 'M-answer'), null);
  assert.equal(replyAfter([other, reply], 'M-answer'), null);
});
