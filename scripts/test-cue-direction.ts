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
import { CueDirections, type CueDirectionPorts } from '../server/cue-direction.ts';
import { receiptFor, receiptQuery, receiptSummary } from '../ui/lib/coordinator.ts';

const scope = { ownerId: 'user_directionA', kind: 'personal' as const, helperId: 'cue-direction-test', base: '/' };
const body = (text: string) => JSON.stringify([{ type: 'text', text }]);
type Mode = 'ok' | 'late' | 'stall' | 'drop' | 'unattributed';

/** Most delivery cases use a fresh display. Snapshot race tests below keep the original
 * window's request and call the same routes directly, without taking another snapshot. */
function client(store: CueStore, raw: CueDirections) {
  const snapshot = () => ({ generation: store.generation, revision: store.read().revision });
  return {
    raw, snapshot,
    plan: (input: object) => raw.plan({ ...snapshot(), ...input }),
    async send(input: { ask: string; text: string; evidence?: string; [key: string]: unknown }) {
      const displayed = snapshot();
      const evidence = input.evidence ?? (await raw.plan({ ...displayed, ask: input.ask, text: input.text })).evidence;
      return raw.send({ ...displayed, ...input, evidence });
    },
    view: raw.view.bind(raw), leg: raw.leg.bind(raw), recover: raw.recover.bind(raw), resume: raw.resume.bind(raw),
  };
}

async function setup(ready?: CueDirectionPorts['ready']) {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-direction-test-'));
  const live = new Map([['T-price/M-price', body('Checkout charges $249. Change it?')], ['T-copy/M-copy', body('Copy is ready. Publish?')]]);
  const fresh: string[] = [];
  const store = new CueStore(path.join(dir, 'cue'), scope);
  const service = new CueService(store, { check: () => {}, source: async (s, now) => { if (now) fresh.push(s.thread); return live.get(`${s.thread}/${s.message}`); }, visit: async () => false });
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
  const checks: string[][] = [];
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
    receipt: async (recipient: string, messageId: string) => modes[recipient] === 'unattributed' ? 'unattributed' as const :
      arrived.has(`${recipient}/${messageId}`) && !hidden.has(`${recipient}/${messageId}`),
    // A hidden (late) message arrived but is not listed: it reads as waiting, never as absent.
    absence: async (recipient: string, messageId: string, text: string) => {
      checks.push([recipient, messageId, text]);
      if (lookFails) throw new Error('getThreadMessagesPage: 200 request rejected');
      if (modes[recipient] === 'unattributed') return 'unattributed' as const;
      const k = `${recipient}/${messageId}`;
      return !arrived.has(k) ? 'absent' as const : hidden.has(k) ? 'queued' as const : 'present' as const;
    },
  };
  let lookFails = false, settleAfterMs = 0, confirmAfterMs = 0;
  const allowed = new Set(['T-price', 'T-copy']);
  const access = { check: () => {}, recipient: async (t: string) => allowed.has(t), source: async (s: { thread: string; message: string }) => live.has(`${s.thread}/${s.message}`) };
  let ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction', get settleAfterMs() { return settleAfterMs; }, get confirmAfterMs() { return confirmAfterMs; } });
  const make = (open?: CueDirectionPorts['open']) => client(store, new CueDirections(service, { operations: () => ops, ready, open }));
  let directions = make();
  const settle = async () => {
    for (let i = 0; i < 100; i++) { const v = await directions.view(); if (!v.directions.some(d => d.legs.some(l => l.state === 'dispatching' || (l.state === 'reserved' && !l.held && !l.review && !l.archived)))) return v; await new Promise(r => setTimeout(r, 10)); }
    return directions.view();
  };
  return { dir, live, service, modes, fresh, allowed, vanish: () => { for (const k of hidden) { arrived.delete(k); gone.add(k); } hidden.clear(); }, listLate: () => { for (const k of gone) arrived.add(k); gone.clear(); }, failLooks: (v: boolean) => { lookFails = v; }, waitBeforeAbsent: (ms: number) => { settleAfterMs = ms; }, confirmGap: (ms: number) => { confirmAfterMs = ms; }, sends, texts: (r: string) => texts.filter(x => x[0] === r).map(x => x[1]), get directions() { return directions; }, settle,
    make, checks, rows: async () => (await ops.discover()).operations,
    reveal: () => hidden.clear(),
    restart: () => { ops.close(); ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction', get settleAfterMs() { return settleAfterMs; }, get confirmAfterMs() { return confirmAfterMs; } }); directions = make(); },
    close: () => { ops.close(); service.close(); } };
}
const legs = (v: Awaited<ReturnType<CueDirections['view']>>, id: string) => Object.fromEntries(v.directions.find(d => d.id === id)!.legs.map(l => [l.destination, l]));
const D1 = 'd-pricing-0000000000001';

