/** Real SQLite orchestration with isolated upstream effects, never a real account. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CoordinatorJournal, reservation, type Reservation } from '../server/coordinator-journal.ts';
import { CoordinatorOperations, type OperationAccess, type OperationTransport } from '../server/coordinator-operations.ts';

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
