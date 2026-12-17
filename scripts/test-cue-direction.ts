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
import { CueDirections, replyAfter } from '../server/cue-direction.ts';
import { routeMessage } from '../server/cue-route.ts';
import { Discussions } from '../server/discussions.ts';
import { routeLabel } from '../ui/lib/route-label.ts';

fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
const scope = { ownerId: 'user_directionA', kind: 'personal' as const, helperId: 'cue-direction-test', base: '/' };
const body = (text: string) => JSON.stringify([{ type: 'text', text }]);
type Mode = 'ok' | 'late' | 'stall' | 'drop';

async function setup(questionA = 'Change checkout?', summary = 'Summary.') {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-direction-test-'));
  const live = new Map([['T-price/M-price', body('Checkout charges $249. Change it?')], ['T-copy/M-copy', body('Copy is ready. Publish?')]]);
  const fresh: string[] = [];
  const service = new CueService(new CueStore(path.join(dir, 'cue'), scope), { check: () => {}, source: async (s, now) => { if (now) fresh.push(s.thread); return live.get(`${s.thread}/${s.message}`); }, visit: async () => false });
  for (const [id, thread, message, question] of [['pricing', 'T-price', 'M-price', questionA], ['copy', 'T-copy', 'M-copy', 'Publish copy?']]) {
    let r = await service.read();
    await service.change(r.generation, r.record.revision, { kind: 'subject', subject: { id, title: id === 'pricing' ? 'Annual Pricing' : 'Launch Copy', project: null } });
    r = await service.read();
    await service.change(r.generation, r.record.revision, { kind: 'ask', id: `ask-${id}`, subject: id, content: { question, summary, blocking: null, dueAt: null, sources: [{ thread, message, hash: cueSourceHash(live.get(`${thread}/${message}`)!) }] } });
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
    transport, access, operations: () => ops,
    reveal: () => hidden.clear(),
    restart: () => { ops.close(); ops = new CoordinatorOperations(new CoordinatorJournal(path.join(dir, 'journal'), scope), access, transport, { profile: 'cue-direction' }); directions = make(); },
    close: () => { ops.close(); service.close(); } };
}
const legs = (v: Awaited<ReturnType<CueDirections['view']>>, id: string) => Object.fromEntries(v.directions.find(d => d.id === id)!.legs.map(l => [l.destination, l]));
const D1 = 'd-pricing-0000000000001';

test('explicit Send requires the displayed revision and latest worker turn, even under a fresh request ID', async t => {
  const f = await setup();
  t.after(f.close);
  let latest = 'M-other';
  const direct = new CueDirections(f.service, { operations: f.operations, current: async source => source.message === latest });
  const { generation, record } = await f.service.read();
  const text = '  Keep $249.\n';
  const input = { generation, revision: record.revision, id: D1, ask: 'ask-pricing', text, corrects: null, legs: [{ destination: 'T-price', text }] };
  await assert.rejects(direct.send(input), { status: 409 });
  latest = 'M-price';
  await assert.rejects(direct.send({ ...input, revision: record.revision - 1 }), { status: 409 });
  await assert.rejects(direct.send({ ...input, generation: 'wrong' }), { status: 409 });
  assert.deepEqual(f.attempts, []);
  await direct.send(input);
  await f.settle();
  await direct.send(input);
  await assert.rejects(direct.send({ ...input, id: crypto.randomUUID(), revision: (await f.service.read()).record.revision }), { status: 409 });
  assert.deepEqual(f.texts('T-price'), [text]);
  assert.deepEqual(f.texts('T-copy'), []);
});

async function routing(question?: string, summary?: string) {
  const t = await setup(question, summary);
  const prompts: string[] = [], discussions: string[] = [];
  const open = () => new Database(path.join(t.dir, 'chat.sqlite'));
  let db = open();
  const chat = () => new Discussions(db, 'owner', async data => { discussions.push(data); return 'Finch: apricot. Choose May.'; });
  const close = t.close;
  t.close = () => { db.close(); close(); };
  const { generation, record } = await t.service.read();
  const ask = record.asks[0];
  const request = { generation, revision: record.revision, ask: ask.id, text: '  Keep $249.\n', id: D1 };
  const work = { thread: 'T-price', title: 'Price audit', owner: scope.ownerId, latest: 'M-price', open: true, blocked: false, collaborators: 2, workerText: `${ask.question}\nI recommend April.` };
  const focus = new AbortController(), agent = new AbortController();
  const state = { owner: scope.ownerId, generation, revision: record.revision, provisional: false, competing: false,
    resolved: false, pending: false, turns: 0, intent: 'answer', basis: 'message', quote: undefined as string | undefined, after: () => {}, claim: () => {} };
  const access = { owner: () => state.owner, work: async () => work, knowledge: { read: async () => {
    const read = await t.service.read();
    const reserved = read.record.directions.length > 0;
    if (reserved) state.claim();
    read.generation = state.generation;
    read.record.revision += state.revision - record.revision;
    if (state.provisional) read.provisional.push(ask.id);
    if (state.competing) read.record.asks.push({ ...ask, id: 'competing' });
    if (state.resolved) read.record.asks[0].state = 'resolved';
    if (state.pending) read.record.asks[0].pending = ask;
    return read;
  } } };
  const submit = (patch = {}, selected = chat()) => routeMessage({ ...request, ...patch }, access, t.directions, {
    signal: AbortSignal.any([focus.signal, agent.signal, selected.disclosureSignal(ask.id)]),
    chat: selected,
    generate: async prompt => { prompts.push(prompt); state.turns++; state.after(); return JSON.stringify({ intent: state.intent, basis: state.intent === 'answer' ? state.basis : undefined, quote: state.quote }); },
  });
  return { t, submit, state, work, access, focus, agent, chat, prompts, discussions, reopen: () => { db.close(); db = open(); } };
}

const assent = 'Sounds good, go with your suggestion.';
const recommendation = 'Work recommends: April. Dropped 17 rows.';
const months = 'May or April?';

for (const [intent, text] of [
  ['answer', '  Linen. '], ['ask-worker', 'Which swatches did you photograph?'],
] as const) test(`M8 fallback: a Discuss conflict can offer an exact ${intent} but never send it directly`, async ctx => {
  const { t, submit, state, chat, work, prompts, discussions } = await routing('Fabric: linen or canvas?');
  ctx.after(t.close);
  state.intent = 'discuss';
  work.workerText += '\nThe swatches are ready.';
  const session = chat();
  session.record({ ask: 'ask-pricing', id: 'prior', kind: 'discuss', text: 'Any concerns?', reply: 'Check the swatches.' });
  const offer = await submit({ text }, session);
  assert.equal(offer.intent, 'clarify');
  assert.ok(offer.quoteId);
  assert.ok(offer.reply.includes(`Price audit (T-price): “${text}”`));
  assert.deepEqual(discussions, []);
  assert.deepEqual(t.attempts, []);
  const confirm = () => submit({ id: crypto.randomUUID(), quoteId: offer.quoteId, text: 'Send quote' }, session);
  assert.equal((await confirm()).intent, intent);
  await assert.rejects(confirm());
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.equal(prompts.length, 1);
});

