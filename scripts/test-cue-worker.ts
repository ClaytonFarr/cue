import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';

test('the closed worker summary keeps an unknown start visible after a later receipt', async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  Object.assign(globalThis, { location: new URL('http://localhost/') });
  try {
    const { default: Worker } = await vite.ssrLoadModule('/components/CueWorker.svelte');
    const { render } = await vite.ssrLoadModule('svelte/server');
    const read = { scope: { ownerId: 'user_fixture' }, work: [] };
    const success = { id: 'later', state: 'received', thread: 'T-known' };
    const lost = { id: 'earlier', state: 'unconfirmed', start: true, thread: null, blocksStarts: true, notice: true };
    const draw = (receipts: object[]): string => render(Worker, { props: { read, receipts } }).body;
    const html = draw([success, lost]);
    const summary = html.match(/<summary[^>]*>([^]*?)<\/summary>/)?.[1] ?? '';
    assert.match(summary, /Start uncertain[^]*no thread ID[^]*New starts are blocked[^]*existing work[^]*duplicate/);
    assert.doesNotMatch(summary, /Received/);
    assert.match(html, /<option[^>]*disabled[^>]*>New private orb/);
    assert.doesNotMatch(draw([success]), /Start uncertain|<option[^>]*disabled/);
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
    await vite.close();
  }
});

