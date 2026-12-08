/** Direction on Cue asks over the real store, service, journal and operations; only Puck and the work transport are fakes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { CueStore, cueSourceHash } from '../server/cue-store.ts';
import { CueService } from '../server/cue-service.ts';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { CoordinatorOperations } from '../server/coordinator-operations.ts';
import { CueDirections, cueParsePlan, type CueDestination } from '../server/cue-direction.ts';

const scope = { ownerId: 'user_directionA', kind: 'personal' as const, helperId: 'cue-direction-test', base: '/' };
const body = (text: string) => JSON.stringify([{ type: 'text', text }]);
type Mode = 'ok' | 'late' | 'stall' | 'drop';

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
  const sends: string[] = [], texts: [string, string][] = [];
  const gone = new Set<string>(); // arrived, then unlisted for a while (vanish), until listLate()
  const transport = {
    create: async () => { throw new Error('directions never create conversations'); },
    send: async (recipient: string, messageId: string, text: string) => {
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
  let lookFails = false, settleAfterMs = 0, confirmAfterMs = 0;
  const allowed = new Set(['T-price', 'T-copy']);
  const access = { check: () => {}, recipient: async (t: string) => allowed.has(t), source: async (s: { thread: string; message: string }) => live.has(`${s.thread}/${s.message}`) };
  let ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction', get settleAfterMs() { return settleAfterMs; }, get confirmAfterMs() { return confirmAfterMs; } });
  let reply = '';
  const prompts: string[] = [];
  const make = () => new CueDirections(service, { plan: async p => { prompts.push(p); return reply; }, operations: () => ops });
  let directions = make();
  const settle = async () => {
    for (let i = 0; i < 100; i++) { const v = await directions.view(); if (!v.directions.some(d => d.legs.some(l => l.state === 'dispatching' || (l.state === 'reserved' && !l.held)))) return v; await new Promise(r => setTimeout(r, 10)); }
    return directions.view();
  };
  return { dir, live, service, modes, fresh, allowed, vanish: () => { for (const k of hidden) { arrived.delete(k); gone.add(k); } hidden.clear(); }, listLate: () => { for (const k of gone) arrived.add(k); gone.clear(); }, failLooks: (v: boolean) => { lookFails = v; }, waitBeforeAbsent: (ms: number) => { settleAfterMs = ms; }, confirmGap: (ms: number) => { confirmAfterMs = ms; }, sends, prompts, texts: (r: string) => texts.filter(x => x[0] === r).map(x => x[1]), get directions() { return directions; }, settle,
    answer: (v: unknown) => { reply = JSON.stringify(v); },
    reveal: () => hidden.clear(),
    restart: () => { ops.close(); ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction', get settleAfterMs() { return settleAfterMs; }, get confirmAfterMs() { return confirmAfterMs; } }); directions = make(); },
    close: () => { ops.close(); service.close(); } };
}
const legs = (v: Awaited<ReturnType<CueDirections['view']>>, id: string) => Object.fromEntries(v.directions.find(d => d.id === id)!.legs.map(l => [l.destination, l]));
const D1 = 'd-pricing-0000000000001';

test('the split is strict, and only one leg back to the work that asked may skip the preview', () => {
  const dest: CueDestination[] = [{ thread: 'T-price', ask: 'a', subject: 'Annual Pricing', project: null, question: 'q' }, { thread: 'T-copy', ask: 'b', subject: 'Launch Copy', project: null, question: 'q' }];
  const plan = (v: unknown) => cueParsePlan(JSON.stringify(v), dest);
  assert.equal(plan({ legs: [{ destination: 1, text: 'Check tax first.' }], review: false, why: null }).straight, true);
  assert.equal(plan({ legs: [{ destination: 2, text: 'Hold the copy.' }], review: false, why: null }).straight, false, 'one clear leg to other work is still shown');
  assert.equal(plan({ legs: [{ destination: 1, text: 'Set $290.' }], review: true, why: 'Price change' }).straight, false);
  const split = plan({ legs: [{ destination: 1, text: 'Check tax.' }, { destination: 2, text: 'Ready the copy.' }], review: true, why: 'Two destinations' });
  assert.deepEqual(split.legs.map(l => l.destination), ['T-price', 'T-copy']);
  for (const bad of [{ legs: [{ destination: 3, text: 'x' }], review: false, why: null }, { legs: [{ destination: 1, text: 'x', to: 'all' }], review: false, why: null },
    { legs: [{ destination: 1, text: 'a' }, { destination: 1, text: 'b' }], review: true, why: null }, { legs: [], review: false, why: null }, { legs: [{ destination: 1, text: 'x' }], review: 'no', why: null }])
    assert.throws(() => plan(bad), (e: any) => e.status === 502, JSON.stringify(bad));
});

test('a split direction reserves one leg per work; a confirmed leg is never resent and an unconfirmed one is only checked', async () => {
  const t = await setup();
  try {
    t.answer({ legs: [{ destination: 1, text: 'Check tax first.' }, { destination: 2, text: 'Ready the copy; do not publish.' }], review: true, why: 'Two destinations' });
    const plan = await t.directions.plan({ ask: 'ask-pricing', text: 'Check tax first; ready the copy but do not publish.' });
    assert.equal(plan.straight, false);
    assert.match(t.prompts[0], /Launch Copy/);
    t.modes['T-copy'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Check tax first; ready the copy but do not publish.', corrects: null, legs: plan.legs });
    let l = legs(await t.settle(), D1);
    assert.equal(l['T-price'].state, 'received');
    assert.equal(l['T-copy'].state, 'unconfirmed', 'no receipt is not proof of loss, and not received either');
    l = legs(await t.directions.leg(`${D1}-2`, 'check'), D1);
    assert.equal(l['T-copy'].state, 'unconfirmed');
    t.reveal();
    l = legs(await t.directions.leg(`${D1}-2`, 'check'), D1);
    assert.equal(l['T-copy'].state, 'received');
    await t.directions.leg(`${D1}-1`, 'check');
    assert.deepEqual(t.sends.sort(), ['T-copy', 'T-price'], 'each leg was sent exactly once');
    const saved = (await t.service.read()).record.directions;
    assert.deepEqual(saved.map(d => d.legs.map(x => x.text)), [['Check tax first.', 'Ready the copy; do not publish.']]);
    assert.equal(JSON.stringify(saved).includes('received'), false, 'the Cue record holds no delivery state');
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
    assert.equal(legs(await t.directions.leg(`${D1}-1`, 'check'), D1)['T-price'].state, 'received');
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
    await t.directions.leg(`${D1}-1`, 'check');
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
    t.answer({ legs: [{ destination: 1, text: 'x' }], review: false, why: null });
    await assert.rejects(t.directions.plan({ ask: 'ask-pricing', text: 'Change it.' }), (e: any) => e.status === 409);
    await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Change it.', corrects: null, legs: [{ destination: 'T-price', text: 'Change it.' }] }), (e: any) => e.status === 409);
    assert.equal(t.prompts.length, 0, 'no Puck call on held evidence');

    assert.equal(t.sends.length, 0);
    // The hold covers the work itself, not only its own ask: another ask cannot direct it, and Puck is not offered it.
    await assert.rejects(t.directions.send({ id: 'd-copy-to-price-000000001', ask: 'ask-copy', text: 'Change the price now.', corrects: null, legs: [{ destination: 'T-price', text: 'Change the price now.' }] }), (e: any) => e.status === 409);
    t.answer({ legs: [{ destination: 1, text: 'Ready the copy.' }], review: false, why: null });
    const plan = await t.directions.plan({ ask: 'ask-copy', text: 'Ready the copy and change the price.' });
    assert.deepEqual(plan.destinations.map(d => d.thread), ['T-copy']);
    assert.equal(t.sends.length, 0);
    const r = await t.service.read();
    await assert.rejects(t.service.update({ generation: r.generation, revision: r.record.revision, change: { kind: 'direction', direction: { id: D1, ask: 'ask-copy', text: 'x', corrects: null, legs: [{ operation: 'op-000000000000000001', destination: 'T-copy', text: 'x' }] } } }), (e: any) => e.status === 400);
  } finally { t.close(); }
});

test('without a send transport, direction is refused and nothing is planned', async () => {
  const t = await setup();
  try {
    const off = new CueDirections(t.service, { plan: async () => { throw new Error('no Puck call expected'); }, operations: () => null });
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
    await t.directions.leg(`${D1}-1`, 'check');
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
    await t.directions.leg(`${D2}-1`, 'cancel');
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

test('a split refused before the evidence changed asks for a fresh split instead of failing forever', async () => {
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
    await assert.rejects(t.directions.send(split), (e: any) => e.status === 409 && /fresh split/.test(e.message));
    await t.directions.send({ ...split, id: 'd-pricing-fresh-00000002' });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Set $290 now.'], 'the fresh split is sent once; the stale one never');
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
    const closed = new CueDirections(t.service, { plan: async () => '', operations: () => (t.directions as any).ports.operations(), open: async thread => thread !== 'T-copy' });
    await assert.rejects(closed.send({ id: 'd-archived-000000000001', ask: 'ask-pricing', text: 'Keep $249 and publish.', corrects: null,
      legs: [{ destination: 'T-price', text: 'Keep $249.' }, { destination: 'T-copy', text: 'Publish.' }] }), (e: any) => e.status === 409 && /archived/.test(e.message));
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
    const d = new CueDirections(t.service, { plan: async () => '', operations: ops, open: async thread => !archived.has(thread) });
    t.modes['T-price'] = 'late';
    await d.send({ id: 'd-arch-first-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    await d.send({ id: 'd-arch-second-0000000001', ask: 'ask-pricing', text: 'Also note it.', corrects: null, legs: [{ destination: 'T-price', text: 'Also note it.' }] });
    archived.add('T-price');
    t.reveal();
    await d.leg('d-arch-first-00000000001-1', 'check');
    for (let i = 0; i < 20; i++) { await d.view(); await new Promise(r => setTimeout(r, 10)); }
    const v = await d.view();
    assert.equal(legs(v, 'd-arch-first-00000000001')['T-price'].state, 'received');
    assert.equal(legs(v, 'd-arch-second-0000000001')['T-price'].state, 'reserved', 'not claimed, so not left unconfirmed');
    assert.equal(legs(v, 'd-arch-second-0000000001')['T-price'].archived, true, 'the view says why it waits');
    assert.equal(legs(v, 'd-arch-first-00000000001')['T-price'].archived, false, 'a received leg is never marked waiting');
    assert.equal(t.sends.length, 1, 'nothing more went to archived work');
    assert.equal((await d.leg('d-arch-second-0000000001-1', 'cancel')).directions.find(x => x.id === 'd-arch-second-0000000001')!.legs[0].state, 'cancelled');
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
    v = await t.directions.leg('d-gone2-second-000000001-1', 'cancel');
    assert.equal(legs(v, 'd-gone2-second-000000001')['T-copy'].state, 'cancelled');
    assert.equal(t.texts('T-copy').length, 1, 'nothing more went to the work that is gone');
  } finally { t.close(); }
});

const look = (v: Awaited<ReturnType<CueDirections['view']>>, id: string, to: string) => legs(v, id)[to];

test('Mark Not Sent: offered only after a look finds the words absent, then lets later direction go; never resent', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'drop';
    await t.directions.send({ id: 'd-drop-first-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    t.modes['T-price'] = 'ok';
    await t.directions.send({ id: 'd-drop-second-0000000001', ask: 'ask-pricing', text: 'And note why.', corrects: null, legs: [{ destination: 'T-price', text: 'And note why.' }] });
    let v = await t.settle();
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').state, 'unconfirmed');
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').look, null, 'not offered before a look');
    assert.equal(look(v, 'd-drop-second-0000000001', 'T-price').state, 'reserved', 'later direction waits');
    v = await t.directions.leg('d-drop-first-00000000001-1', 'check');
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').look, 'too-soon', 'one absent look is not enough');
    v = await t.directions.leg('d-drop-first-00000000001-1', 'check');
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').look, 'absent');
    v = await t.directions.leg('d-drop-first-00000000001-1', 'abandon');
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').state, 'cancelled');
    v = await t.settle();
    assert.equal(look(v, 'd-drop-second-0000000001', 'T-price').state, 'received', 'the waiting leg goes');
    assert.deepEqual(t.texts('T-price'), ['And note why.'], 'the abandoned words were never sent');
  } finally { t.close(); }
});

test('Mark Not Sent never marks words that arrived, are not listed yet, are too recent, or could not be looked for', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: 'd-late-look-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    let v = await t.settle();
    assert.equal(look(v, 'd-late-look-00000000001', 'T-price').state, 'unconfirmed');
    v = await t.directions.leg('d-late-look-00000000001-1', 'abandon');
    assert.equal(look(v, 'd-late-look-00000000001', 'T-price').state, 'unconfirmed', 'arrived but not listed: not marked');
    assert.equal(look(v, 'd-late-look-00000000001', 'T-price').look, 'queued');
    t.reveal();
    v = await t.directions.leg('d-late-look-00000000001-1', 'abandon');
    assert.equal(look(v, 'd-late-look-00000000001', 'T-price').state, 'received', 'a listed message records the receipt instead');

    t.modes['T-copy'] = 'drop';
    await t.directions.send({ id: 'd-soon-look-00000000001', ask: 'ask-copy', text: 'Publish.', corrects: null, legs: [{ destination: 'T-copy', text: 'Publish.' }] });
    await t.settle();
    t.waitBeforeAbsent(60_000);
    v = await t.directions.leg('d-soon-look-00000000001-1', 'abandon');
    assert.equal(look(v, 'd-soon-look-00000000001', 'T-copy').state, 'unconfirmed', 'too recent: not marked');
    assert.equal(look(v, 'd-soon-look-00000000001', 'T-copy').look, 'too-soon');
    t.waitBeforeAbsent(0); t.failLooks(true);
    await assert.rejects(t.directions.leg('d-soon-look-00000000001-1', 'abandon'));
    v = await t.directions.view();
    assert.equal(look(v, 'd-soon-look-00000000001', 'T-copy').state, 'unconfirmed', 'a failed read is never absence');
    t.failLooks(false);
    await assert.rejects(t.directions.leg('d-late-look-00000000001-1', 'abandon'), (e: any) => e.status === 409, 'only a Not Confirmed leg');
  } finally { t.close(); }
});

test('a leg seen on its way waits the full time again before it can be marked not sent', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: 'd-moving-look-0000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    await new Promise(r => setTimeout(r, 60));
    t.waitBeforeAbsent(40); // the leg is already older than this
    let v = await t.directions.leg('d-moving-look-0000000001-1', 'check');
    assert.equal(look(v, 'd-moving-look-0000000001', 'T-price').look, 'queued');
    t.vanish(); // taken for a turn, not listed yet: reads as absent
    v = await t.directions.leg('d-moving-look-0000000001-1', 'abandon');
    assert.equal(look(v, 'd-moving-look-0000000001', 'T-price').state, 'unconfirmed', 'seen on its way moments ago: not marked');
    assert.equal(look(v, 'd-moving-look-0000000001', 'T-price').look, 'too-soon');
  } finally { t.close(); }
});

test('words taken from the queue between looks and listed late are found by the second look, not marked', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: 'd-gap-look-000000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    t.confirmGap(40);
    // Arrived but not listed, and no look saw it queued: the fake reads it absent until reveal().
    t.vanish();
    let v = await t.directions.leg('d-gap-look-000000000001-1', 'check');
    assert.equal(look(v, 'd-gap-look-000000000001', 'T-price').look, 'too-soon');
    v = await t.directions.leg('d-gap-look-000000000001-1', 'abandon');
    assert.equal(look(v, 'd-gap-look-000000000001', 'T-price').state, 'unconfirmed', 'second look too soon: not marked');
    await new Promise(r => setTimeout(r, 60));
    t.listLate();
    v = await t.directions.leg('d-gap-look-000000000001-1', 'abandon');
    assert.equal(look(v, 'd-gap-look-000000000001', 'T-price').state, 'received', 'the later look finds it listed');
  } finally { t.close(); }
});