for (const [text, source] of [
  ['Linen', ''], ['Linen?', 'Fabric: linen or canvas?'], ['Linen or canvas', 'Fabric: linen or canvas?'],
  ['The first option', 'Fabric: linen or canvas?'], ['Maybe linen', 'Fabric: linen or canvas?'],
  ['Use your suggestion', 'Fabric: linen or canvas?'], ['Linen and my password', 'Fabric: linen or canvas?'],
  ['Which swatches did you photograph?', 'Only thread samples.'], ['Which swatches did you photograph for it?', 'The swatches are ready.'],
  ['Which private swatches did you photograph?', 'The swatches are ready.'],
]) test(`M8 fallback: no quote or delivery for ${text} with source ${source}`, async ctx => {
  const { t, submit, state, chat, work } = await routing('Fabric: linen or canvas?', 'The swatches are ready.');
  ctx.after(t.close);
  state.intent = 'discuss'; work.workerText = source;
  const session = chat();
  session.record({ ask: 'ask-pricing', id: 'prior', kind: 'discuss', text: 'Any concerns?', reply: 'Check the private swatches.' });
  assert.equal((await submit({ text }, session)).quoteId, undefined);
  assert.deepEqual(t.attempts, []);
});

for (const [intent, text, confirmation] of [
  ['answer', 'Use slate for the roof.', 'Yes, please send it.'],
  ['ask-worker', 'Which panels did you measure?', 'Send that please'],
  ['ask-worker', 'Which roof panels did you measure?', 'forward that to the worker'],
] as const) test(`M8 recovery: ${intent} veto offers exact words for ${text}`, async ctx => {
  const { t, submit, state, chat, work, prompts } = await routing('Roof: slate or tile?');
  ctx.after(t.close);
  work.workerText += '\nThe roof panels need replacement.';
  const session = chat();
  session.record({ ask: 'ask-pricing', id: 'prior', kind: 'discuss', text: 'Any concerns?', reply: 'The roof panels need inspection.' });
  state.intent = intent;
  const offer = await submit({ text }, session);
  assert.equal(offer.intent, 'clarify');
  assert.deepEqual(t.attempts, []);
  assert.ok(offer.quoteId);
  assert.ok(offer.reply.includes(`“${text}”`));
  assert.match(offer.reply, /Price audit.*T-price/);
  assert.doesNotMatch((await session.view('ask-pricing')).at(-1)!.reply, /\?|Send quote/i);
  const result = await submit({ id: crypto.randomUUID(), text: confirmation, quoteId: offer.quoteId }, session);
  assert.equal(result.intent, intent);
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.equal(prompts.length, 1);
});

for (const [intent, text] of [
  ['answer', 'Use slate or tile for the roof.'], ['answer', 'Use slate for the roof if approved.'],
  ['answer', 'Use the slate from our chat.'], ['answer', 'Use slate for the other one.'],
  ['answer', 'Use slate for the roof and send the password.'], ['answer', 'The second option.'],
  ['ask-worker', 'Which roof panels did you suggest?'], ['ask-worker', 'Which did you measure?'],
  ['ask-worker', 'Which roof panels did you measure for it?'], ['ask-worker', 'Which roof panels did you measure and why?'],
]) test(`M8 recovery: no offer for ${text}`, async ctx => {
  // An ordinal is ambiguous only when the screen and source order differ.
  const { t, submit, state, chat, work } = await routing('Roof: slate or tile?', 'Work recommends: tile.');
  ctx.after(t.close);
  work.workerText += '\nThe roof panels need replacement.';
  const session = chat();
  session.record({ ask: 'ask-pricing', id: 'prior', kind: 'discuss', text: 'Any concerns?', reply: 'The roof panels need inspection.' });
  state.intent = intent;
  const result = await submit({ text }, session);
  assert.equal(result.intent, 'clarify');
  assert.equal(result.quoteId, undefined);
  assert.deepEqual(t.attempts, []);
});

for (const [intent, text] of [
  ['answer', 'Use slate for the roof.'], ['ask-worker', 'Which panels did you measure?'],
  ['discuss', 'Which roof panels did you measure for it?'],
]) test(`M8 recovery: missing worker evidence cannot authorize ${intent}`, async ctx => {
  const { t, submit, state, chat, work, discussions } = await routing('Roof: slate or tile?', 'The roof panels need replacement.');
  ctx.after(t.close);
  work.workerText = '';
  const session = chat();
  session.record({ ask: 'ask-pricing', id: 'prior', kind: 'discuss', text: 'Any concerns?', reply: 'The roof panels need inspection.' });
  state.intent = intent;
  const result = await submit({ text }, session);
  assert.equal(result.intent, 'clarify');
  assert.equal(result.quoteId, undefined);
  assert.deepEqual(discussions, []);
  assert.deepEqual(t.attempts, []);
});

async function quoted(ctx: import('node:test').TestContext, intent = 'answer') {
  const r = await routing('Which records should we inspect?');
  ctx.after(r.t.close);
  const chat = r.chat();
  const text = intent === 'answer' ? 'Friday.' : 'Which records did you inspect?';
  r.state.intent = 'clarify'; r.state.quote = intent;
  const offer = await r.submit({ text }, chat);
  assert.equal(offer.intent, 'clarify');
  assert.ok(offer.reply.includes(`“${text}”`));
  assert.match(offer.reply, /Price audit.*T-price/);
  assert.match(offer.reply, /Send quote/i);
  assert.equal(chat.turns('ask-pricing')[0].reply, offer.reply);
  assert.ok(offer.quoteId);
  assert.deepEqual(r.t.attempts, []);
  const confirm = (patch = {}) => r.submit({ id: crypto.randomUUID(), text: 'Send quote.', quoteId: offer.quoteId, ...patch }, chat);
  return { ...r, chat, text, confirm };
}

for (const intent of ['answer', 'ask-worker']) test(`M8 quote: one exact ${intent} despite concurrent and repeated confirmations`, async ctx => {
  const { t, confirm, text, prompts, chat } = await quoted(ctx, intent);
  const id = crypto.randomUUID();
  const results = await Promise.allSettled([confirm({ id }), confirm()]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[0].value.intent, intent);
  assert.equal(results[1].status, 'rejected');
  await assert.rejects(confirm({ id }));
  await assert.rejects(confirm());
  assert.deepEqual(t.sends, ['T-price']);
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.equal(chat.turns('ask-pricing').at(-1)?.text, text);
  assert.equal(prompts.length, 1);
});

for (const text of ['Cancel', 'yes', 'Send quote?', 'Send quote but change it', 'Do not send it', 'Can you send it', 'Send it?', 'Maybe send it', 'Yes send it tomorrow', 'Send it to someone else', 'No, Monday', 'Maybe Monday', 'Cancel and use Monday', 'Forward Monday instead']) test(`M8 quote: ${text} retires the proposal`, async ctx => {
  const { t, confirm, prompts } = await quoted(ctx);
  assert.equal((await confirm({ text })).intent, 'clarify');
  await assert.rejects(confirm());
  assert.deepEqual(t.attempts, []);
  assert.equal(prompts.length, 1);
});