// Fresh normal coordinator instances share only the disposable account's
// journal and CLI log. No network, inherited auth, provider, or installed CLI.
test('Home CLI grants are one-shot; only exact history can recover starts and messages', t => {
  fs.mkdirSync(path.resolve('.amp/in/orb-backup'), { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/worker-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const thread = 'T-00000000-0000-0000-0000-000000000001';
  const other = 'T-00000000-0000-0000-0000-000000000003';
  const created = 'T-00000000-0000-0000-0000-000000000002';
  const bound = 'T-00000000-0000-0000-0000-000000000004';
  const protocol = 'M-Nk4J2fG9wSa0Tp8XYeQ6Cr';
  fs.writeFileSync(path.join(home, 'amp'), `#!/bin/sh
set -eu
if [ "$*" = 'projects list --json' ]; then echo '[]'; exit; fi
echo "$*" >> "$0.log"
case "$*" in
  '--visibility private -ox Start here --no-archive-after-execute') echo 'https://ampcode.com/threads/${created}' ;;
  '--visibility private -ox Bound --no-archive-after-execute') echo '{"threadID":"${bound}","messageID":"M-bound"}' ;;
  '--visibility private -ox Unknown --no-archive-after-execute') echo '${created} ${thread}' ;;
  'threads continue ${thread} -ox Hello') echo '{"threadId":"${thread}","messageId":123,"protocolMessageID":"${protocol}"}' ;;
  'threads continue ${other} -ox No ID') echo '${other}' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  for (const restart of [0, 1, 2]) {
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import net from 'node:net';
      import fs from 'node:fs';
      import {initializeLocalAuth} from './server/token.ts';
      import {workerSubmission} from './server/amp/cli.ts';
      import {cueWorker, cueDirections, cueCatchUpNow, cueKnowledge} from './server/coordinator-service.ts';
      import {threadSocket} from './server/amp/threadSocket.ts';
      const owner='user_fixture', thread='${thread}', created='${created}', restart=${restart};
      net.Socket.prototype.connect=()=>process.exit(2);
      const ack={threadID:thread,messageID:'${protocol}'};
      for(const fields of [ack,{threadId:thread,messageId:ack.messageID},{...ack,protocolMessageID:ack.messageID}])
        assert.deepEqual(workerSubmission(JSON.stringify(fields)),{thread,message:ack.messageID});
      for(const fields of [{messageID:ack.messageID},{threadId:thread,messageId:123},{...ack,threadId:created},
          {...ack,messageId:'M-other'},{...ack,protocolMessageID:'M-other'},{...ack,role:'assistant'},
          {...ack,messageID:'M-invalid id'},{result:ack},[ack]])
        assert.equal(workerSubmission(JSON.stringify(fields)),undefined);
      for(const out of ['', 'Started '+thread, JSON.stringify(ack)+'\\n'+JSON.stringify(ack),
          '{"threadID":"${thread}","messageID":"M-first","messageID":"M-last"}'])
        assert.equal(workerSubmission(out),undefined);
      let title='Comments', visibility='private', archived=false, creator=owner;
      const message=(id,text,actor)=>({role:'user',protocolMessageID:id,content:[{type:'text',text}],meta:{fromUserID:actor}});
      const first=message('M-first','Prepare comments',owner);
      const report={role:'assistant',protocolMessageID:'M-report',content:[{type:'text',text:'Ready'}],state:{type:'complete'}};
      const rows=[first,report];
      const opening=message('M-opening','Start here',owner);
      const started=restart?[opening]:[];
      const boundRows=[];
      const unidentified=restart?[...rows,message('M-other','No ID',owner),{...report,protocolMessageID:'M-unconfirmed'}]:rows;
      const row=id=>({id,title,creatorUserID:creator,agentMode:'smart',archived,visibility,multiplayerExpiresAt:null,created:1,
        meta:{lastKnownAgentState:{state:'idle',messageID:'M-report'}}});
      globalThis.fetch=async (url,init)=>{
        const {method,params}=JSON.parse(init.body);
        const ok=result=>Response.json({ok:true,result});
        if(method==='getUserInfo')return ok({id:owner});
        if(method==='listThreads')return ok({threads:archived&&!params.includeArchived?[]:(params.threadIDs??[]).map(row)});
        if(method==='listSidebarRecentThreads')return ok({recentThreads:[row(thread),row('${other}')],recentThreadsHasMore:false});
        if(method!=='getThreadMessagesPage')process.exit(3);
        const messages=params.thread==='${bound}'?boundRows.slice(0,params.limit):params.thread===created?started:params.thread===thread?rows:unidentified;
        return ok({messages,nextMessageIndex:null});
      };
      await initializeLocalAuth();
      for(const id of [thread,created,'${other}','${bound}']) {
        const s=threadSocket(id);s.call=fn=>fn(s);s.resumed=true;
        s.log=[...rows.map(message=>({method:'message_added',params:{message}})),
          {method:'agent_state',params:{state:'idle',agentMode:'smart'}},{method:'queued_messages',params:{messages:[]}},
          {method:'plugin_message',params:{message:{event:'plugin.ui.snapshot',data:{requests:[]}}}}];
      }
      const worker=cueWorker(), directions=cueDirections();
      const review=(text='Hello',id=thread)=>worker.review({owner,text,thread:id});
      const confirm=({id})=>worker.confirm({id});
      const get=text=>worker.view().find(r=>r.text===text);
      if (!restart) {
        await assert.rejects(worker.review({owner:'other',thread,text:'Hello'}));
        await assert.rejects(worker.review({owner,thread,text:'Hello',authority:true}));
        await assert.rejects(review('--space'));
        const stale=await review(); title='Changed'; await assert.rejects(confirm(stale));
        const shared=await review(); visibility='workspace'; await assert.rejects(confirm(shared));visibility='private';
        const s=threadSocket(thread), requests=s.log.at(-1).params.message.data.requests;
        requests.push({requestId:'r',status:'pending'});await assert.rejects(confirm(await review()));requests.pop();
        delete first.meta.fromUserID;await assert.rejects(confirm(await review()));first.meta.fromUserID=owner;
        assert(!fs.existsSync(process.env.HOME+'/amp.log'));
        const grant=await review();await assert.rejects(worker.confirm({id:grant.id,thread:created}));
        const sent=await Promise.allSettled([confirm(grant),confirm(grant)]);
        if(sent[0].status==='rejected')throw sent[0].reason;
        assert.equal(sent[1].status,'rejected');
        assert.equal(get('Hello').message,'${protocol}');assert.equal(get('Hello').state,'unconfirmed');
        await assert.rejects(confirm(await review('Retry')));
        assert.equal(get('Retry').state,'cancelled');
        await confirm(await review('No ID','${other}'));
        await confirm(await review('Start here',null));
        assert.equal(get('Start here').thread,created);assert.equal(get('Start here').state,'unconfirmed');
        await confirm(await review('Bound',null));
        assert.equal(get('Bound').thread,'${bound}');assert.equal(get('Bound').message,'M-bound');
        assert.equal(get('Bound').state,'unconfirmed');
        await confirm(await review('Unknown',null));assert.equal(get('Unknown').thread,null);
        assert.equal(get('Unknown').notice,true);
        assert.equal(get('Bound').blocksStarts,false);
      } else {
        assert.equal(worker.view().length,6);
        for(const op of worker.view())await assert.rejects(confirm(op));
        rows.push({...message('${protocol}','Hello',owner),messageId:123});
        boundRows.push(message('M-bound','Bound',owner));
        if(restart===1){
          archived=true;
          await assert.rejects(review('Archived'));
          for(const id of [thread,created,'${bound}'])threadSocket(id).call=async()=>{throw Error('Archived')};
          creator='other';await directions.recover(created);assert.equal(get('Start here').message,null);
          creator=owner;
          opening.content[0].text='Wrong';await directions.recover(created);assert.equal(get('Start here').message,null);
          opening.content[0].text='Start here';
          assert.equal(get('Bound').message,'M-bound');
          boundRows.unshift(message('M-different','Bound',owner));
          await directions.recover('${bound}');assert.equal(get('Bound').state,'unconfirmed');
          assert.equal(get('Bound').message,'M-bound');
          boundRows.shift();await directions.recover('${bound}');
          delete rows.at(-1).meta.fromUserID;
          await directions.recover('${other}');
          await directions.recover(thread);assert.equal(get('Hello').state,'unconfirmed');
          rows.at(-1).meta.fromUserID=owner;rows.at(-1).content[0].text='Wrong';
          await directions.recover(thread);assert.equal(get('Hello').state,'unconfirmed');
          rows.at(-1).content[0].text='Hello';await directions.recover(thread);
          await directions.recover(created);
          archived=false;
        }
        assert.equal(get('Hello').state,'received');assert.equal(get('No ID').state,'unconfirmed');
        assert.equal(get('Bound').state,'received');
        assert.equal(get('Start here').message,'M-opening');
        assert.equal(get('Start here').state,'received');assert.equal(get('Unknown').state,'unconfirmed');
        // No sidebar work or decisions. The reports arrive after a second restart
        // and are already displaced by an unrelated exchange in each history.
        const before=worker.view();
        if(restart===2)for(const [history,id] of [[started,'M-started'],[rows,'M-continued']]){
          history.push({...report,protocolMessageID:id},message('M-new','New task',owner),{...report,protocolMessageID:'M-newest'});
        }
        for(let i=0;i<2;i++){
          await cueCatchUpNow();
          const {record}=await cueKnowledge().read();
          assert.deepEqual(record.directions,[]);assert.deepEqual(record.asks,[]);
          assert.deepEqual((record.reports??[]).map(r=>[r.thread,r.message,r.seen,r.ask]).sort(),restart===1?[]:
            [[thread,'M-continued',false,undefined],[created,'M-started',false,undefined]]);
          assert.deepEqual(worker.view(),before);
        }
      }
      assert.equal(get('Unknown').notice,true);
      assert.equal(get('Unknown').blocksStarts,true);
      await assert.rejects(review('Unrelated start',null));
    `], { encoding:'utf8', env:{ HOME:home, PATH:home, TMPDIR:home, CUE_LOCAL_AUTH:'1', AMP_API_KEY:'fake-cue-only', CUE_AMP_BIN:path.join(home,'amp') } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(path.join(home, 'amp.log'), 'utf8').trim().split('\n').length, 5);
  }
});
