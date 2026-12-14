/** Real SQLite, isolated directories and workers. No Amp account, sockets or effects. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { CoordinatorJournal, type JournalScope, type Reservation } from '../server/coordinator-journal.ts';

const scope: JournalScope = { ownerId:'user_testA', kind:'personal', helperId:'helper-a', base:'/' };
const directory = () => fs.mkdtempSync(path.resolve('.amp/in/orb-backup/journal-test-'));
const input = (recipient: string | null = 'T-original', topic = crypto.randomUUID()): Reservation => ({ id:crypto.randomUUID(), topic, recipient, text:'Keep private comments excluded.', source:{thread:'T-evidence',message:'M-source-1'} });
const week = 7 * 24 * 60 * 60 * 1000;

if (process.argv[2] === '--crash-journal') {
  process.on('message', (data: any) => {
    let j: CoordinatorJournal;
    try { j=new CoordinatorJournal(data.directory,scope); }
    catch { process.send!({blocked:true}); return; }
    const row=j.reserve(data.input);
    if(data.stage!=='reserved') j.claim(row.id);
    if(['bound','received'].includes(data.stage)) j.bindRecipient(row.id,'T-created-before-crash');
    if(data.stage==='received') j.recordReceipt(row.id,'T-created-before-crash',row.messageId);
    process.send!(j.get(row.id));
    // The parent kills this process without a database close, not a graceful simulated restart.
  });
  process.send!('ready');
} else if (!isMainThread) {
  try {
    const j = new CoordinatorJournal(workerData.directory,scope);
    parentPort!.postMessage({blocked:false});j.close();
  } catch { parentPort!.postMessage({blocked:true}); }
} else {
  test('CLI start binds its destination and returned opening ID in one transaction', () => {
    const dir = directory(), j = new CoordinatorJournal(dir, scope);
    const start = { ...input(null), id: `cli-${crypto.randomUUID()}-start` };
    j.acknowledgeBoundary();
    j.reserve(start, Date.now(), undefined, true);
    assert(j.claim(start.id));
    assert.throws(() => j.bindRecipient(start.id, 'T-new', 'bad'), /conflict/);
    assert.equal(j.get(start.id)?.recipient, null);
    assert.equal(j.topicRecipient(start.topic), null);
    j.bindRecipient(start.id, 'T-new', 'M-first');
    j.close();
    const recovered = new CoordinatorJournal(dir, scope);
    assert.equal(recovered.get(start.id)?.messageId, 'M-first');
    assert.equal(recovered.get(start.id)?.recipient, 'T-new');
    assert.equal(recovered.get(start.id)?.notice, null);
    assert.equal(recovered.claim(start.id), null);
    recovered.close();
  });

  test('reopening backfills a lost CLI start warning after expiry, only for its account', () => {
    const dir = directory(), j = new CoordinatorJournal(dir, scope);
    const id = `cli-${crypto.randomUUID()}-start`;
    j.acknowledgeBoundary();
    j.reserve({ id, topic: id, recipient: null, text: 'Start', source: null }, Date.now(), undefined, true);
    assert(j.claim(id));
    j.expire(Date.now() + week);
    j.close();
    // Simulate an older helper that already changed dispatching to unconfirmed.
    const db = new Database(path.join(dir, 'coordinator-operations-v1.sqlite'));
    db.prepare("UPDATE operations SET state = 'unconfirmed' WHERE id = ?").run(id);
    db.close();
    const other = new CoordinatorJournal(dir, { ...scope, ownerId: 'user_testB' });
    assert.equal(other.get(id), null);
    other.close();
    const recovered = new CoordinatorJournal(dir, scope);
    assert.equal(recovered.get(id)?.payload, null);
    assert.equal(recovered.get(id)?.notice, 'pending');
    assert.equal(recovered.claim(id), null);
    recovered.close();
  });

  test('a CLI sighting without an author holds that destination until a receipt, even after dismissal', () => {
    const j = new CoordinatorJournal(directory(), scope);
    const first = { ...input(), id: `cli-${crypto.randomUUID()}-message` };
    const next = input(), other = input('T-other');
    const now = Date.now();
    j.acknowledgeBoundary();
    j.reserve(first, now, undefined, true);
    assert(j.claim(first.id, now));
    j.bindCliMessage(first.id, 'T-original', 'M-cli');
    j.unconfirmed(first.id, now);
    j.observe(first.id, 'unattributed', true, 600000, 120000, now + 700000);
    j.dismiss(first.id);
    j.reserve(next); j.reserve(other);
    assert.equal(j.claim(next.id), null);
    assert(j.claim(other.id));
    assert(j.recordReceipt(first.id, 'T-original', 'M-cli'));
    assert(j.claim(next.id));
    assert.equal(j.claim(first.id), null);
    j.close();
  });

  test('durable reservations preserve immutable identity, scope and seven-day safety tombstones', () => {
    const dir = directory();
    const j = new CoordinatorJournal(dir,scope);
    const now = Date.now();
    const a = input();
    const first = j.reserve(a,now);
    assert.equal(j.boundaryAcknowledged,false);
    assert.throws(()=>j.claim(a.id,now),/storage is unavailable/);
    assert.deepEqual(j.reserve({...a},now+500),first,'same intent returns original actor ID and timestamps');
    for (const change of [{text:a.text+' changed'}, {recipient:'T-other'}, {topic:crypto.randomUUID()}, {source:{thread:'T-evidence',message:'M-source-2'}}]) assert.throws(()=>j.reserve({...a,...change},now),/conflicts/);
    assert.throws(()=>j.reserve({...a,ownerId:'user_supplied'} as Reservation),/conflicts/);
    for (const different of [{ownerId:'user_testB'}, {helperId:'helper-b'}, {base:'/preview/x/'}]) {
      const other = new CoordinatorJournal(dir,{...scope,...different});
      assert.equal(other.get(a.id),null);assert.deepEqual(other.list(),[]);assert.equal(other.boundaryAcknowledged,false);other.close();
    }
    j.acknowledgeBoundary();
    assert.equal(j.claim(a.id,now)?.messageId,first.messageId);
    assert.equal(j.cancel(a.id),false,'a late cancellation cannot cross the effect boundary');
    assert.equal(j.unconfirmed(a.id),true);
    assert.equal(j.expire(now+week-1),0);
    assert.equal(j.get(a.id)?.payload,first.payload);
    assert.equal(j.expire(now+week),1);
    const expired = j.get(a.id)!;
    assert.equal(expired.payload,null);assert.equal(expired.hash,first.hash);assert.equal(expired.state,'unconfirmed');
    assert.equal(j.claim(a.id,now+week),null);
    assert.equal(j.reserve(a).payload,null,'same ID does not resurrect expired text');
    const second=input('T-original');j.reserve(second,now+week);assert(j.claim(second.id,now+week),'uncertainty does not block an unrelated intent to the same recipient');
    const unrelated=input('T-unrelated');j.reserve(unrelated,now+week);assert(j.claim(unrelated.id,now+week),'unrelated work is not replay of uncertainty');
    for(const file of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir,file)).mode & 0o777,0o600);
    assert.equal(fs.statSync(dir).mode & 0o777,0o700);
    j.close();
    const reopened = new CoordinatorJournal(dir,scope);
    assert.equal(reopened.boundaryAcknowledged,true);assert.equal(reopened.get(a.id)?.messageId,first.messageId);assert.equal(reopened.get(a.id)?.payload,null);reopened.close();
  });

  test('atomic claims require a received predecessor at this destination, not just a terminated operation', () => {
    const dir = directory();
    const j = new CoordinatorJournal(dir, scope);
    try {
      j.acknowledgeBoundary();
      const first = input(), fix = input(), wrong = input('T-other');
      const binding = { ask: 'price', evidence: 'hash', predecessor: first.id, questionOnly: false };
      j.reserve(first);
      j.reserve(fix, Date.now(), binding);
      j.reserve(wrong, Date.now(), binding);
      assert.throws(() => j.reserve(fix), /conflicts/);
      assert.equal(j.claim(fix.id), null);
      const original = j.claim(first.id)!;
      assert.equal(j.claim(fix.id), null);
      j.unconfirmed(first.id);
      j.observe(first.id, 'absent', true, 0, 0);
      j.observe(first.id, 'absent', true, 0, 0);
      assert.equal(j.get(first.id)?.notSent, 1);
      assert.equal(j.claim(fix.id), null);
      j.recordReceipt(first.id, first.recipient!, original.messageId);
      assert.equal(j.claim(wrong.id), null);
      assert(j.claim(fix.id));
      assert.equal(j.claim(fix.id), null);
    } finally { j.close(); }
  });

  for (const version of [1, 2]) test(`upgrade a populated v${version} journal atomically, preserving generation, claim identity and proof`, t => {
    const dir = directory(), dbPath = path.join(dir, 'coordinator-operations-v1.sqlite');
    const initial = new CoordinatorJournal(dir, scope);
    initial.acknowledgeBoundary();
    const first = initial.reserve(input()), second = initial.reserve(input());
    initial.claim(first.id); initial.claim(second.id);
    initial.recordReceipt(first.id, first.recipient!, first.messageId);
    initial.close();
    // Reconstruct the previous on-disk schema on this throwaway copy, not a live store.
    const db = new Database(dbPath);
    const added = version === 1 ? ['sentAt', 'nextCheck', 'absentAt', 'notice', 'notSent', 'queued', 'unattributed'] : ['unattributed'];
    for (const column of added) db.exec(`ALTER TABLE operations DROP COLUMN ${column}`);
    db.exec(`UPDATE identity SET schema=${version}; CREATE TRIGGER interrupt BEFORE UPDATE ON identity BEGIN SELECT RAISE(ABORT,'interrupt'); END`);
    db.close();
    t.after(() => { delete process.env.CUE_UPGRADE_JOURNAL; });
    process.env.CUE_UPGRADE_JOURNAL = initial.generation;
    assert.throws(() => new CoordinatorJournal(dir, scope), /storage is unavailable/);
    const failed = new Database(dbPath);
    assert.equal(failed.prepare('SELECT schema FROM identity').pluck().get(), version);
    for (const column of added) assert.throws(() => failed.prepare(`SELECT ${column} FROM operations`), /no such column/);
    failed.exec('DROP TRIGGER interrupt'); failed.close();
    delete process.env.CUE_UPGRADE_JOURNAL;
    assert.throws(() => new CoordinatorJournal(dir, scope), /storage is unavailable/);
    process.env.CUE_UPGRADE_JOURNAL = crypto.randomUUID();
    assert.throws(() => new CoordinatorJournal(dir, scope), /storage is unavailable/);
    process.env.CUE_UPGRADE_JOURNAL = initial.generation;
    const upgraded = new CoordinatorJournal(dir, scope);
    try {
      assert.equal(upgraded.generation, initial.generation);
      assert.equal(upgraded.get(first.id)?.state, 'received');
      assert.equal(upgraded.get(second.id)?.messageId, second.messageId);
      assert.equal(upgraded.get(second.id)?.state, 'unconfirmed');
      assert.equal(upgraded.get(second.id)?.unattributed, 0);
      assert.equal(upgraded.claim(second.id), null);
      assert.deepEqual(upgraded.due(undefined, Date.now() + 5000).map(o => o.id), [second.id]);
    } finally { upgraded.close(); }
  });

  test('concurrent reservations/claims and cancellation have one durable winner', async () => {
    const dir=directory();const j=new CoordinatorJournal(dir,scope);j.acknowledgeBoundary();
    for (const actions of [Array(8).fill('claim'), ['claim','cancel']]) {
      const request=input(`T-race-${crypto.randomUUID()}`);
      // Concurrent requests enter one helper event loop. Foreign helper contexts are refused below.
      const rows=await Promise.all(actions.map(action=>Promise.resolve().then(()=>{
        const connection=new CoordinatorJournal(dir,scope);
        try {
          const row=connection.reserve(request);
          return {won:action==='cancel'?connection.cancel(row.id):Boolean(connection.claim(row.id)),messageId:row.messageId};
        } finally {connection.close();}
      })));
      assert.equal(rows.filter(r=>r.won).length,1);
      assert.equal(new Set(rows.map(r=>r.messageId)).size,1);
      assert.equal(j.list().filter(r=>r.id===request.id).length,1);
      assert(['dispatching','cancelled'].includes(j.get(request.id)!.state));
    }
    j.close();
  });

  test('fresh topics bind once, cancellation is safe, and unknown creation survives restart/expiry', () => {
    const dir=directory();let j=new CoordinatorJournal(dir,scope);j.acknowledgeBoundary();
    const topic=crypto.randomUUID();const a=input(null,topic), b=input(null,topic);
    j.reserve(a);j.reserve(b);assert.equal(j.claim(b.id),null,'second message cannot create another conversation');
    assert.equal(j.cancel(a.id),true);assert(j.claim(b.id),'known-unsent cancellation releases the topic creation claim');
    assert.throws(()=>j.bindRecipient(a.id,'T-wrong'),/conflicts/);
    j.bindRecipient(b.id,'T-created');assert.throws(()=>j.bindRecipient(b.id,'T-rebound'),/conflicts/);
    const mid=j.get(b.id)!.messageId;
    assert.throws(()=>j.recordReceipt(b.id,'T-created','M-not-the-operation'),/conflicts/);
    assert(j.recordReceipt(b.id,'T-created',mid));
    const c=input(null,topic);j.reserve(c);assert.equal(j.claim(c.id)?.recipient,'T-created');j.recordReceipt(c.id,'T-created',j.get(c.id)!.messageId);
    const unknown=input(null);j.reserve(unknown);j.claim(unknown.id);const generation=j.generation;j.close();
    j=new CoordinatorJournal(dir,scope);assert.equal(j.generation,generation);
    assert.equal(j.get(unknown.id)?.state,'unconfirmed');assert.equal(j.claim(unknown.id),null);
    const other=input(null);j.reserve(other);assert.equal(j.claim(other.id),null,'unknown recipient blocks another creation in the context');
    j.expire(Date.now()+week+1);j.acknowledgeBoundary();assert.equal(j.get(unknown.id)?.state,'unconfirmed');
    const future=input(null);j.reserve(future,Date.now()+week+1);assert.equal(j.claim(future.id,Date.now()+week+1),null,'expiry/acknowledgment never clears an unknown creation');
    j.close();
  });

  test('interrupted known-recipient effects never replay; exact reconciliation is explicit', () => {
    const dir=directory();let j=new CoordinatorJournal(dir,scope);j.acknowledgeBoundary();
    const a=input();const row=j.reserve(a);j.claim(a.id);
    const observer=new CoordinatorJournal(dir,scope);assert.equal(observer.get(a.id)?.state,'dispatching','same-helper connections do not reset a live claim');observer.close();j.close();
    j=new CoordinatorJournal(dir,scope);assert.equal(j.get(a.id)?.state,'unconfirmed');assert.equal(j.claim(a.id),null);
    assert.throws(()=>j.recordReceipt(a.id,'T-wrong',row.messageId),/conflicts/);
    assert(j.recordReceipt(a.id,'T-original',row.messageId));assert.equal(j.get(a.id)?.state,'received');assert.equal(j.claim(a.id),null);
    const pending=input('T-later');j.reserve(pending);assert(j.cancel(pending.id));assert.equal(j.claim(pending.id),null);
    j.close();
  });

  test('missing/corrupt database or mismatched manifest fails closed; total store loss requires a new acknowledgment', () => {
    for(const broken of ['database-missing','manifest-missing','database-corrupt','manifest-corrupt','generation-mismatch']) {
      const dir=directory();const j=new CoordinatorJournal(dir,scope);j.acknowledgeBoundary();j.reserve(input());j.close();
      const db=path.join(dir,'coordinator-operations-v1.sqlite'), manifest=path.join(dir,'coordinator-operations-v1.json');
      if(broken==='database-missing')fs.unlinkSync(db);
      if(broken==='manifest-missing')fs.unlinkSync(manifest);
      if(broken==='database-corrupt')fs.writeFileSync(db,'broken');
      if(broken==='manifest-corrupt')fs.writeFileSync(manifest,'{');
      if(broken==='generation-mismatch')fs.writeFileSync(manifest,JSON.stringify({schema:1,generation:crypto.randomUUID()}));
      assert.throws(()=>new CoordinatorJournal(dir,scope),/storage is unavailable/,broken);
    }
    const dir=directory();const original=new CoordinatorJournal(dir,scope);original.acknowledgeBoundary();const generation=original.generation;original.close();
    for(const file of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,file));
    const replaced=new CoordinatorJournal(dir,scope);assert.notEqual(replaced.generation,generation);assert.equal(replaced.boundaryAcknowledged,false);replaced.close();
  });

  test('SIGKILL at committed reservation/effect/creation/receipt boundaries never triggers replay', async () => {
    for(const stage of ['reserved','claimed','bound','received']) {
      const dir=directory();const prepared=new CoordinatorJournal(dir,scope);prepared.acknowledgeBoundary();prepared.close();
      const request=input(null);
      const child=fork(fileURLToPath(import.meta.url),['--crash-journal'],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,CUE_HOME:path.join(dir,'unconnected-home'),CUE_RUNNER_ID:'journal-test'},stdio:['ignore','pipe','pipe','ipc']});
      try {
        await once(child,'message');
        const result=once(child,'message');child.send({stage,directory:dir,input:request});
        const [committed]=await result;
        const exited=once(child,'exit');child.kill('SIGKILL');await exited;
        const reopened=new CoordinatorJournal(dir,scope);
        assert.equal(reopened.get(request.id)?.messageId,committed.messageId);
        const row=reopened.get(request.id)!;
        assert.equal(row.state,stage==='reserved'?'reserved':stage==='received'?'received':'unconfirmed');
        assert.equal(row.recipient,['bound','received'].includes(stage)?'T-created-before-crash':null);
        if(stage!=='reserved')assert.equal(reopened.claim(request.id),null);
        assert.equal(reopened.list().length,1);reopened.close();
      } finally { if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL'); }
    }
  });

  test('a second live helper or worker cannot recover or bypass active claims; graceful close releases ownership', async () => {
    const dir=directory();const owner=new CoordinatorJournal(dir,scope);owner.acknowledgeBoundary();
    const request=input();owner.reserve(request);owner.claim(request.id);
    const peers=Array.from({length:8},()=>new Worker(new URL(import.meta.url),{workerData:{directory:dir}}));
    try {
      const results=await Promise.all(peers.map(w=>once(w,'message').then(([r])=>r)));
      assert(results.every(r=>r.blocked),'all foreign worker contexts fail closed');
    } finally {await Promise.all(peers.map(w=>w.terminate()));}
    const child=fork(fileURLToPath(import.meta.url),['--crash-journal'],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,CUE_HOME:path.join(dir,'unconnected-home'),CUE_RUNNER_ID:'journal-test'},stdio:['ignore','pipe','pipe','ipc']});
    try {
      await once(child,'message');
      const result=once(child,'message');child.send({stage:'claimed',directory:dir,input:request});
      assert.deepEqual((await result)[0],{blocked:true});
      assert.equal(owner.get(request.id)?.state,'dispatching','competing startup cannot mark a live claim interrupted');
      assert.equal(owner.claim(request.id),null);
      owner.close();
      const next=once(child,'message');child.send({stage:'reserved',directory:dir,input:request});
      assert.equal((await next)[0].state,'unconfirmed','lock release permits recovery, not another effect claim');
    } finally {owner.close();const exit=once(child,'exit');child.kill('SIGKILL');await exit;}
    const restarted=new CoordinatorJournal(dir,scope);assert.equal(restarted.get(request.id)?.state,'unconfirmed');assert.equal(restarted.claim(request.id),null);restarted.close();
  });

  test('simultaneous fresh helper startup has one owner; kill releases its OS lock and corruption fails closed', async () => {
    const dir=directory();
    const children=Array.from({length:4},()=>fork(fileURLToPath(import.meta.url),['--crash-journal'],{execArgv:['--import','tsx'],env:{PATH:process.env.PATH,HOME:process.env.HOME,CUE_HOME:path.join(dir,'unconnected-home'),CUE_RUNNER_ID:'journal-test'},stdio:['ignore','pipe','pipe','ipc']}));
    try {
      await Promise.all(children.map(c=>once(c,'message')));
      const request=input();
      const replies=children.map(c=>once(c,'message'));children.forEach(c=>c.send({stage:'reserved',directory:dir,input:request}));
      const rows=(await Promise.all(replies)).map(([r])=>r);
      assert.equal(rows.filter(r=>!r.blocked).length,1);assert.equal(rows.filter(r=>r.blocked).length,3);
      assert.throws(()=>new CoordinatorJournal(dir,scope),/storage is unavailable/);
    } finally {await Promise.all(children.map(async c=>{const exit=once(c,'exit');c.kill('SIGKILL');await exit;}));}
    const reopened=new CoordinatorJournal(dir,scope);assert.equal(reopened.list().length,1);reopened.close();
    fs.writeFileSync(path.join(dir,'coordinator-lifecycle-v1.sqlite'),'corrupt lifecycle lock');
    assert.throws(()=>new CoordinatorJournal(dir,scope),/storage is unavailable/);
  });
}