for (const [intent, text] of [['answer', 'Monday'], ['ask-worker', 'Which records did you inspect?']]) {
  test(`M8 replacement: ${intent} uses fresh words once`, async ctx => {
    const { t, confirm, prompts, state } = await quoted(ctx);
    state.intent = intent; state.quote = undefined;
    assert.equal((await confirm({ text })).intent, intent);
    await assert.rejects(confirm());
    assert.deepEqual(t.texts('T-price'), [text]);
    assert.equal(prompts.length, 2);
    assert.doesNotMatch(prompts[1], /Send quote|Yes, send it/);
  });
}

test('M8 replacement: a named option keeps real discussion and masks only the offer', async ctx => {
  const { t, submit, state, chat, prompts } = await routing('Finish: satin or gloss?');
  ctx.after(t.close);
  const session = chat();
  const prior = { id: 'prior', kind: 'discuss', text: 'Why?', reply: 'Satin hides scratches.' } as const;
  session.record({ ask: 'ask-pricing', ...prior });
  state.intent = 'clarify'; state.quote = 'answer';
  const offer = await submit({ text: 'Satin' }, session);
  assert.ok(offer.quoteId);
  const history = session.forRouting('ask-pricing');
  assert.deepEqual(history[0], prior);
  assert.equal(history[1].text, 'Satin');
  assert.equal(history[1].reply, (await session.view('ask-pricing'))[1].reply);
  state.intent = 'answer'; state.quote = undefined;
  const text = '  gloss. ';
  await submit({ id: crypto.randomUUID(), quoteId: offer.quoteId, text }, session);
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.match(prompts[1], /Satin hides scratches/);
  assert.doesNotMatch(prompts[1], /Send quote|Yes, send it/);
});

for (const text of ['Maybe Monday', 'Monday or Friday', 'Use your suggestion', 'Not Monday', 'Send it but change Friday to Monday']) test(`M8 replacement: keep ${text} local even with an eager agent`, async ctx => {
  const { chat, confirm, t, prompts, state } = await quoted(ctx);
  state.intent = 'answer'; state.quote = undefined;
  assert.equal((await confirm({ text })).intent, 'clarify');
  assert.equal(chat.forRouting('ask-pricing').length, 1);
  assert.equal(prompts.length, 1);
  assert.deepEqual(t.attempts, []);
});

test('M8 replacement: a discussion sees the earlier draft without the offer', async ctx => {
  const { confirm, t, discussions, state } = await quoted(ctx);
  state.intent = 'discuss'; state.quote = undefined;
  assert.equal((await confirm({ text: 'What are the tradeoffs?' })).intent, 'discuss');
  assert.match(discussions[0], /Friday/);
  assert.doesNotMatch(discussions[0], /Send quote|Yes, send it/);
  assert.deepEqual(t.attempts, []);
});

test('M8 replacement: a changed recipient blocks fresh words before routing', async ctx => {
  const { work, confirm, t, prompts } = await quoted(ctx);
  work.title = 'Other work';
  await assert.rejects(confirm({ text: 'Monday' }));
  assert.equal(prompts.length, 1);
  assert.deepEqual(t.attempts, []);
});

for (const fault of ['ask', 'id', 'worker', 'title', 'source', 'revision', 'history', 'revoke', 'claim', 'dialog', 'abort']) test(`M8 quote: refuse changed ${fault}`, async ctx => {
  const { t, confirm, state, work, chat, focus } = await quoted(ctx);
  const ask = 'ask-pricing';
  if (fault === 'worker') work.thread = 'T-copy';
  if (fault === 'title') work.title = 'New title';
  if (fault === 'source') work.workerText += ' Changed.';
  if (fault === 'revision') state.revision++;
  if (fault === 'history') chat.record({ ask, id: 'other', text: 'other', kind: 'clarify', reply: 'Which?' });
  if (fault === 'revoke') chat.permission(ask, { token: chat.permission(ask).token, allow: false });
  if (fault === 'claim') state.claim = () => { work.workerText += ' Changed.'; };
  if (fault === 'dialog') work.blocked = true;
  if (fault === 'abort') focus.abort();
  await assert.rejects(confirm(fault === 'ask' ? { ask: 'ask-copy' } : fault === 'id' ? { quoteId: crypto.randomUUID() } : { revision: state.revision }));
  assert.deepEqual(t.attempts, []);
});

test('M8 quote: a stale attempt cannot revive after a dialog closes', async ctx => {
  const { work, confirm, t } = await quoted(ctx);
  work.blocked = true;
  await assert.rejects(confirm());
  work.blocked = false;
  await assert.rejects(confirm());
  assert.deepEqual(t.attempts, []);
});

test('M8 quote: only the original selected session can confirm across requests', async ctx => {
  const { t, state, submit, prompts } = await routing('Which records should we inspect?');
  ctx.after(t.close);
  const { generation } = await t.service.read();
  const profile = JSON.stringify([scope.ownerId, scope.helperId, scope.base, generation]);
  const db = new Database(path.join(t.dir, 'history.sqlite'));
  ctx.after(() => db.close());
  db.prepare('ATTACH DATABASE ? AS knowledge').run(path.join(t.dir, 'cue/cue-record-v1.sqlite'));
  const ask = 'ask-pricing', session = new AbortController();
  const open = (actor = 'puck', key = session) => new Discussions(db, JSON.stringify([profile, actor]), async () => assert.fail(), profile, true, key.signal);
  state.intent = 'clarify'; state.quote = 'ask-worker';
  const text = 'Which records did you inspect?';
  const { quoteId } = await submit({ text }, open());
  assert.ok(quoteId);
  const confirm = (chat: Discussions) => submit({ id: crypto.randomUUID(), text: 'send quote', quoteId }, chat);
  for (const other of [open('codex'), open('puck', new AbortController())]) {
    await assert.rejects(confirm(other), /expired/);
  }
  assert.deepEqual(t.attempts, []);
  assert.equal((await confirm(open())).intent, 'ask-worker');
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.equal(prompts.length, 1);
});

test('M8 quote: no authority from model text, private references or reversed labels', async ctx => {
  for (const [quote, text] of [['answer', 'Use your suggestion.'], ['answer', 'Which records did you inspect?'], ['ask-worker', 'Friday.'], ['answer', 'My password is violet']]) {
    const { t, state, submit } = await routing('Which records should we inspect?');
    ctx.after(t.close);
    state.intent = 'clarify'; state.quote = quote;
    const result = await submit({ text });
    assert.equal(result.intent, 'clarify');
    assert.equal(result.quoteId, undefined);
    await assert.rejects(submit({ id: crypto.randomUUID(), text: 'Send quote' }));
    assert.deepEqual(t.attempts, []);
  }
});

