import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

// Keep real identity, CLI adapter, history, target, socket log and authorization.
// No inherited account, installed CLI, network, or pre-existing Cue state.
test('a private start binds only its own fresh first answer and never replays creation', t => {
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/explicit-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const login = path.join(home, '.local/share/amp');
  fs.mkdirSync(login, { recursive: true });
  fs.writeFileSync(path.join(login, 'secrets.json'), JSON.stringify({ 'apiKey@https://ampcode.com/': 'synthetic' }));
  const id = 'T-00000000-0000-0000-0000-000000000005';
  fs.writeFileSync(path.join(home, 'amp'), `#!/bin/sh
set -e
test -z "$AMP_API_KEY" && test "$#" = 5 && test "$1 $2 $3 $4 $5" = '--visibility private -ox Choose a shade --no-archive-after-execute' || exit 1
test -f ../intent || exit 1
test "$HOME" != '${home}' && test -f "$XDG_DATA_HOME/amp/secrets.json" || exit 1
echo start >> '${home}/log'
echo 'https://ampcode.com/threads/${id}'
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import {verifySavedLogin} from './server/token.ts';
    import {withPrivateWorker, continuePrivateWorker, explicitStart} from './server/cue-start.ts';
    import {privateWorker} from './server/sidebar.ts';
    import {cueTransport,history} from './server/cue-transport.ts';
    import {cueSourceHash} from './server/cue-store.ts';
    import {threadSocket} from './server/amp/threadSocket.ts';
    const id='${id}', owner='user_example', text='Choose a shade', operation='explicit-private-start';
    const row={id,creatorUserID:owner,agentMode:'smart',archived:false,meta:{visibility:'private'},created:1};
    const meta={id,visibility:'private'};
    const first={role:'user',messageId:42,protocolMessageID:'M-first',content:[{type:'text',text}],meta:{}};
    const report={role:'assistant',messageId:43,protocolMessageID:'M-report',state:{type:'complete'},content:[{type:'text',text:'Which shade?'}]};
    const turns=[first,report];
    let sidebar=0;
    globalThis.fetch=async (url, init)=>{
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic');
      const {method,params}=JSON.parse(init.body);
      const ok=result=>Response.json({ok:true,result});
      if(method==='getUserInfo')return ok({id:owner});
      if(method==='listThreads'){assert.deepEqual(params.threadIDs,[id]);return ok({threads:[row]})}
      if(method==='listSidebarRecentThreads'){sidebar++;return ok({recentThreads:[row],recentThreadsHasMore:false})}
      assert.equal(params.thread,id);
      if(method==='getThreadMetadata')return ok(meta);
      assert.equal(method,'getThreadMessagesPage');
      return ok({messages:turns.slice(0,params.limit),nextMessageIndex:params.limit===1?1:null});
    };
    await verifySavedLogin(true);
    const s=threadSocket(id); s.call=fn=>fn(s); s.resumed=true;
    const replay=structuredClone(first);
    s.log=[...[replay,report].map(message=>({method:'message_added',params:{message}})),
      {method:'agent_state',params:{state:'idle',agentMode:'smart'}}, {method:'queued_messages',params:{messages:[]}},
      {method:'plugin_message',params:{message:{event:'plugin.ui.snapshot',data:{requests:[]}}}}];
    const ask={sources:[{thread:id,message:'M-report',hash:cueSourceHash(JSON.stringify(report.content))}]};
    const ready=()=>cueTransport(owner).ready(id,ask,null,'M-send');
    assert.equal(await ready(),false);
    await assert.rejects(withPrivateWorker('user_wrong',operation,text,assert.fail));
    await withPrivateWorker(owner,operation,text,async target=>{
      assert.equal(target,id); assert.equal(explicitStart(owner,id).message,'M-first');
      assert.equal(explicitStart('other',id),undefined);assert.equal(explicitStart(owner,'T-other'),undefined);
      assert.ok(await privateWorker(id,owner)); assert.equal(await ready(),true);
      meta.visibility='workspace'; assert.equal(await privateWorker(id,owner),undefined);
      meta.visibility='private';meta.multiplayerExpiresAt=1;assert.equal(await privateWorker(id,owner),undefined);
      assert.equal(sidebar,1);
      for(const bad of [{fromUserID:'other'},{fromExecutorThreadID:'T-other'},{fromAutomation:true},{automationType:'schedule'}]){
        replay.meta=bad; assert.equal(await ready(),false); replay.meta={};
        first.meta=bad; assert.equal(await ready(),false); first.meta={};
      }
      first.protocolMessageID='M-edited';assert.equal(await ready(),false);first.protocolMessageID='M-first';
      assert.deepEqual([...(await history(id)).keys()],['M-first','M-report']);
      report.messageId=42;await assert.rejects(history(id));report.messageId=43;
      delete meta.multiplayerExpiresAt;
      row.sharedUserIDs=['other'];assert.equal(await privateWorker(id,owner),undefined);delete row.sharedUserIDs;
      turns.splice(1,0,{...first,messageId:44,protocolMessageID:'M-other',meta:{fromUserID:owner}});
      assert.equal(await ready(),false);turns.splice(1,1);
    });
    // Independent metadata confirms privacy, but cannot prove the opening turn.
    assert.ok(await privateWorker(id,owner));assert.equal(await ready(),false);
    delete meta.visibility;assert.equal(await privateWorker(id,owner),undefined);meta.visibility='private';
    await assert.rejects(withPrivateWorker(owner,operation,text,assert.fail),{code:'EEXIST'});
    const dir=process.env.HOME+'/state/start-'+operation+'/';
    const hash=()=>cueSourceHash(['intent','destination','opening'].map(name=>fs.readFileSync(dir+name,'utf8')).join(''));
    const digest=hash();
    await assert.rejects(continuePrivateWorker(owner,operation,'0'.repeat(64),assert.fail),/Start changed/);
    const destination=fs.readFileSync(dir+'destination','utf8');
    fs.writeFileSync(dir+'destination',JSON.stringify({...JSON.parse(destination),message:'M-other'}));
    await assert.rejects(continuePrivateWorker(owner,operation,hash(),assert.fail),/Inconsistent start/);
    fs.writeFileSync(dir+'destination',destination);
    first.protocolMessageID='M-other';
    await assert.rejects(continuePrivateWorker(owner,operation,digest,assert.fail),/Opening changed/);
    first.protocolMessageID='M-first';
    row.archived=true;
    await assert.rejects(continuePrivateWorker(owner,operation,digest,assert.fail),/Unverified destination/);
    await assert.rejects(withPrivateWorker(owner,operation+'-archived',text,assert.fail),/Unverified destination/);
    row.archived=false;
    await continuePrivateWorker(owner,operation,digest,async target=>{
      assert.equal(target,id);assert.equal(await ready(),true);
      fs.writeFileSync(dir+'attempt','one',{flag:'wx'});
    });
    await assert.rejects(continuePrivateWorker(owner,operation,digest,assert.fail),/Already attempted/);
    delete first.protocolMessageID;
    await assert.rejects(withPrivateWorker(owner,operation+'-lost',text,assert.fail),/Unverified opening/);
    await assert.rejects(withPrivateWorker(owner,operation+'-lost',text,assert.fail),{code:'EEXIST'});
    fs.writeFileSync(process.env.HOME+'/.local/share/amp/secrets.json','{}');
    await assert.rejects(withPrivateWorker(owner,operation+'-switch',text,assert.fail));
  `], { encoding:'utf8',env:{HOME:home,PATH:home,TMPDIR:home,CUE_HOME:home,CUE_LOCAL_AUTH:'1',AMP_API_KEY:'decoy'} });
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.readFileSync(path.join(home,'log'),'utf8'),'start\nstart\nstart\n');
});
