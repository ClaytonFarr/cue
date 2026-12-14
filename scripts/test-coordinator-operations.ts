/** Real SQLite orchestration with isolated upstream effects, never a real account. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CoordinatorJournal, reservation, type Reservation } from '../server/coordinator-journal.ts';
import { CoordinatorOperations, cueMessageMatch, type OperationAccess, type OperationTransport } from '../server/coordinator-operations.ts';

const scope = {ownerId:'user_operationsA', kind:'personal' as const, helperId:'operations-helper', base:'/'};
const input = (recipient: string | null = 'T-original'): Reservation => ({id:crypto.randomUUID(), topic:crypto.randomUUID(), recipient, text:'Exclude private comments; preserve the 17 selected findings.', source:{thread:'T-source',message:'M-exact-source'}});
function setup() {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/operations-test-'));
  const journal = new CoordinatorJournal(dir, scope);
  let allowed = true, recipientAllowed = true, sourceAllowed = true, found = true;
  const effects: string[][] = [];
  const access: OperationAccess = {check() { if (!allowed) throw new Error('refused epoch'); }, recipient:async()=>recipientAllowed, source:async()=>sourceAllowed};
  const transport: OperationTransport = {create:async()=>{effects.push(['create']);return 'T-created';}, send:async(...args)=>{effects.push(['send',...args]);}, receipt:async()=>found};
  const operations = new CoordinatorOperations(journal, access, transport);
  return {dir,journal,operations,access,transport,effects, auth:(v:boolean)=>allowed=v, recipient:(v:boolean)=>recipientAllowed=v, source:(v:boolean)=>sourceAllowed=v, found:(v:boolean)=>found=v};
}

test('a lost CLI start warns across restart without a history target or permission to replay', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = setup();
  s.journal.acknowledgeBoundary();
  const start = () => {
    const id = `cli-${crypto.randomUUID()}-start`;
    return { id, topic: id, recipient: null, text: 'Start here', source: null };
  };
  const first = start();
  s.journal.reserve(first, Date.now(), undefined, true);
  assert.equal((await s.operations.dispatch(first.id)).state, 'reserved');
  assert(s.journal.claim(first.id));
  s.operations.close();
  const journal = new CoordinatorJournal(s.dir, scope);
  const ops = new CoordinatorOperations(journal, s.access, s.transport, { profile: 'cue-direction' });
  t.after(() => ops.close());
  t.mock.timers.tick(86_400_000);
  assert.deepEqual(ops.due(), []);
  const row = await ops.reconcile(first.id);
  assert.equal(row.state, 'unconfirmed');
  assert.equal(row.recipient, null);
  assert.equal(row.notice, 'pending');
  assert.equal(row.nextCheck, null);
  assert.equal(row.notSent, 0);
  assert.equal((await ops.dispatch(first.id)).state, 'unconfirmed');
  ops.dismiss(first.id);
  const next = start();
  journal.reserve(next, Date.now(), undefined, true);
  assert.equal(journal.claim(next.id), null);
  const other = input();
  journal.reserve(other);
  assert(journal.claim(other.id));
  assert(journal.recordReceipt(other.id, other.recipient!, journal.get(other.id)!.messageId));
  ops.close();
  const reopened = new CoordinatorJournal(s.dir, scope);
  assert.equal(reopened.get(first.id)?.notice, 'dismissed');
  assert.equal(reopened.claim(next.id), null);
  reopened.close();
  assert.deepEqual(s.effects, []);
});

test('a CLI claim without an ID cannot answer another decision, even after restart or payload expiry', () => {
  const s = setup();
  const now = Date.now();
  s.journal.acknowledgeBoundary();
  const thread = 'T-original';
  const text = '  Keep private comments excluded. ';
  const previous = 'M-source';
  const id = `cli-${crypto.randomUUID()}-message`;
  s.journal.reserve({ id, topic: id, recipient: thread, text, source: { thread, message: previous } }, now, undefined, true);
  assert(s.journal.claim(id, now));
  const start = `cli-${crypto.randomUUID()}-start`;
  s.journal.reserve({ id: start, topic: start, recipient: null, text: 'Start here', source: null }, now, undefined, true);
  assert(s.journal.claim(start, now));
  s.operations.close();
  const journal = new CoordinatorJournal(s.dir, scope);
  const ops = new CoordinatorOperations(journal, s.access, s.transport, { profile: 'cue-direction' });
  const word = { thread, message: 'M-actual', at: now, text, previous, first: false };
  const opening = { ...word, thread: 'T-unknown', first: true, previous: undefined, text: 'Start here' };
  const genuine = [{ ...word, thread: 'T-elsewhere' }, { ...word, text: 'Different answer' },
    { ...word, at: now - 61_000 }, { ...opening, first: false }];
  const candidates = [word, opening, ...genuine];
  for (const expired of [false, true]) {
    if (expired) journal.expire(now + 8 * 86_400_000);
    assert.deepEqual(ops.outsideAnswers(candidates), genuine);
    assert.equal(journal.get(id)?.state, 'unconfirmed');
    assert.equal(journal.get(start)?.recipient, null);
  }
  assert.deepEqual(s.effects, []);
  ops.close();
});

test('history proof requires exact ID, owner and unmodified words, not a relay or lookalike', () => {
  const m = { role: 'user', protocolMessageID: 'M-1', meta: { fromUserID: scope.ownerId }, content: [{ type: 'text', text: ' Yes.' }] };
  const matches = (message: unknown) => cueMessageMatch(message, scope.ownerId, 'M-1', ' Yes.') === 'present';
  assert(matches(m));
  for (const patch of [{ protocolMessageID: 'M-2' }, { role: 'assistant' }, { meta: {} }, { meta: { fromUserID: 'user_other' } },
    { meta: { ...m.meta, fromExecutorThreadID: 'T-child' } }, { meta: { ...m.meta, fromToolUseID: 'tool' } },
    { content: [{ type: 'text', text: 'Yes.' }] }, { content: [...m.content, ...m.content] }]) assert(!matches({ ...m, ...patch }));
});

test('an unattributed sighting reverses Not Sent after restart without authorizing a repeat', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const s = setup();
  const a = input();
  s.found(false);
  s.operations.acknowledge(s.journal.generation);
  const row = await s.operations.reserve(a);
  await s.operations.dispatch(a.id);
  s.journal.observe(a.id, 'absent', true, 0, 0);
  s.journal.observe(a.id, 'absent', true, 0, 0);
  assert.equal(s.journal.get(a.id)?.notSent, 1);
  s.operations.close();
  const journal = new CoordinatorJournal(s.dir, scope);
  const ops = new CoordinatorOperations(journal, s.access, s.transport, { profile: 'cue-direction' });
  try {
    t.mock.timers.setTime(start + 720000);
    s.transport.absence = async () => 'unattributed';
    assert.equal(await ops.settle(a.id, a.text, true), 'too-soon');
    const seen = journal.get(a.id)!;
    assert.equal(seen.state, 'unconfirmed');
    assert.equal(seen.notSent, 0);
    assert.equal(seen.queued, 0);
    assert.equal(seen.absentAt, null);
    assert.equal(seen.notice, 'pending');
    t.mock.timers.setTime(start + 840000);
    s.transport.absence = async () => 'absent';
    assert.equal(await ops.settle(a.id, a.text, true), 'too-soon');
    assert.equal(journal.get(a.id)?.absentAt, null);
    await ops.dispatch(a.id);
    assert.deepEqual(s.effects, [['send', a.recipient, row.messageId, a.text]]);
    s.transport.absence = async () => 'present';
    assert.equal(await ops.settle(a.id, a.text, true), 'received');
  } finally { ops.close(); }
});

test('automatic looks at 5s and 20s, movement, incomplete reads and two recent absences survive restart', async t => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const s = setup();
  let ops = new CoordinatorOperations(s.journal, s.access, s.transport, { profile: 'cue-direction' });
  try {
    const a = input();
    ops.acknowledge(s.journal.generation);
    const row = await ops.reserve(a);
    s.found(false);
    let result: 'queued' | 'absent' | 'present' | 'failed' = 'absent';
    const looks: number[] = [];
    s.transport.absence = async (recipient, id, text) => {
      assert.deepEqual([recipient, id, text], [a.recipient, row.messageId, a.text]);
      looks.push(Date.now() - start);
      if (result === 'failed') throw new Error('partial queue');
      return result;
    };
    await ops.dispatch(a.id);
    const tick = async (ms: number) => {
      t.mock.timers.setTime(start + ms);
      for (const item of ops.due()) await Promise.all([ops.settle(item.id, a.text, true), ops.settle(item.id, a.text, true)]);
      return (await ops.discover()).operations[0];
    };
    await tick(4999); await tick(5000); await tick(19999); await tick(20000);
    assert.deepEqual(looks, [5000, 20000]);
    result = 'failed';
    await assert.rejects(tick(600000), /partial queue/);
    const failed = await tick(600001);
    assert.equal(failed.absentAt, null);
    assert.equal(failed.notice, 'pending');
    ops.dismiss(a.id);
    result = 'absent';
    assert.equal((await tick(720000)).notSent, 0);
    result = 'queued';
    assert.equal((await tick(840000)).absentAt, null);
    result = 'absent';
    await tick(1439999);
    assert.equal(looks.at(-1), 840000);
    assert.equal((await tick(1440000)).notSent, 0);
    ops.close();
    ops = new CoordinatorOperations(new CoordinatorJournal(s.dir, scope), s.access, s.transport, { profile: 'cue-direction' });
    const late = await tick(3240001);
    assert.equal(late.notSent, 0, 'older than 30 minutes is not a pair');
    ops.close();
    ops = new CoordinatorOperations(new CoordinatorJournal(s.dir, scope), s.access, s.transport, { profile: 'cue-direction' });
    assert.equal((await tick(3360000)).notSent, 0);
    const final = await tick(3360001);
    assert.equal(final.notSent, 1);
    assert.equal(final.notice, 'dismissed');
    result = 'present';
    assert.equal(ops.due(a.recipient!).length, 1);
    assert.equal(await ops.settle(a.id, a.text, true), 'received');
    assert.equal(ops.due(a.recipient!).length, 0);
    assert.equal((await ops.dispatch(a.id)).state, 'received');
    assert.equal(s.effects.length, 1);
  } finally { ops.close(); }
});

test('reservation discovery requires current authority and cannot import caller scope or mutable payloads', async () => {
  const s=setup();
  try {
    const original=input();
    for (const value of [null, [], {...original,ownerId:'user_forged'}, {...original,attachments:[]}, {...original,source:{...original.source,body:'private'}}, {...original,text:'é'.repeat(65537)}]) assert.throws(()=>reservation(value));
    const row=await s.operations.reserve(original);
    assert.equal((await s.operations.discover()).dispatchEnabled,false);assert.equal(s.effects.length,0);
    s.source(false);await assert.rejects(s.operations.discover(),/unavailable/);await assert.rejects(s.operations.reserve(original),/unavailable/);
    s.source(true);s.recipient(false);await assert.rejects(s.operations.discover(),/unavailable/);await assert.rejects(s.operations.dispatch(row.id),/unavailable/);assert.equal(s.effects.length,0);
    s.recipient(true);s.auth(false);await assert.rejects(s.operations.discover(),/refused epoch/);
    const other=new CoordinatorJournal(s.dir,{...scope,ownerId:'user_operationsB'});assert.deepEqual(other.list(),[]);other.close();
  } finally {s.operations.close();}
});

test('concurrent dispatch uses one immutable actor ID; cancellation and duplicate intent never cross the effect boundary', async () => {
  const s=setup();
  try {
    const a=input();await s.operations.reserve(a);
    assert.throws(()=>s.operations.acknowledge('old-generation'));
    s.operations.acknowledge(s.journal.generation);
    let release!:()=>void, started!:()=>void;
    const held=new Promise<void>(r=>release=r), began=new Promise<void>(r=>started=r);
    const send=s.transport.send;
    s.transport.send=async(...args)=>{await send(...args);started();await held;};
    const pending=Promise.all(Array.from({length:8},()=>s.operations.dispatch(a.id)));
    await began;
    assert.equal((await s.operations.cancel(a.id)).state,'dispatching','late cancellation cannot revoke an attempted effect');
    release();const rows=await pending;s.transport.send=send;
    assert(rows.every(r=>r.state==='received'));assert.equal(new Set(rows.map(r=>r.messageId)).size,1);assert.deepEqual(s.effects,[['send','T-original',rows[0].messageId,a.text]]);
    await s.operations.dispatch(a.id);assert.equal(s.effects.length,1);
    const cancelled=input('T-cancelled');await s.operations.reserve(cancelled);await s.operations.cancel(cancelled.id);assert.equal((await s.operations.dispatch(cancelled.id)).state,'cancelled');assert.equal(s.effects.length,1);
    const first=input(null), second={...input(null),topic:first.topic};await s.operations.reserve(first);await s.operations.reserve(second);
    await s.operations.dispatch(first.id);await s.operations.dispatch(second.id);
    assert.equal(s.effects.filter(e=>e[0]==='create').length,1);assert.equal(s.journal.get(second.id)!.recipient,'T-created');
    s.recipient(false);const third={...input(null),topic:first.topic};
    await assert.rejects(s.operations.reserve(third),/unavailable/);assert.equal(s.journal.get(third.id),null,'a topic binding must be authorized before reserving under its derived recipient');
  } finally {s.operations.close();}
});

test('dropped send response and absent receipts remain uncertain across restart; exact reconciliation never sends', async () => {
  const s=setup();let restarted:CoordinatorOperations | undefined;
  try {
    const a=input();const row=await s.operations.reserve(a);s.operations.acknowledge(s.journal.generation);
    s.transport.send=async (...args)=>{s.effects.push(['send',...args]);throw new Error('response lost after acceptance');};s.found(false);
    assert.equal((await s.operations.dispatch(a.id)).state,'unconfirmed');s.operations.close();
    const j=new CoordinatorJournal(s.dir,scope);restarted=new CoordinatorOperations(j,s.access,s.transport);
    assert.equal((await restarted.discover()).operations[0].messageId,row.messageId);
    assert.equal((await restarted.dispatch(a.id)).state,'unconfirmed');assert.equal((await restarted.reconcile(a.id)).state,'unconfirmed');assert.equal(s.effects.length,1);
    s.found(true);assert.equal((await restarted.reconcile(a.id)).state,'received');assert.equal(s.effects.length,1);
  } finally {restarted?.close();s.operations.close();}
});

test('unknown creation and seven-day expiry retain safety; new acknowledgments cannot authorize replay', async () => {
  const s=setup();
  try {
    s.operations.acknowledge(s.journal.generation);
    const a=input(null);await s.operations.reserve(a);
    s.transport.create=async()=>{s.effects.push(['create']);throw new Error('created but response lost');};
    assert.equal((await s.operations.dispatch(a.id)).state,'unconfirmed');
    const b=input(null);await s.operations.reserve(b);assert.equal((await s.operations.dispatch(b.id)).state,'reserved');
    s.journal.expire(Date.now()+7*86400000+1);
    assert.equal((await s.operations.discover()).operations.find(o=>o.id===a.id)!.payload,null);
    s.operations.acknowledge(s.journal.generation);await s.operations.reconcile(a.id);await s.operations.dispatch(a.id);assert.equal(s.effects.length,1);
    const c=input('T-unrelated');await s.operations.reserve(c);assert.equal((await s.operations.dispatch(c.id)).state,'received');assert.equal(s.effects.filter(e=>e[0]==='send').length,1);
  } finally {s.operations.close();}
});

test('revocation after an effect rejects late results and leaves uncertainty, not permission to repeat', async () => {
  const s=setup();
  try {
    const a=input();await s.operations.reserve(a);s.operations.acknowledge(s.journal.generation);
    s.transport.send=async (...args)=>{s.effects.push(['send',...args]);s.auth(false);};
    await assert.rejects(s.operations.dispatch(a.id),/refused epoch/);assert.equal(s.journal.get(a.id)!.state,'unconfirmed');
    s.auth(true);await s.operations.dispatch(a.id);assert.equal(s.effects.length,1);
  } finally {s.operations.close();}
});