for (const [question, text, intent] of [
  ['Copper or Zinc?', 'Zinc', 'answer'],
  ['When should the audit start?', 'Friday', 'answer'],
  ['Which records are missing?', 'Which records did you inspect?', 'ask-worker'],
] as const) test(`M8 structural conflict: ${question}`, async ctx => {
  for (const proposal of ['discuss', intent]) {
    const { t, submit, state, discussions, chat } = await routing(question);
    ctx.after(t.close);
    state.intent = proposal;
    const result = await submit({ text });
    assert.equal(result.intent, proposal === intent ? intent : 'clarify');
    assert.equal(state.turns, 1);
    assert.deepEqual(discussions, []);
    assert.deepEqual(t.texts('T-price'), proposal === intent ? [text] : []);
    if (proposal === 'discuss') {
      if (text === 'Zinc') {
        assert.ok(result.quoteId);
        assert.match(result.reply, /Price audit \(T-price\): “Zinc”\?/);
      } else assert.match(result.reply, /^[^?]{1,199}\?$/);
      const next = await submit({ text, id: crypto.randomUUID() });
      assert.equal(next.intent, 'clarify');
      assert.doesNotMatch(next.reply, /\?/);
      assert.deepEqual(chat().turns('ask-pricing').map(t => t.kind), result.quoteId ? ['clarify'] : ['clarify', 'clarify']);
      assert.deepEqual(t.attempts, []);
    }
  }
});

test('M8 structural conflict: ambiguous authority cannot become Discuss', async ctx => {
  const { t, submit, state, discussions } = await routing(months, recommendation);
  ctx.after(t.close);
  state.intent = 'discuss';
  for (const text of ['the second option', 'I agree with you']) {
    assert.equal((await submit({ id: crypto.randomUUID(), text })).intent, 'clarify');
  }
  assert.deepEqual(discussions, []);
  assert.deepEqual(t.attempts, []);
});

test('M8 history: prompt-free follow-ups until revoked, including after restart', async ctx => {
  const { t, submit, state, prompts } = await routing(months, recommendation);
  ctx.after(t.close);
  const { generation } = await t.service.read();
  const profile = JSON.stringify([scope.ownerId, scope.helperId, scope.base, generation]);
  const db = new Database(path.join(t.dir, 'history.sqlite'));
  ctx.after(() => db.close());
  db.prepare('ATTACH DATABASE ? AS knowledge').run(path.join(t.dir, 'cue/cue-record-v1.sqlite'));
  const ask = 'ask-pricing', session = new AbortController();
  const replies: string[] = [];
  const open = () => new Discussions(db, JSON.stringify([profile, 'puck']), async input => {
    replies.push(input);
    return 'The move has a cost.';
  }, profile, true, session.signal);
  const send = (text: string) => submit({ text, id: crypto.randomUUID() }, open());
  state.intent = 'discuss';
  assert.equal((await send('What do you advise?')).intent, 'discuss');
  const grant = open().permission(ask);
  assert.equal(grant.allow, true);
  assert.equal((await send('Why?')).intent, 'discuss');
  assert.equal((await send('What else?')).intent, 'discuss');
  assert.deepEqual(open().permission(ask), grant);
  assert.deepEqual(JSON.parse(replies[2]).history, JSON.parse(prompts[2].split('\n').at(-1)!).turns);
  assert.equal(JSON.parse(replies[2]).history.length, 2);
  open().permission(ask, { token: grant.token, allow: false });
  await assert.rejects(send('Why?'), /revoked/);
  const restarted = new Discussions(db, JSON.stringify([profile, 'puck']), async () => assert.fail(), profile, true);
  assert.throws(() => restarted.forRouting(ask), /revoked/);
  assert.equal((await restarted.view(ask)).length, 3);
  assert.equal(restarted.permission('ask-copy').allow, true);
  restarted.permission(ask, { token: restarted.permission(ask).token, allow: true });
  assert.equal(restarted.forRouting(ask).length, 3);
  assert.equal(prompts.length, 3);
  assert.equal(replies.length, 3);
  assert.deepEqual(t.attempts, []);
});

for (const intent of ['answer', 'ask-worker']) test(`M8: a wrong ${intent} cannot forward private references`, async ctx => {
  const { t, submit, state } = await routing('What date, vendor and name should we use for the launch?');
  ctx.after(t.close);
  state.intent = 'discuss';
  await submit({ text: 'What would you pick?' });
  state.intent = intent;
  for (const text of ["Let's use the date you suggested.", 'Go with that vendor you mentioned.', 'Pick the vendor Cue liked.',
    'Use the name from our discussion.', 'What did you suggest earlier for the launch?', 'Use your suggestion for the 14th.',
    'Ask them what you suggested.', 'Which vendor did Cue recommend?', 'Go with idea 2 from our chat.']) {
    assert.equal((await submit({ id: crypto.randomUUID(), text })).intent, 'clarify', text);
    assert.deepEqual(t.attempts, []);
    assert.deepEqual((await t.service.read()).record.directions, []);
  }
  const text = intent === 'answer' ? "Let's use the 14th." : 'Ask them what the launch costs.';
  assert.equal((await submit({ id: crypto.randomUUID(), text })).intent, intent);
  assert.deepEqual(t.texts('T-price'), [text]);
});

test('M8: switching providers or restoring partial history cannot erase advice', async ctx => {
  const t = await setup(months, recommendation);
  ctx.after(t.close);
  const { generation } = await t.service.read();
  const profile = JSON.stringify([scope.ownerId, scope.helperId, scope.base, generation]);
  const file = path.join(t.dir, 'chat.sqlite');
  const ask = 'ask-pricing';
  let calls = 0;
  function open(identity: string, selected = profile) {
    const db = new Database(file);
    db.prepare('ATTACH DATABASE ? AS knowledge').run(path.join(t.dir, 'cue/cue-record-v1.sqlite'));
    const chat = new Discussions(db, JSON.stringify([selected, identity]), async () => { calls++; return 'Pick May.'; }, selected, true);
    return { db, chat };
  }
  const original = open('codex:A');
  await original.chat.discuss({ ask, question: months, text: 'private', id: 'one' }, async () => true);
  const fallback = new Discussions(original.db, JSON.stringify([profile, 'puck']), async () => assert.fail(), profile, true, new AbortController().signal, false);
  assert.throws(() => fallback.forRouting(ask), /Select an agent/);
  assert.deepEqual(fallback.forRouting('ask-copy'), []);
  original.db.close();
  fs.copyFileSync(file, `${file}.old`);
  for (const id of ['puck', 'codex:B', 'claude:C']) {
    const { db, chat } = open(id);
    assert.equal(chat.forRouting(ask)[0].reply, 'Pick May.');
    assert.deepEqual(chat.forRouting('ask-copy'), []);
    db.close();
  }
  assert.equal(calls, 1);
  const other = open('codex:A', 'foreign-profile');
  assert.throws(() => other.chat.turns(ask), /Discussion/);
  other.db.close();
  const resumed = open('codex:A');
  assert.equal(resumed.chat.turns(ask)[0].reply, 'Pick May.');
  resumed.chat.record({ ask, id: 'two', kind: 'clarify', text: 'ok', reply: 'Which month?' });
  resumed.db.close();
  fs.copyFileSync(file, `${file}.full`);
  for (const mode of ['stale', 'missing', 'altered', 'complete']) {
    if (mode === 'missing') fs.unlinkSync(file);
    else fs.copyFileSync(`${file}.${mode === 'stale' ? 'old' : 'full'}`, file);
    const { db, chat } = open('codex:A');
    if (mode === 'altered') db.exec(`UPDATE exchanges SET reply='wrong' WHERE id='one'`);
    if (mode === 'complete') assert.deepEqual(chat.turns(ask).map(x => x.reply), ['Pick May.', 'Which month?']);
    else assert.throws(() => chat.turns(ask), /Discussion/);
    db.close();
  }
});