test('an observed answer explains uncertainty across restart without releasing a correction', async () => {
  const t = await setup();
  try {
    const answer = { ask: 'ask-pricing', text: 'Keep $249.', id: D1, corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] };
    t.modes['T-price'] = 'unattributed';
    await t.directions.send(answer);
    const summary = async () => receiptSummary((await t.settle()).directions[0], () => 'Checkout');
    const observed = 'Checkout · Uncertain. The answer appeared in the thread, but Cue couldn’t verify who sent it';
    assert.equal(await summary(), observed);
    t.restart();
    assert.equal(await summary(), observed);
    await t.directions.send({ ...answer, id: 'd-pricing-0000000000002', corrects: D1, text: 'Use $199.', legs: [{ destination: 'T-price', text: 'Use $199.' }] });
    const correction = (await t.settle()).directions[1];
    assert.equal(correction.legs[0].held, true);
    assert.equal(receiptSummary(correction, () => 'Checkout'), 'Checkout · On hold');
    t.failLooks(true);
    await t.directions.recover('T-price');
    assert.equal(await summary(), 'Checkout · Uncertain. Cue can’t confirm delivery. Check the thread before sending again');
    t.failLooks(false);
    await t.directions.recover('T-price');
    assert.equal(await summary(), observed);
    assert.deepEqual(t.sends, ['T-price']);
  } finally { t.close(); }
});

test('a historical split never borrows another recipient’s status, words or cancel control', async () => {
  const t = await setup();
  const journal = new CoordinatorJournal(path.join(t.dir, 'journal'), scope);
  try {
    const first = { operation: `${D1}-1`, destination: 'T-price', text: 'Wait.' };
    const second = { operation: `${D1}-2`, destination: 'T-copy', text: 'Review.' };
    for (const leg of [first, second]) journal.reserve({ id: leg.operation, topic: leg.operation, recipient: 'T-price', text: leg.text, source: null });
    const read = await t.service.read();
    await t.service.change(read.generation, read.record.revision, { kind: 'direction', direction: {
      id: D1, ask: 'ask-copy', question: 'Publish copy?', text: 'Wait and review.', corrects: null, legs: [first, second],
    } });
    const { directions } = await t.directions.view();
    assert.equal(receiptSummary(directions[0], id => id), 'T-price · On hold for review; T-copy · Record unavailable');
    const work = () => ({ title: 'Checkout', project: null });
    assert.equal(receiptFor(receiptQuery('What did I tell Checkout?')!, null, directions, work), 'ambiguous');
    const match = receiptFor(receiptQuery('What did I tell T-copy?')!, null, directions, work);
    assert.ok(match && match !== 'ambiguous');
    assert.equal(match.text, 'Review.');
    assert.equal(match.legs[0].messageId, null);
    await assert.rejects(t.directions.leg(second.operation, 'cancel'), { status: 409 });
    await assert.rejects(t.directions.send({ id: 'd-copy-correction-000002', ask: 'ask-copy', text: 'Hold it.', corrects: D1,
      legs: [{ destination: 'T-copy', text: 'Hold it.' }] }), /Delivery record unavailable/);
    await t.directions.leg(first.operation, 'cancel');
    assert.equal(journal.get(first.operation)?.state, 'cancelled');
    assert.equal(journal.get(second.operation)?.state, 'reserved');
    assert.deepEqual(t.sends, []);
  } finally { journal.close(); t.close(); }
});

