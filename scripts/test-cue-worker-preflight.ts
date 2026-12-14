import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test('worker preflight reads identity first, then only the selected owner start, without renewal or disclosure', t => {
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/preflight-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = 'T-00000000-0000-0000-0000-000000000001';
  fs.writeFileSync(path.join(dir, 'login'), JSON.stringify({ 'apiKey@https://ampcode.com/': 'fake-only' }));
  fs.writeFileSync(path.join(dir, 'amp'), '#!/bin/sh\necho renewal >> "$HOME/log"\nexit 1\n', { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'fixture.mjs'), `
    import fs from 'node:fs';
    const scenario = process.env.CASE;
    globalThis.fetch = async (url, init) => {
      const { method, params } = JSON.parse(init.body);
      fs.appendFileSync(process.env.HOME+'/log',JSON.stringify([method,params])+'\\n');
      if (scenario==='expired') return new Response(null,{status:401});
      const row = { id:'${id}', creatorUserID:'user_owner', visibility:'private', archived:false, multiplayerExpiresAt:null, agentMode:'smart', created:1 };
      if (scenario==='child') row.parentThreadID='T-parent';
      if (scenario==='shared') row.multiplayerExpiresAt=1;
      if (scenario==='mode') row.meta={agentMode:'puck'};
      if (scenario==='audience') delete row.visibility;
      if (['nested','observed','noAuthor'].includes(scenario)) { delete row.visibility; row.meta={visibility:'private'}; }
      if (scenario==='observed') delete row.multiplayerExpiresAt;
      if (scenario==='mixed') row.meta={visibility:'workspace'};
      if (scenario==='sidebarShared' && method==='listSidebarRecentThreads') row.meta={visibility:'workspace'};
      if (scenario==='sharedUsers' && method==='listThreads') row.sharedUserIDs=['other'];
      if (scenario==='nestedUsers' && method==='listSidebarRecentThreads') row.meta={sharedUserIDs:['other']};
      if (scenario==='nestedExpiry' && method==='listSidebarRecentThreads') row.meta={multiplayerExpiresAt:1};
      if (scenario==='noSharingState') delete row.multiplayerExpiresAt;
      if (scenario==='noArchiveState') delete row.archived;
      if (scenario==='workspace') row.visibility='workspace';
      const space = {id:'T-space',agentMode:'project-puck'};
      if (scenario==='conflict') Object.assign(space,{agentMode:'smart',meta:{agentMode:'project-puck'}});
      if (scenario==='noMode') delete space.agentMode;
      if (method==='listSidebarRecentThreads') return Response.json({ok:true,result:{recentThreads:[row,space],recentThreadsHasMore:scenario==='partial'}});
      if (method==='getThreadMetadata' && !params.includeStartedThreads) return Response.json({ok:true,result:scenario==='observed'?{visibility:'private'}:{}});
      if (method==='getThreadMetadata') return Response.json({ok:true,result:scenario==='missing'?{}:{startedThreads:
        scenario==='malformed'?[{threadID:42}]:scenario==='member'?[{threadID:row.id}]:[]}});
      const meta = {fromUserID:'user_owner'};
      if (scenario==='noAuthor') delete meta.fromUserID;
      if (scenario==='relay') meta.fromExecutorThreadID='T-parent';
      return Response.json({ok:true,result:method==='getUserInfo'?{id:'user_owner'}:method==='listThreads'?{threads:[row]}:
        {messages:[{role:'user',meta,content:[{type:'text',text:'confidential'}]}]}});
    };
  `);
  const identity = ['getUserInfo', {}];
  const metadata = ['listThreads', { offset: 0, includeArchived: false, threadIDs: [id], limit: 1 }];
  const history = ['getThreadMessagesPage', { thread: id, fromIndex: 0, limit: 1 }];
  const reasons: Record<string, string> = { shared: 'multiplayer-set', audience: 'visibility-missing', workspace: 'visibility-not-private',
    mixed: 'visibility-conflict', sidebarShared: 'privacy-conflict', noAuthor: 'owner start',
    sharedUsers: 'privacy-conflict', nestedUsers: 'privacy-conflict', nestedExpiry: 'privacy-conflict',
    noSharingState: 'privacy-conflict', noArchiveState: 'archive-state-unknown', child: 'related-thread', partial: 'sidebar-partial',
    conflict: 'sidebar-mode-conflict', noMode: 'sidebar-mode-missing', member: 'space-member', missing: 'space-membership-read' };
  const callsByCase = { identity: 1, wrong: 1, expired: 1, shared: 2, audience: 2, workspace: 2, noSharingState: 3, noArchiveState: 2, child: 3, mode: 3, partial: 3,
    nested: 5, observed: 6, mixed: 2, sharedUsers: 2, nestedUsers: 3, nestedExpiry: 3, sidebarShared: 3, noAuthor: 5,
    conflict: 3, noMode: 3, malformed: 4, missing: 4, member: 4, relay: 5, owner: 5 };
  for (const [scenario, count] of Object.entries(callsByCase)) {
    fs.writeFileSync(path.join(dir, 'log'), '');
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', path.join(dir, 'fixture.mjs'),
      'scripts/cue-worker-preflight.ts', scenario === 'wrong' ? 'user_other' : 'user_owner', ...(scenario === 'identity' ? [] : [id])],
    { encoding: 'utf8', env: { HOME: dir, TMPDIR: dir, PATH: dir, CUE_CLI_SECRETS: path.join(dir, 'login'), CASE: scenario } });
    assert.equal(result.status, ['identity', 'owner', 'nested', 'observed'].includes(scenario) ? 0 : 1, `${scenario}: ${result.stderr}`);
    assert.doesNotMatch(result.stdout + result.stderr, /fake-only|confidential|T-space|T-parent|user_owner|T-00000000/);
    if (reasons[scenario]) assert.equal(result.stderr.trim(), `Preflight stopped: ${reasons[scenario]}. Nothing sent.`);
    const calls = fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const privacy = ['observed', 'noSharingState'].includes(scenario) ? [['getThreadMetadata', { thread: id, includeStartedThreads: false }]] : [];
    assert.deepEqual(calls, [identity, metadata, ...privacy, ['listSidebarRecentThreads', {}],
      ['getThreadMetadata', { thread: 'T-space', includeStartedThreads: true }], history].slice(0, count), scenario);
  }
});