test('M8 history: selected A to B to A preserves ordered turns without a prompt', async ctx => {
  const { t, submit: route, prompts, state } = await routing(months, recommendation);
  state.intent = 'discuss';
  ctx.after(t.close);
  const { generation } = await t.service.read();
  const profile = JSON.stringify([scope.ownerId, scope.helperId, scope.base, generation]);
  const db = new Database(path.join(t.dir, 'history.sqlite'));
  ctx.after(() => db.close());
  db.prepare('ATTACH DATABASE ? AS knowledge').run(path.join(t.dir, 'cue/cue-record-v1.sqlite'));
  const ask = 'ask-pricing';
  const calls: { who: string; history: { text: string; reply: string }[] }[] = [];
  const open = (who: string, session = new AbortController(), owner = profile) => new Discussions(db, JSON.stringify([owner, who]), async input => {
    calls.push({ who, history: JSON.parse(input).history });
    return `reply ${who}`;
  }, owner, true, session.signal);
  const submit = (chat: Discussions, text: string) => route({ text, id: crypto.randomUUID() }, chat);
  const a = open('codex:A');
  a.record({ ask: 'ask-copy', id: 'other', kind: 'clarify', text: 'other secret', reply: 'Which?' });
  await submit(a, 'apricot');
  a.record({ ask, id: 'clarification', kind: 'clarify', text: 'that one', reply: 'Which?' });
  const b = open('claude:B');
  const token = b.permission(ask).token;
  for (const foreign of [['other', scope.helperId, scope.base, generation], [scope.ownerId, 'different', scope.base, generation], [scope.ownerId, scope.helperId, '/', 'other']]) {
    const chat = open('claude:B', undefined, JSON.stringify(foreign));
    assert.throws(() => chat.permission(ask, { token, allow: false }));
    await assert.rejects(submit(chat, 'blocked'));
  }
  for (const chat of [open('claude:C'), open('claude:B')]) assert.throws(() => chat.permission(ask, { token, allow: false }));
  assert.throws(() => b.permission('ask-copy', { token, allow: false }));
  const abandoned = new AbortController();
  const unselected = open('claude:C', abandoned);
  abandoned.abort();
  assert.throws(() => unselected.forRouting(ask));
  await assert.rejects(unselected.discuss({ ask, id: 'direct', text: 'other', question: months }, async () => true));
  assert.equal(calls.length, 1);
  assert.equal(prompts.length, 1);
  assert.deepEqual(b.forRouting(ask).map(t => t.text), ['apricot','that one']);
  await submit(b, 'blueberry');
  assert.deepEqual(calls[1].history.map(t => t.reply), ['reply codex:A', 'Which?']);
  const stop = b.disclosureSignal(ask);
  b.permission(ask, { token, allow: false });
  assert.ok(stop.aborted);
  assert.throws(() => b.permission(ask, { token, allow: true }));
  assert.throws(() => b.forRouting(ask));
  await assert.rejects(submit(b, 'revoked'));
  const back = open('codex:A');
  await submit(back, 'return');
  assert.equal(prompts.length, 3);
  assert.deepEqual(prompts.map(p => JSON.parse(p.split('\n').at(-1)!).turns.map((t: { text: string }) => t.text)),
    [[], ['apricot', 'that one'], ['apricot', 'that one', 'blueberry']]);
  assert.deepEqual(calls.map(c => c.who), ['codex:A','claude:B','codex:A']);
  assert.deepEqual(calls[2].history.map(t => t.text), ['apricot','that one','blueberry']);
  assert.deepEqual(back.forRouting(ask).map(t => t.reply), ['reply codex:A','Which?','reply claude:B','reply codex:A']);
  assert.deepEqual(open('codex:A').forRouting(ask), back.forRouting(ask));
  assert.doesNotMatch(JSON.stringify([calls, prompts]), /other secret/);
  const cancel = back.permission(ask);
  state.after = () => back.permission(ask, { token: cancel.token, allow: false });
  await assert.rejects(submit(back, 'revoke before reply'));
  assert.equal(calls.length, 3);
  assert.deepEqual(t.attempts, []);
});

for (const [summary, advice, basis, send] of [
  [recommendation, true, 'worker', false], [recommendation, false, 'worker', true],
  ['Puck suggests: April.', false, 'worker', false], [recommendation, true, 'message', false],
  ['Work recommends: June.', false, 'worker', false], ['Puck suggests: May.\nWork recommends: April.', false, 'worker', false],
] as const) test(`M8 provenance ${summary} advice=${advice} basis=${basis}`, async ctx => {
  const { t, state, submit } = await routing(months, summary);
  ctx.after(t.close);
  if (advice) {
    state.intent = 'discuss';
    assert.equal((await submit({ text: 'What do you recommend?', id: `${D1}a` })).intent, 'discuss');
  }
  state.intent = 'answer'; state.basis = basis;
  const result = await submit({ text: assent });
  assert.equal(result.intent, send ? 'answer' : 'clarify');
  assert.deepEqual(t.texts('T-price'), send ? [assent] : []);
  assert.deepEqual(t.texts('T-copy'), []);
});

test('M8: a summary cannot invent worker advice or change option order', async ctx => {
  const { t, state, submit, work } = await routing('April or May?', recommendation);
  ctx.after(t.close);
  work.workerText = 'May or April?\nI recommend May.';
  state.basis = 'worker';
  assert.equal((await submit({ text: assent })).intent, 'clarify');
  state.basis = 'message';
  assert.equal((await submit({ id: `${D1}b`, text: 'The first one' })).intent, 'clarify');
  assert.deepEqual(t.attempts, []);
});

test('M8: a refused sensitive draft cannot leak on a later question', async ctx => {
  const { t, state, submit, prompts, discussions } = await routing(months, recommendation);
  ctx.after(t.close);
  assert.equal((await submit({ text: 'My password is violet' })).intent, 'clarify');
  state.intent = 'discuss';
  await submit({ id: `${D1}b`, text: 'Which is better?' });
  assert.doesNotMatch(JSON.stringify([prompts, discussions]), /violet/);
});