test('a bare choice cannot answer one of two decisions in the same conversation', async () => {
  const t = await setup();
  try {
    const request = { ask: 'ask-pricing', text: 'Yes' };
    const { evidence, legs } = await t.directions.plan(request);
    for (const text of ['Use that idea.', 'Okay, same as before!', 'Do it.', 'Use that idea?', 'Same as before?', 'Do it?',
      'Use  that idea?', 'Same as\nbefore?']) {
      await assert.rejects(t.directions.plan({ ...request, text }), /in full/);
      await assert.rejects(t.directions.send({ ...request, text, evidence, id: D1, corrects: null, questionOnly: text.endsWith('?'),
        legs: [{ destination: 'T-price', text }] }), /in full/);
    }
    const read = await t.service.read();
    await t.service.change(read.generation, read.record.revision, { kind: 'ask', subject: 'pricing', id: 'ask-tax',
      content: { question: 'Tax: included or excluded?', summary: 'Tax.', blocking: null, dueAt: null, sources: read.record.asks.find(a => a.id === request.ask)!.sources } });
    await assert.rejects(t.directions.plan({ ask: 'ask-tax', text: 'Included.' }), /in full/);
    assert.equal((await t.directions.plan({ ask: 'ask-tax', text: 'Include tax in the total.' })).straight, true);
    await assert.rejects(t.directions.plan(request), /in full/);
    await assert.rejects(t.directions.send({ ...request, id: D1, corrects: null, legs, evidence }), /in full/);
    assert.deepEqual(await t.rows(), []);
    const text = 'Change checkout to $249.';
    await t.directions.send({ ...request, id: D1, corrects: null, text, legs: [{ destination: 'T-price', text }] });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), [text]);
  } finally { t.close(); }
});

test('both routes require the displayed snapshot; another window reviewing new evidence invalidates both before reservation', async () => {
  const t = await setup();
  try {
    const { raw, snapshot } = t.directions;
    const request = { ...snapshot(), ask: 'ask-pricing', text: 'Keep it.' };
    const { legs, evidence } = await raw.plan(request);
    const send = { ...request, id: D1, corrects: null, legs, evidence };
    const bad = (e: any) => e.status === 400;
    const stale = (e: any) => e.status === 409;
    for (const key of ['generation', 'revision'] as const) {
      const { [key]: omitted, ...rest } = request;
      await assert.rejects(raw.plan(rest), bad);
      await assert.rejects(raw.send({ ...rest, id: D1, corrects: null, legs, evidence }), bad);
    }
    await assert.rejects(raw.send({ ...request, id: D1, corrects: null, legs }), bad);
    await assert.rejects(raw.plan({ ...request, generation: 'other' }), stale);
    await assert.rejects(raw.send({ ...send, generation: 'other' }), stale);
    const next = body('Checkout now charges $290.');
    t.live.set('T-price/M-price2', next);
    const changed = await t.service.change(request.generation, request.revision, { kind: 'ask', id: request.ask, subject: 'pricing',
      content: { question: 'Keep $290?', summary: 'Changed.', blocking: null, dueAt: null, sources: [{ thread: 'T-price', message: 'M-price2', hash: cueSourceHash(next) }] } });
    await t.service.change(changed.generation, changed.record.revision, { kind: 'review', id: request.ask });
    const current = { ...request, ...snapshot() };
    const fresh = await raw.plan(current);
    assert.notEqual(fresh.evidence, evidence);
    await assert.rejects(raw.plan(request), stale);
    await assert.rejects(raw.send(send), stale);
    await assert.rejects(raw.send({ ...send, evidence: fresh.evidence }), stale);
    await assert.rejects(raw.send({ ...send, ...current }), stale);
    assert.deepEqual(await t.rows(), []);
    assert.deepEqual((await t.service.read()).record.directions, []);
    assert.deepEqual(t.sends, []);
    await raw.send({ ...send, ...current, legs: fresh.legs, evidence: fresh.evidence });
    await t.settle();
    assert.deepEqual(t.sends, ['T-price']);
  } finally { t.close(); }
});