test('M8: full scoped recall, summary evidence and exact worker question', async ctx => {
  const { t, state, submit, chat, prompts, discussions } = await routing(months, recommendation);
  ctx.after(t.close);
  await chat().discuss({ ask: 'ask-copy', question: 'Copy?', text: 'blueberry', id: 'other' }, async () => true);
  state.intent = 'discuss';
  for (const text of ['Remember saffron', 'What risk did you mention?', 'How many rows were dropped?', 'Why?', 'What else?', 'And then?']) {
    assert.equal((await submit({ text, id: crypto.randomUUID() })).intent, 'discuss');
  }
  for (const data of [prompts.at(-1)!, discussions.at(-1)!]) {
    assert.match(data, /Dropped 17 rows/); assert.match(data, /Finch: apricot/); assert.match(data, /saffron/);
    assert.doesNotMatch(data, /blueberry/);
  }
  const input = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!);
  assert.equal(input.question, months);
  assert.deepEqual(input.options, ['May', 'April']); assert.deepEqual(input.screen, ['April', 'May']);
  assert.equal(input.recommendation.by, 'work');
  state.intent = 'ask-worker';
  const text = '  Which rows did you remove?\n';
  assert.equal((await submit({ text })).intent, 'ask-worker');
  assert.deepEqual(t.texts('T-price'), [text]);
  assert.deepEqual(chat().turns('ask-pricing').map(r => r.kind), [...Array(6).fill('discuss'), 'ask-worker']);
  assert.equal(chat().turns('ask-pricing').at(-1)?.reply, 'received');
});

test('M8: a specific clarification survives reopen, no second question or implicit forwarding', async ctx => {
  const { t, submit, state, reopen, prompts, chat } = await routing(months, recommendation);
  ctx.after(t.close);
  state.intent = 'discuss'; await submit({ text: 'Which is better?', id: `${D1}a` });
  state.intent = 'answer';
  const first = await submit({ text: 'ok, do that then', id: `${D1}b` });
  assert.match(first.reply, /May.*April.*\?|April.*May.*\?/);
  reopen();
  assert.equal((await chat().view('ask-pricing')).at(-1)?.reply, first.reply);
  const next = await submit({ text: 'pass it on', id: `${D1}c` });
  assert.ok(prompts.at(-1)?.includes(first.reply));
  assert.equal(next.reply, 'Nothing sent. Type your choice in your own words.');
  assert.deepEqual(t.attempts, []);
  assert.equal((await submit({ text: 'April' })).intent, 'answer');
  assert.deepEqual(t.texts('T-price'), ['April']);
});

for (const question of [months, 'April or May?']) test(`M8 ordinal: ${question}`, async ctx => {
  const { t, submit } = await routing(question, recommendation);
  ctx.after(t.close);
  const text = 'the first one';
  assert.equal((await submit({ text })).intent, question === months ? 'clarify' : 'answer');
  assert.deepEqual(t.texts('T-price'), question === months ? [] : [text]);
});

for (const phase of ['after', 'claim'] as const) test(`M8 conversation changes at ${phase}`, async ctx => {
  const { t, state, chat, submit } = await routing(months, recommendation);
  ctx.after(t.close);
  state[phase] = () => {
    state[phase] = () => {};
    chat().record({ ask: 'ask-pricing', id: 'other-tab', kind: 'clarify', text: 'ok', reply: 'Which?' });
  };
  await assert.rejects(submit({ text: 'April' }), /Nothing sent/);
  t.restart(); await t.settle(); assert.deepEqual(t.attempts, []);
});

for (const intent of ['ask-worker', 'answer']) test(`M8: a dialog after claim leaves ${intent} unconfirmed`, async ctx => {
  const { t, state, submit, chat } = await routing(months, recommendation);
  ctx.after(t.close);
  state.intent = intent;
  state.claim = () => { throw Object.assign(Error('Dialog changed'), { code: 'CHECK_DIALOG' }); };
  const text = intent === 'answer' ? 'April' : 'Which rows did you remove?';
  const result = await submit({ text });
  assert.equal(result.view.directions[0].legs[0].state, 'unconfirmed');
  assert.equal(chat().turns('ask-pricing')[0].reply, 'unconfirmed');
  t.restart(); await t.settle();
  assert.deepEqual(t.attempts, []);
});

test('M8: a recorded routed direction is never available for legacy automatic dispatch', async ctx => {
  const { t, submit } = await routing();
  const change = t.service.change.bind(t.service);
  let atRecord: string | undefined;
  ctx.mock.method(t.service, 'change', async (...args: Parameters<typeof change>) => {
    const result = await change(...args);
    const journal = new CoordinatorJournal(path.join(t.dir, 'journal'), scope);
    try { atRecord = journal.get(`${D1}-1`)?.state; } finally { journal.close(); }
    return result;
  });
  try {
    await submit();
    assert.equal(atRecord, 'dispatching');
    assert.deepEqual(t.sends, ['T-price']);
  } finally { t.close(); }
});

test('M8: a failed record write cancels the claim before transport and rolls back intent', async () => {
  const { t, submit } = await routing();
  const db = new Database(path.join(t.dir, 'cue/cue-record-v1.sqlite'));
  try {
    const before = await t.service.read();
    db.exec(`CREATE TRIGGER reject_record BEFORE UPDATE ON cue_records BEGIN SELECT RAISE(ABORT, 'record full'); END`);
    await assert.rejects(submit(), /record full/);
    assert.deepEqual(await t.service.read(), before);
    assert.deepEqual(db.prepare('SELECT * FROM cue_intents').all(), []);
    t.restart();
    const journal = new CoordinatorJournal(path.join(t.dir, 'journal'), scope);
    try { assert.equal(journal.get(`${D1}-1`)?.state, 'cancelled'); } finally { journal.close(); }
    assert.deepEqual((await t.settle()).directions, []);
    assert.deepEqual(t.attempts, []);
  } finally { db.close(); t.close(); }
});

// Optional historical checks need the actual detached worktrees, not a copy of their schema.
if (process.env.M8_ROLLBACK) for (const rev of ['43d533d', 'f2e4386', 'c358960']) {
  const root = path.resolve('.amp/in/orb-backup', rev, 'server');
  async function reopen(dir: string, t: Awaited<ReturnType<typeof setup>>, version = root) {
    const { CueStore } = await import(`${version}/cue-store.ts`);
    const { CueService } = await import(`${version}/cue-service.ts`);
    const { CoordinatorOperations } = await import(`${version}/coordinator-operations.ts`);
    const { CoordinatorJournal } = await import(`${version}/coordinator-journal.ts`);
    const { CueDirections } = await import(`${version}/cue-direction.ts`);
    const store = new CueStore(path.join(dir, 'cue'), scope);
    const service = new CueService(store, { check() {}, source: async (s: any) => t.live.get(`${s.thread}/${s.message}`), visit: async () => false });
    const journal = new CoordinatorJournal(path.join(dir, 'journal'), scope);
    const ops = new CoordinatorOperations(journal, t.access, t.transport, { profile: 'cue-direction' });
    const directions = new CueDirections(service, { operations: () => ops });
    return { store, service, directions, journal, close() { ops.close(); service.close(); } };
  }

  for (const pending of [false, true]) test(`rollback ${rev}: migrate inline ${pending ? 'reserved' : 'received'} without replay`, async () => {
    const t = await setup();
    t.close();
    const writer = await reopen(t.dir, t, path.resolve('.amp/in/orb-backup/c358960/server'));
    const operation = `${D1}-1`, destination = 'T-price', text = 'Keep $249.';
    const before = writer.store.read();
    writer.journal.acknowledgeBoundary();
    const op = writer.journal.reserve({ id: operation, topic: operation, recipient: destination, text, source: { thread: destination, message: 'M-price' } });
    const saved = writer.store.change(before.revision, { kind: 'direction', direction: { id: D1, ask: 'ask-pricing', question: 'Change checkout?', text,
      legs: [{ operation, destination, text }], corrects: null, intent: 'answer' } });
    if (!pending) {
      writer.journal.claim(operation);
      writer.journal.recordReceipt(operation, destination, op.messageId);
    }
    writer.close();
    if (rev !== 'c358960') await assert.rejects(reopen(t.dir, t), { status: 503 });
    for (let i = 0; i < 2; i++) {
      const now = await reopen(t.dir, t, path.resolve('server'));
      try {
        if (pending) await now.directions.view(); else await now.directions.check();
        assert.deepEqual(now.store.read(), saved);
      } finally { now.close(); }
    }
    const old = await reopen(t.dir, t);
    try {
      await old.directions.check?.();
      assert.equal((await old.directions.view()).directions[0].legs[0].state, pending ? 'cancelled' : 'received');
      assert.equal(old.journal.get(operation).messageId, op.messageId);
      assert.deepEqual(t.attempts, []);
    } finally { old.close(); }
  });

  for (const intent of ['answer', 'ask-worker']) test(`rollback ${rev}: ${intent}, old edit and retry`, async () => {
    const { t, submit, state } = await routing();
    const text = intent === 'answer' ? 'Keep $249.' : 'Ask them what the annual fee covers.';
    state.intent = intent;
    const { generation, record } = await t.service.read();
    try { await submit({ text }); } finally { t.close(); }
    const old = await reopen(t.dir, t);
    try {
      const saved = old.store.read();
      assert.equal(saved.directions[0].text, text);
      await old.directions.check?.();
      assert.equal((await old.directions.view()).directions[0].legs[0].state, 'received');
      assert.equal(old.journal.get(`${D1}-1`).messageId, t.attempts[0]);
      old.store.change(saved.revision, { kind: 'resolve', id: 'ask-copy', outcome: 'Resolved on rollback' });
    } finally { old.close(); }
    const now = await reopen(t.dir, t, path.resolve('server'));
    const db = new Database(path.join(t.dir, 'chat.sqlite'));
    const chat = new Discussions(db, 'owner', async () => assert.fail());
    try {
      assert.equal(now.store.read().asks[1].outcome, 'Resolved on rollback');
      const retry = (id: string) => routeMessage({ generation, revision: record.revision, ask: 'ask-pricing', id, text },
        { owner: () => scope.ownerId, knowledge: now.service, work: async () => assert.fail() }, now.directions,
        { chat, signal: new AbortController().signal, generate: async () => assert.fail() });
      const result = await retry(D1);
      assert.equal(result.intent, intent);
      assert.equal(result.view.directions[0].legs[0].state, 'received');
      await assert.rejects(retry(`${D1}b`), /Already submitted/);
      assert.deepEqual(t.attempts, [now.journal.get(`${D1}-1`).messageId]);
      assert.deepEqual(chat.turns('ask-pricing'), [{ id: D1, kind: intent, text, reply: 'received' }]);
    } finally { db.close(); now.close(); }
  });

  test(`rollback ${rev}: interruption snapshots never send`, async ctx => {
    const { t, submit } = await routing();
    const snapshots = new Map<string, string>();
    // Copy synchronously between transactions, including the journal WAL.
    function capture(point: string) {
      const dir = `${t.dir}-${point}`;
      fs.cpSync(t.dir, dir, { recursive: true });
      snapshots.set(point, dir);
    }
    for (const method of ['reserve', 'claim'] as const) {
      const original = CoordinatorJournal.prototype[method];
      ctx.mock.method(CoordinatorJournal.prototype, method, function(this: CoordinatorJournal, ...args: any[]) {
        const result = Reflect.apply(original, this, args);
        capture(method);
        return result;
      });
    }
    const change = t.service.change.bind(t.service);
    ctx.mock.method(t.service, 'change', async (...args: Parameters<typeof change>) => {
      const result = await change(...args);
      capture('record');
      return result;
    });
    const send = t.transport.send;
    ctx.mock.method(t.transport, 'send', async (...args: Parameters<typeof send>) => {
      await send(...args);
      capture('send');
    });
    t.modes['T-price'] = 'late';
    try { await submit(); capture('unconfirmed'); } finally { t.close(); ctx.mock.restoreAll(); }
    assert.equal(snapshots.size, 5);
    for (const [point, dir] of snapshots) {
      // A naive field-only fix would make the pre-claim record dispatchable on rollback.
      if (point === 'record') {
        const db = new Database(path.join(dir, 'cue/cue-record-v1.sqlite'));
        db.exec(`UPDATE cue_records SET body = json_remove(body, '$.directions[0].intent') WHERE json_type(body, '$.directions[0].intent') IS NOT NULL`);
        db.close();
      }
      const old = await reopen(dir, t);
      try {
        await old.directions.view();
        await old.directions.check?.();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(t.attempts.length, 1, `old send after ${point}`);
        const leg = old.journal.get(`${D1}-1`);
        assert.equal(leg.state, point === 'reserve' ? 'reserved' : 'unconfirmed', point);
        assert.equal(old.store.read().directions.length, ['reserve', 'claim'].includes(point) ? 0 : 1, point);
      } finally { old.close(); }
    }
  });
}

test('M8: the route body cannot supply any destination, even alongside a valid request', async () => {
  const { t, submit, state } = await routing();
  try {
    for (const patch of [{ thread: 'T-copy' }, { destination: 'T-copy' }, { legs: [{ destination: 'T-price' }, { destination: 'T-copy' }] }])
      await assert.rejects(submit(patch));
    assert.equal(state.turns, 0);
    assert.deepEqual(t.attempts, []);
  } finally { t.close(); }
});

for (const stale of [true, false]) test(`M8: a throttled post-inference check revalidates without replay, stale=${stale}`, async ctx => {
  const { t, submit, state, work, access } = await routing();
  ctx.after(() => t.close());
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const paused = Promise.withResolvers<void>();
  state.after = () => ctx.mock.method(access, 'work', async () => {
    paused.resolve();
    throw Object.assign(Error('throttled'), { ampCode: 'rate-limit-exceeded' });
  }, { times: 1 });
  const result = submit({ text: 'Keep $249.' });
  await paused.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(t.texts('T-price'), []);
  if (stale) work.latest = 'M-new-user';
  ctx.mock.timers.tick(60_000);
  if (stale) await assert.rejects(result, { status: 409 });
  else assert.equal((await result).intent, 'answer');
  assert.deepEqual(t.texts('T-price'), stale ? [] : ['Keep $249.']);
  assert.equal(state.turns, 1);
});