test('due recovery survives inaccessible evidence before and after expiry; recipient authority still gates reads', async context => {
  const start = Date.now();
  context.mock.timers.enable({ apis: ['Date'], now: start });
  const t = await setup();
  try {
    const text = '  Keep it.\n';
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-pricing', text, corrects: null, legs: [{ destination: 'T-price', text }] });
    const original = legs(await t.settle(), D1)['T-price'];
    const lookup = context.mock.method(t.service, 'directionText');
    t.live.delete('T-price/M-price');
    assert.deepEqual((await t.directions.view()).directions, [], 'missing evidence hides the direction from the browser');
    context.mock.timers.setTime(start + 5000);
    await t.directions.recover();
    assert.deepEqual(t.checks, [['T-price', original.messageId, text]]);
    assert.equal(lookup.mock.callCount(), 0, 'unexpired words came directly from the journal');
    t.restart();
    t.reveal();
    context.mock.timers.setTime(start + 8 * 86400000);
    t.allowed.delete('T-price');
    await t.directions.recover();
    assert.equal((await t.rows())[0].state, 'unconfirmed');
    assert.equal(t.checks.length, 1);
    assert.equal(lookup.mock.callCount(), 0);
    t.allowed.add('T-price');
    const visible = context.mock.method(t.service, 'read', async () => { throw new Error('source unavailable'); });
    context.mock.timers.tick(120_000);
    await t.directions.recover();
    assert.equal(visible.mock.callCount(), 0, 'no dependency requires a fresh ask read');
    assert.deepEqual(lookup.mock.calls.map(c => c.arguments), [[original.operation, 'T-price']]);
    assert.deepEqual(t.checks[1], ['T-price', original.messageId, text]);
    assert.equal((await t.rows())[0].state, 'received');
    assert.deepEqual(t.sends, ['T-price']);
  } finally { t.close(); }
});

test('only the work that asked: no legacy several, group, forwarding or substituted words', async () => {
  const t = await setup();
  try {
    const words = 'Check tax first; ready the copy but do not publish.';
    const one = await t.directions.plan({ ask: 'ask-pricing', text: words });
    assert.deepEqual(one.legs, [{ destination: 'T-price', text: words }]);
    assert.equal(one.straight, true);
    assert.equal(one.destinations.length, 1);
    for (const bad of [{ ask: 'ask-pricing', text: words, several: true }, { ask: 'ask-pricing', text: words, legs: [] }, { ask: 'ask-pricing', text: '  ' }])
      await assert.rejects(t.directions.plan(bad), (e: any) => e.status === 400, JSON.stringify(bad));
    const other = { destination: 'T-copy', text: words };
    for (const legs of [[other], [...one.legs, other], [{ destination: 'T-price', text: 'Something else' }]])
      await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: words, corrects: null, legs }));
    assert.deepEqual((await t.directions.view()).directions, []);
    assert.equal(t.sends.length, 0, 'planning sends nothing');
  } finally { t.close(); }
});

test('a worker question is journaled separately from a decision, preserving the exact words and intent', async () => {
  const t = await setup();
  try {
    const text = '  Why $249?\n';
    const plan = await t.directions.plan({ ask: 'ask-pricing', text });
    const question = { id: D1, ask: 'ask-pricing', text, corrects: null, legs: plan.legs, evidence: plan.evidence, questionOnly: true };
    await assert.rejects(t.directions.send({ ...question, evidence: 'stale' }));
    await assert.rejects(t.directions.send({ ...question, questionOnly: 'yes' }));
    await assert.rejects(t.directions.send({ ...question, questionOnly: false }), /Ask Worker/);
    await t.directions.send(question);
    await t.settle();
    t.restart();
    await assert.rejects(t.directions.send({ ...question, questionOnly: false }));
    const fix = { id: 'd-fix-question-000001', ask: question.ask, corrects: D1, text: 'Why $290?', legs: [{ destination: 'T-price', text: 'Why $290?' }] };
    await assert.rejects(t.directions.send({ ...fix, text: 'Use $290.', legs: [{ destination: 'T-price', text: 'Use $290.' }] }), /correction/i);
    await t.directions.send({ ...fix, questionOnly: true });
    await t.settle();
    await t.directions.send({ id: 'd-after-question-000001', ask: 'ask-pricing', text: 'Keep it.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep it.' }] });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), [text, fix.text, 'Keep it.']);
    const saved = (await t.service.read()).record.directions;
    assert.deepEqual(saved.map(d => !!d.questionOnly), [true, true, false]);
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