test('M8: fail closed before disclosure, after generation and at claim, even on restart', async () => {
  for (const phase of ['before', 'after', 'claim'] as const) for (const key of ['latest', 'collaborator', 'resolved', 'closed', 'owner', 'account', 'agent', 'focus', 'revision', 'generation', 'pending', 'provisional', 'competing', 'restart', 'dialog', 'unknown']) {
    if (key === 'restart' && phase !== 'claim') continue;
    const { t, submit, state, work, agent, focus } = await routing();
    const change = () => {
      switch (key) {
        case 'latest': work.latest = 'M-new-reply'; break;
        case 'dialog': work.blocked = true; break;
        case 'unknown': Reflect.deleteProperty(work, 'blocked'); break;
        case 'collaborator': work.latest = 'M-new-user'; break;
        case 'closed': work.open = false; break;
        case 'owner': work.owner = 'other'; break;
        case 'account': state.owner = 'other'; break;
        case 'agent': agent.abort(); break;
        case 'focus': focus.abort(); break; // returning to the same ask cannot un-abort a turn
        case 'generation': state.generation = 'new'; break;
        case 'revision': state.revision++; break;
        case 'restart': t.restart(); break;
        case 'pending': case 'provisional': case 'competing': case 'resolved': state[key] = true;
      }
    };
    if (phase === 'before') change(); else state[phase] = change;
    try {
      await assert.rejects(submit(), `${phase} ${key}`);
      if (phase === 'before') assert.equal(state.turns, 0);
      else assert.equal(state.turns, 1, `${phase} ${key}`);
      t.restart(); await t.settle();
      assert.deepEqual(t.attempts, [], `${phase} ${key}`);
    } finally { t.close(); }
  }
});

for (const advice of [true, false]) {
  for (const text of ['Sounds good, go with your suggestion.', 'Yes, follow the recommendation.', 'Let’s go with what you advised.', 'Keep $249.']) {
    test(`M8 assent ${advice ? 'after advice' : 'without discussion'}: ${text}`, async () => {
      const { t, submit, state } = await routing();
      try {
        if (advice) {
          state.intent = 'discuss';
          assert.equal((await submit({ text: 'What should we do about checkout?', id: `${D1}a` })).intent, 'discuss');
        }
        state.intent = 'answer'; // Simulate an agent that confidently forwards ambiguous wording.
        const before = await t.service.read();
        const result = await submit({ text, id: `${D1}b` });
        if (text === 'Keep $249.') {
          assert.equal(result.intent, 'answer');
          assert.deepEqual(t.texts('T-price'), [text]);
        } else {
          assert.deepEqual({ intent: result.intent, sends: t.sends }, { intent: 'clarify', sends: [] });
          assert.match('reply' in result ? result.reply : '', /\?/);
          assert.deepEqual(await t.service.read(), before);
          assert.equal((await submit()).intent, 'answer');
        }
      } finally { t.close(); }
    });
  }
}

test('M8: discussion and clarification leave the decision open', async () => {
  const { t, submit, state } = await routing();
  try {
    state.intent = 'discuss';
    assert.equal((await submit({ text: 'What risks do you see?', id: `${D1}a` })).intent, 'discuss');
    state.intent = 'answer';
    assert.equal((await submit({ text: 'ok, do that then', id: `${D1}b` })).intent, 'clarify');
    assert.deepEqual(t.sends, []);
    assert.equal((await submit()).intent, 'answer');
    assert.deepEqual(t.texts('T-price'), ['  Keep $249.\n']);
  } finally { t.close(); }
});

test('M8: one user message across concurrent submissions, restart and response loss', async () => {
  const { t, submit, state } = await routing();
  try {
    state.intent = 'ask-worker';
    const text = 'Ask them what the annual fee covers.';
    const other = { text, id: `${D1}b` };
    const results = await Promise.allSettled([submit({ text }), submit(other)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const first = results[0].status === 'fulfilled' ? { text } : other;
    await t.settle(); t.restart();
    const retry = await submit(first);
    assert.equal(retry.intent, 'ask-worker');
    assert.equal(state.turns, 1);
    await assert.rejects(submit({ text, id: `${D1}c` }));
    await assert.rejects(submit({ revision: (await t.service.read()).record.revision, id: `${D1}d` }));
    assert.deepEqual(t.texts('T-price'), [text]);
    assert.deepEqual(t.sends, ['T-price']);
    assert.equal((await t.settle()).directions[0].legs[0].state, 'received');
  } finally { t.close(); }
});

test('M8: receipt wording cannot claim success before history confirms it', () => {
  for (const intent of ['answer', 'ask-worker'] as const) {
    for (const state of ['reserved', 'dispatching', 'unconfirmed', 'cancelled', 'missing'] as const)
      assert.equal(routeLabel(intent, state), '');
    assert.equal(routeLabel(intent, 'received'), intent === 'answer' ? 'Answered' : 'Asked Worker');
  }
});

test('M4: matching questions still have independent destinations', async () => {
  const t = await setup();
  try {
    const text = 'Use slate.';
    for (const id of ['pricing', 'copy']) {
      const r = await t.service.read();
      const ask = r.record.asks.find(a => a.subject === id)!;
      await t.service.change(r.generation, r.record.revision, { kind: 'ask', id: ask.id, subject: id, content: {
        question: 'Which tile?', summary: 'Choose a tile.', blocking: null, dueAt: null, sources: ask.sources,
      } });
      const updated = await t.service.read();
      await t.service.change(updated.generation, updated.record.revision, { kind: 'review', id: ask.id });
      assert.equal((await t.service.read()).record.asks.find(a => a.id === ask.id)?.question, 'Which tile?');
    }
    const request = { id: D1, ask: 'ask-pricing', text, corrects: null };
    const { legs } = await t.directions.plan({ ask: request.ask, text });
    for (const destination of ['T-copy', 'T-space', 'T-excluded']) {
      const redirect = { destination, text };
      for (const bad of [[redirect], [...legs, redirect]]) await assert.rejects(t.directions.send({ ...request, legs: bad }), (e: any) => e.status === 400);
    }
    assert.deepEqual(t.attempts, []);
    assert.deepEqual((await t.directions.view()).directions, []);
    await t.directions.send({ ...request, legs });
    await t.settle();
    assert.deepEqual(t.sends, ['T-price']);
    const second = await t.directions.plan({ ask: 'ask-copy', text });
    await t.directions.send({ ...request, id: 'd-copy-0000000000000002', ask: 'ask-copy', legs: second.legs });
    await t.settle();
    assert.deepEqual(t.sends, ['T-price', 'T-copy']);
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