test('discarding a held reply breaks its correction chain without releasing or silently discarding descendants', async () => {
  const t = await setup(async () => false);
  try {
    const send = (id: string, corrects: string | null) => t.directions.send({ id, ask: 'ask-copy', corrects,
      text: 'Hold publication.', legs: [{ destination: 'T-copy', text: 'Hold publication.' }] });
    const second = 'd-copy-correction-000002', third = 'd-copy-correction-000003';
    await send(D1, null);
    await send(second, D1);
    await send(third, second);
    await t.settle();
    await t.directions.leg(`${D1}-1`, 'cancel');
    t.restart();
    await t.directions.resume();
    const view = await t.settle();
    for (const id of [second, third]) {
      const leg = look(view, id, 'T-copy');
      assert.equal(leg.state, 'reserved');
      assert.equal(leg.review, true);
    }
    await assert.rejects(send('d-copy-correction-000004', third), /Discard/);
    await t.directions.leg(`${third}-1`, 'cancel');
    await t.directions.leg(`${second}-1`, 'cancel');
    assert.deepEqual((await t.rows()).map(o => o.state), ['cancelled', 'cancelled', 'cancelled']);
    assert.deepEqual(t.sends, []);
  } finally { t.close(); }
});

test('changed evidence holds direction; the browser record route cannot write directions', async () => {
  const t = await setup();
  try {
    const { evidence } = await t.directions.plan({ ask: 'ask-pricing', text: 'Change it.' });
    t.live.set('T-price/M-price', body('Checkout now charges $290.'));
    await assert.rejects(t.directions.plan({ ask: 'ask-pricing', text: 'Change it.' }), (e: any) => e.status === 409);
    await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Change it.', evidence, corrects: null, legs: [{ destination: 'T-price', text: 'Change it.' }] }), (e: any) => e.status === 409);

    assert.equal(t.sends.length, 0);
    await assert.rejects(t.directions.send({ id: 'd-copy-to-price-000000001', ask: 'ask-copy', text: 'Change the price now.', corrects: null, legs: [{ destination: 'T-price', text: 'Change the price now.' }] }), (e: any) => e.status === 400);
    const plan = await t.directions.plan({ ask: 'ask-copy', text: 'Ready the copy.' });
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

test('a queued correction for stale evidence requires a new decision even after Review Update', async () => {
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
    await t.directions.resume();
    v = await t.settle();
    assert.equal(legs(v, D2)['T-price'].review, true);
    assert.equal(receiptSummary(v.directions.find(d => d.id === D2)!, () => 'Checkout'), 'Checkout · On hold for review');
    await assert.rejects(t.directions.send({ id: 'd-price-correction-000003', ask: 'ask-pricing', text: 'Keep $290.', corrects: D2,
      legs: [{ destination: 'T-price', text: 'Keep $290.' }] }), /Discard the unsent reply/);
    await t.directions.leg(`${D2}-1`, 'cancel');
    assert.deepEqual(t.texts('T-price'), ['Check tax first.']);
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
    await t.directions.send({ id: 'd-pricing-later-00000002', ask: 'ask-pricing', text: 'Verify tax first?', questionOnly: true, corrects: null, legs: [{ destination: 'T-price', text: 'Verify tax first?' }] });
    const v = await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Verify tax first?'], 'the refused direction never reaches the work');
    assert.equal(v.directions.length, 1);
    assert.equal(v.directions[0].legs[0].held, false, 'an unrecorded reservation holds nothing back');
    await t.directions.send(discarded);
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Verify tax first?', 'DISCARDED: set $290 now'], 'a retry of the same intent is recorded, then sent once');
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
    await assert.rejects(t.directions.send(split), (e: any) => e.status === 409 && /conflicts/.test(e.message));
    await t.directions.send({ ...split, id: 'd-pricing-fresh-00000002' });
    await t.settle();
    assert.deepEqual(t.texts('T-price'), ['Set $290 now.'], 'the fresh split is sent once; the stale one never');
  } finally { t.close(); }
});

test('sending checks sources fresh: a failed check refuses the send rather than trusting an earlier one', async () => {
  const t = await setup();
  try {
    const { evidence } = await t.directions.plan({ ask: 'ask-pricing', text: 'x' });
    const fresh: boolean[] = [];
    const original = (t.service as any).access.source;
    (t.service as any).access.source = async (s: any, f?: boolean) => { fresh.push(Boolean(f)); if (f) throw Object.assign(new Error('request rejected'), { status: 502 }); return original(s); };
    await t.service.read();
    assert.ok(fresh.every(f => !f), 'display reads may use a recent check');
    await assert.rejects(t.directions.send({ id: D1, ask: 'ask-pricing', text: 'x', evidence, corrects: null, legs: [{ destination: 'T-price', text: 'x' }] }), (e: any) => e.status === 502);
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
    const closed = t.make(async thread => thread !== 'T-copy');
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
    const d = t.make(async thread => !archived.has(thread));
    t.modes['T-price'] = 'late';
    await d.send({ id: 'd-arch-first-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    await d.send({ id: 'd-arch-second-0000000001', ask: 'ask-pricing', text: 'Also note it.', corrects: 'd-arch-first-00000000001', legs: [{ destination: 'T-price', text: 'Also note it.' }] });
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
    await t.directions.send({ id: 'd-gone2-second-000000001', ask: 'ask-copy', text: 'Add the FAQ.', corrects: 'd-gone2-first-0000000001', legs: [{ destination: 'T-copy', text: 'Add the FAQ.' }] });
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

test('two decisions share a recipient: an uncertain leg holds only its own correction, even across restart', async () => {
  const t = await setup();
  try {
    const r = await t.service.read();
    const a = r.record.asks.find(a => a.id === 'ask-pricing')!;
    await t.service.change(r.generation, r.record.revision, { kind: 'ask', id: 'ask-tax', subject: a.subject,
      content: { question: 'Show tax?', summary: 'Another choice.', blocking: null, dueAt: null, sources: a.sources } });
    const send = (id: string, ask: string, text: string, corrects: string | null = null) => t.directions.send({ id, ask, text, corrects, legs: [{ destination: 'T-price', text }] });
    t.modes['T-price'] = 'late';
    await send(D1, 'ask-pricing', 'Keep $249.');
    const first = look(await t.settle(), D1, 'T-price');
    const fix = 'd-price-correction-000002';
    await send(fix, 'ask-pricing', 'Use $250.', D1);
    t.modes['T-price'] = 'ok';
    const race = await Promise.allSettled([send('d-tax-answer-00001', 'ask-tax', 'Show tax.'), send('d-tax-answer-00002', 'ask-tax', 'Hide tax.')]);
    assert.deepEqual(race.map(r => r.status), ['fulfilled', 'rejected']);
    assert.equal(look(await t.settle(), fix, 'T-price').held, true);
    assert.deepEqual(t.texts('T-price'), ['Keep $249.', 'Show tax.']);
    t.restart();
    t.reveal();
    await Promise.all([t.directions.recover('T-price'), t.directions.recover('T-price')]);
    const done = await t.settle();
    assert.equal(look(done, D1, 'T-price').messageId, first.messageId);
    assert.equal(look(done, fix, 'T-price').state, 'received');
    assert.deepEqual(t.texts('T-price'), ['Keep $249.', 'Show tax.', 'Use $250.']);
  } finally { t.close(); }
});

test('an unsafe dialog or queue never crosses the claim; resume revalidates and supersession cancels held work', async () => {
  let safe = false;
  const seen: [Parameters<NonNullable<CueDirectionPorts['ready']>>[2], string][] = [];
  const t = await setup(async (thread, ask, previous, messageId) => {
    assert.equal(thread, 'T-price'); assert.equal(ask.id, 'ask-pricing');
    seen.push([previous, messageId]);
    return safe;
  });
  try {
    const send = (id: string, text: string, corrects: string | null = null) => t.directions.send({ id, ask: 'ask-pricing', text, corrects, legs: [{ destination: 'T-price', text }] });
    await send(D1, 'Keep it.');
    assert.equal(look(await t.settle(), D1, 'T-price').held, true);
    t.restart();
    safe = true;
    await t.directions.view();
    assert.deepEqual(t.sends, [], 'reading a receipt cannot authorize a write');
    await Promise.all([t.directions.resume(), t.directions.resume()]);
    const original = look(await t.settle(), D1, 'T-price');
    assert.equal(original.state, 'received');
    safe = false;
    const fix = 'd-price-correction-000002';
    await send(fix, 'Change it.', D1);
    assert.equal(look(await t.settle(), fix, 'T-price').held, true);
    assert.deepEqual(seen[0], [null, original.messageId]);
    assert.deepEqual(seen.at(-1), [{ messageId: original.messageId, text: 'Keep it.' }, look(await t.directions.view(), fix, 'T-price').messageId]);
    const r = await t.service.read();
    await t.service.change(r.generation, r.record.revision, { kind: 'resolve', id: 'ask-pricing', outcome: 'Handled' });
    safe = true;
    await t.directions.resume();
    assert.equal(look(await t.settle(), fix, 'T-price').state, 'cancelled');
    assert.deepEqual(t.texts('T-price'), ['Keep it.']);
  } finally { t.close(); }
});

test('timer reconciliation without a page preserves one warning and finds exact late proof after Not Sent', async context => {
  const now = Date.now();
  context.mock.timers.enable({ apis: ['Date'], now });
  const t = await setup();
  try {
    t.waitBeforeAbsent(600_000); t.confirmGap(120_000);
    t.modes['T-price'] = 'late';
    await t.directions.send({ id: D1, ask: 'ask-pricing', text: 'Keep it.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep it.' }] });
    await t.settle();
    t.vanish();
    const tick = async (ms: number) => {
      context.mock.timers.setTime(now + ms);
      await t.directions.recover();
      return look(await t.directions.view(), D1, 'T-price');
    };
    assert.equal((await tick(5000)).notice, false);
    assert.equal((await tick(20000)).notice, false);
    assert.equal((await tick(600000)).notice, true);
    await t.directions.leg(`${D1}-1`, 'dismiss');
    t.restart();
    const absent = await tick(720000);
    assert.equal(absent.notSent, true);
    assert.equal(absent.notice, false);
    t.listLate();
    await t.directions.recover('T-price');
    assert.equal(look(await t.directions.view(), D1, 'T-price').state, 'received');
    assert.deepEqual(t.texts('T-price'), ['Keep it.']);
  } finally { t.close(); }
});

test('Mark Not Sent never releases a correction dependent on the missing message', async () => {
  const t = await setup();
  try {
    t.modes['T-price'] = 'drop';
    await t.directions.send({ id: 'd-drop-first-00000000001', ask: 'ask-pricing', text: 'Keep $249.', corrects: null, legs: [{ destination: 'T-price', text: 'Keep $249.' }] });
    await t.settle();
    t.modes['T-price'] = 'ok';
    await t.directions.send({ id: 'd-drop-second-0000000001', ask: 'ask-pricing', text: 'And note why.', corrects: 'd-drop-first-00000000001', legs: [{ destination: 'T-price', text: 'And note why.' }] });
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
    assert.equal(look(v, 'd-drop-first-00000000001', 'T-price').notSent, true);
    assert.equal(look(v, 'd-drop-second-0000000001', 'T-price').held, true);
    assert.deepEqual(t.texts('T-price'), []);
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
    assert.match(receiptSummary(v.directions[0], () => 'Checkout'), /Queued. This message may still arrive\. Check the thread before sending again/);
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
