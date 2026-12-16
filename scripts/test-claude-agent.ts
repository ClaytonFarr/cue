import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { claudeLogin, claudeStatus, claudeTurn } from '../server/claude-agent.ts';
import { modelAccounts } from '../server/model-accounts.ts';
import { discussion } from '../server/model-discussion.ts';
import { proveProposal } from './model-proof.ts';

// Studio's network-denied, empty-home replay of 2aa6a3c, not the lost signed-in event.
// Only the public init fields from installed CLI 2.1.332 are retained.
const studioInit = {
  type: 'system', subtype: 'init', apiKeySource: 'none', permissionMode: 'dontAsk',
  tools: ['mcp__cue__propose'], mcp_servers: [{ name: 'cue', status: 'connected', source: 'sdk' }],
  plugins: [], skills: [], slash_commands: [],
};

/** Real SDK, fake installed CLI. The fixture accepts only synthetic input and never uses a network. */
function setup(t: import('node:test').TestContext) {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/claude-'));
  const old = { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER, CLAUDE_CODE_SIMPLE: process.env.CLAUDE_CODE_SIMPLE };
  process.env.HOME = home;
  process.env.USER = 'not-the-os-user';
  process.env.PATH = home + ':/usr/bin:/bin';
  process.env.CLAUDE_CODE_SIMPLE = '1';
  process.env.CUE_TEST_SECRET = 'synthetic';
  t.after(() => {
    for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value;
    delete process.env.CUE_TEST_SECRET;
    delete process.env.ANTHROPIC_API_KEY;
    fs.rmSync(home, { recursive:true });
  });
  const mode = (name: string) => fs.writeFileSync(`${home}/mode`, name);
  const log = () => fs.readFileSync(`${home}/log`, 'utf8');
  fs.writeFileSync(`${home}/log`, '');
  fs.writeFileSync(`${home}/claude`, `#!${process.execPath}
import fs from 'node:fs';
import os from 'node:os';
import { createInterface } from 'node:readline';
const home = process.env.HOME, mode = fs.readFileSync(home+'/mode','utf8');
const record = s => fs.appendFileSync(home+'/log', s+'\\n');
const args = process.argv.slice(2);
if (process.env.CUE_TEST_SECRET || process.env.CLAUDE_CODE_SIMPLE || args.includes('--bare') || process.env.ANTHROPIC_BASE_URL) process.exit(3);
if (args.join(' ') === 'auth status --json') {
  if (process.env.CLAUDE_CODE_DISABLE_WEB_FETCH) process.exit(3);
  record('status');
  if (mode === 'inaccessible') console.error('private fixture');
  if (mode === 'out' || mode === 'inaccessible' || process.env.USER !== os.userInfo().username) {
    console.log(JSON.stringify({loggedIn:false,authMethod:'none',apiProvider:'firstParty'}));
    process.exit(1);
  }
  console.log(JSON.stringify({loggedIn:true,authMethod:mode === 'key' ? 'api_key' : 'claude.ai',apiProvider:mode === 'cloud'?'bedrock':'firstParty',email:mode==='other'?'other@example.org':'private@example.org',orgId:mode==='other-org'?'other':'original'}));
  process.exit(mode === 'inconsistent' ? 1 : 0);
}
if (process.env.USER !== os.userInfo().username) process.exit(4);
const webFetchDisabled = process.env.CLAUDE_CODE_DISABLE_WEB_FETCH === '1';
if (mode === 'retry-controls' && (process.env.CLAUDE_CODE_MAX_RETRIES !== '0' || process.env.CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES !== '0'
  || ['NO_MODEL_FALLBACK','DISABLE_NONSTREAMING_FALLBACK','DISABLE_REFUSAL_FALLBACK','DISABLE_REFUSAL_RETRY','DISABLE_MODEL_ACCESS_FALLBACK']
    .some(name => process.env['CLAUDE_CODE_'+name] !== '1'))) process.exit(6);
if (webFetchDisabled) record('web-fetch disabled');
record(JSON.stringify(args));
const send = x => console.log(JSON.stringify(x));
createInterface({input:process.stdin}).on('line', line => {
 const m = JSON.parse(line);
 if(m.type==='control_request') {
  const account={email:['changed','other'].includes(mode)?'other@example.org':'private@example.org',apiProvider:mode==='provider'?'bedrock':'firstParty',
    apiKeySource:mode==='switch'?'apiKeyHelper':undefined,tokenSource:mode==='override'?'env':undefined,subscriptionType:mode==='blank'?' ':'pro'};
  const mcpServers=[{name:'cue',status:mode==='down'?'failed':'connected',tools:[{name:mode==='wrong'?'other':'propose'}]}];
  const commands=mode==='command'?[{name:'private fixture'}]:[];
  const agents=['claude','Explore','general-purpose','Plan','statusline-setup'].map(name=>({name}));
  if(mode==='web-ignored' || (mode==='web-enabled' && !webFetchDisabled)) agents.push({name:'web-fetch'});
  if(mode==='agent') agents.push({name:'private fixture'});
  if(['analyst','easel','shadow'].includes(mode)) agents.push({name:'comment-thread-analyst'});
  if(mode==='duplicate') agents.push({name:'Explore'});
  let response={account,models:[],commands,agents,claude_code_version:mode==='version'?'2.1.333':'2.1.332'};
  if(m.request.subtype==='get_context_usage') {
    record('context:'+m.request.detail);
    if(m.request.detail!=='summary') process.exit(5);
    response=mode==='unavailable'?{}:{agents:mode==='shadow'?[{agentType:'comment-thread-analyst',source:'flagSettings',tokens:0}]:[]};
  }
  if(m.request.subtype==='mcp_status') { record('servers'); response={mcpServers}; }
  send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response}});
 } else if(m.type==='user') {
  record('prompt');
  const event = ${JSON.stringify(studioInit)};
  if(mode==='easel') event.plugins.push({name:'cc-plugin-easel'});
  if(mode==='late-key') event.apiKeySource='user';
  if(mode==='plugin') event.plugins.push({name:'private fixture'},{name:'cc-plugin-tips'});
  if(mode==='skill') event.skills.push('private fixture','doctor');
  if(mode==='slash') event.slash_commands.push('private fixture');
  if(mode==='extra') event.tools.push('Bash');
  if(mode==='permission') event.permissionMode='default';
  if(mode==='disconnected') event.mcp_servers[0].status='failed';
  if(mode==='stream') { console.error('private fixture'); process.exit(1); }
  if(mode!=='missing' && mode!=='early') send(event);
  if(mode==='proposal' || mode==='analyst' || mode==='early') return send({type:'control_request',request_id:'draft',request:{subtype:'mcp_message',server_name:'cue',
    message:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'propose',arguments:{intent:'answer',text:'Friday.'}}}}});
  send({type:'result',subtype:'success',result:'synthetic response',is_error:false,permission_denials:mode==='denied'?[{tool_name:'Bash'}]:[]});
 } else if(m.type==='control_response' && m.response.request_id==='draft') {
  const result=m.response.response?.mcp_response?.result;
  send({type:'result',subtype:'success',result:result?.content[0].text,is_error:!!result?.isError,permission_denials:[]});
 }
});`, { mode: 0o700 });
  return { mode, log };
}

test('only the SDK child receives the no-retry and no-model-fallback settings', async t => {
  const { mode } = setup(t);
  mode('retry-controls');
  const before = process.env.CLAUDE_CODE_MAX_RETRIES;
  assert.equal(await claudeTurn('synthetic', async () => '', AbortSignal.timeout(5000)), 'synthetic response');
  assert.equal(process.env.CLAUDE_CODE_MAX_RETRIES, before);
});

test('the SDK only accepts a proposal after the CLI confirms the tool list', async t => {
  const { mode } = setup(t);
  const label = randomUUID(), calls: unknown[] = [];
  const run = () => claudeTurn('Synthetic draft', async args => { calls.push(args); return label; }, AbortSignal.timeout(5000));
  mode('early');
  await assert.rejects(run());
  assert.deepEqual(calls, []);
  mode('proposal');
  const result = await run();
  assert.deepEqual(calls, [{ intent: 'answer', text: 'Friday.' }]);
  assert.equal(result, label);
});

test('disable the account-gated web-fetch agent for the SDK child only and reject it if still present', async t => {
  const { mode, log } = setup(t);
  const parent = process.env.CLAUDE_CODE_DISABLE_WEB_FETCH;
  let stage = '';
  const turn = () => claudeTurn('synthetic', async () => 'draft', AbortSignal.timeout(5000), name => { stage = name; });
  mode('web-ignored');
  await assert.rejects(turn());
  assert.equal(stage, 'preflight agents (1 other; plugins unavailable)');
  assert.ok(!log().includes('prompt\n'));
  mode('web-enabled');
  assert.equal(await turn(), 'synthetic response');
  assert.equal(log().split('\n').filter(s => s === 'web-fetch disabled').length, 2);
  assert.equal(process.env.CLAUDE_CODE_DISABLE_WEB_FETCH, parent);
});

test('only the fixed analyst can join the five known agents; Easel still blocks the proposal', async t => {
  const { mode, log } = setup(t);
  let stage = '';
  const run = () => proveProposal((text, propose, signal) => claudeTurn(text, propose, signal, value => { stage = value; }));
  mode('agent');
  await assert.rejects(run());
  assert.equal(stage, 'preflight agents (1 other; plugins unavailable)');
  assert.ok(!log().includes('context:'));
  for (const name of ['duplicate', 'version', 'shadow', 'unavailable']) {
    mode(name);
    await assert.rejects(run());
    assert.equal(stage, 'preflight agent origin (plugins unavailable)');
  }
  assert.equal(log().split('\n').filter(s => s === 'context:summary').length, 2);
  assert.ok(!log().includes('servers\n'));
  assert.ok(!log().includes('prompt\n'));
  mode('easel');
  await assert.rejects(run());
  assert.equal(stage, 'init plugins (1, cc-plugin-easel)');
  mode('analyst');
  await run();
  assert.equal(stage, 'result');
});

test('Studio init replay reaches the fresh-label proof and distinguishes stops before a proposal', async t => {
  const { mode, log } = setup(t);
  let stage = '';
  const run = () => proveProposal((text, propose, signal) => claudeTurn(text, propose, signal, value => { stage = value; }));
  mode('proposal');
  await run();
  assert.equal(stage, 'result');
  const stops = {
    missing: 'result before init', stream: 'stream before init', 'late-key': 'init billing',
    permission: 'init permissions', plugin: 'init plugins (2, cc-plugin-tips)', skill: 'init skills (2, doctor)',
    slash: 'init commands', extra: 'init tools', disconnected: 'init servers',
  };
  const observed: Record<string, string> = {};
  for (const name of Object.keys(stops)) {
    mode(name);
    await assert.rejects(run(), /^Error: Claude Code turn failed/);
    observed[name] = stage;
  }
  assert.equal(log().split('\n').filter(s => s === 'prompt').length, 1 + Object.keys(stops).length);
  assert.deepEqual(observed, stops);
});

test('no login, API billing, cloud and unknown credentials do not start inference', async t => {
  const { mode, log } = setup(t);
  for (const [name, expected] of [['out','signed-out'], ['inaccessible','unknown'], ['inconsistent','unknown'], ['key','api-key'], ['cloud','cloud']]) {
    mode(name);
    assert.equal(await claudeStatus(), expected);
    await assert.rejects(claudeTurn('synthetic', async () => 'draft', AbortSignal.timeout(5000)));
  }
  process.env.ANTHROPIC_API_KEY = 'fixture';
  assert.equal(await claudeStatus(), 'api-key');
  await assert.rejects(claudeTurn('synthetic', async () => 'draft', AbortSignal.timeout(5000)));
  assert.equal(log(), 'status\n'.repeat(10));
});

test('a different valid Claude login requires a fresh choice before any prompt', async t => {
  const { mode, log } = setup(t);
  const accounts = modelAccounts(() => 'owner', {
    identity: undefined, codexAvailable: true, choices: [], activeId: null, resume() { throw Error(); }, async disconnect() { throw Error(); }, async discuss() { throw Error(); },
  }, async () => { throw Error(); }, claudeLogin);
  const check = () => accounts.change({ action: 'check' });
  const choose = (email: string) => accounts.change({ action: 'claude', email });
  let puck = 0;
  const run = () => accounts.bind(async () => { puck++; return 'Puck'; })('synthetic', async () => '', AbortSignal.timeout(5000));
  mode('ok');
  const first = (await check()).claudeEmail!;
  assert.equal(first, 'private@example.org');
  mode('other');
  assert.equal((await choose(first)).selected, 'puck');
  mode('ok');
  await check();
  assert.equal((await choose(first)).selected, 'claude');
  mode('other');
  await assert.rejects(run(), /unavailable/);
  const next = await check();
  assert.equal(next.selected, 'claude');
  assert.match(next.notice!, /unavailable/);
  await assert.rejects(run());
  await assert.rejects(choose(first));
  assert.equal(puck, 0);
  assert.doesNotMatch(log(), /prompt|web-fetch disabled/);
  await choose(next.claudeEmail!);
  assert.equal(await run(), 'synthetic response');
  assert.equal(log().split('prompt\n').length, 2);
});

test('Claude preflight updates the selected account and the discussion without a manual status check', async t => {
  const { mode, log } = setup(t);
  const accounts = modelAccounts(() => 'owner', {
    identity: undefined, codexAvailable: true, choices: [], activeId: null, resume() { throw Error(); }, async disconnect() { throw Error(); }, async discuss() { throw Error(); },
  }, async () => { throw Error(); }, claudeLogin);
  let puck = 0;
  for (const [name, expected] of [['out', 'signed-out'], ['key', 'api-key'], ['changed', 'unknown'], ['other-org', 'unknown']]) {
    mode('ok');
    await accounts.change({ action: 'check' });
    await accounts.change({ action: 'claude', email: 'private@example.org' });
    assert.match(accounts.identity, /^claude:[a-f0-9]{64}$/);
    const turn = accounts.bind(async () => { puck++; return 'Puck'; });
    const chat = discussion(() => 'owner', async () => 'When?', () => 'current', turn);
    mode(name);
    await assert.rejects(chat({ generation: 'one', revision: 1, ask: 'day' }, 'Friday', AbortSignal.timeout(5000)), /Claude Code is unavailable/);
    assert.equal(accounts.status().selected, 'claude');
    assert.equal(accounts.status().claude, expected);
    assert.match(accounts.status().notice!, /Claude Code is unavailable/);
    const before = log();
    await assert.rejects(turn('again', async () => '', AbortSignal.timeout(5000)));
    assert.equal(log(), before);
  }
  assert.equal(puck, 0);
  assert.ok(!log().includes('prompt\n'));
});

test('check SDK billing before releasing the prompt; disable built-in tools and inherited settings', async t => {
  const { mode, log } = setup(t);
  let stage = '';
  const turn = () => claudeTurn('synthetic', async () => 'draft', AbortSignal.timeout(5000), name => { stage = name; });
  for (const name of ['switch', 'changed', 'override', 'provider', 'blank']) {
    mode(name);
    await assert.rejects(turn());
    assert.equal(stage, 'account and billing check');
  }
  for (const name of ['down', 'wrong']) {
    mode(name);
    await assert.rejects(turn());
    assert.equal(stage, 'proposal server check');
  }
  mode('command');
  await assert.rejects(turn());
  assert.equal(stage, 'preflight commands');
  assert.ok(!log().includes('prompt\n'));
  mode('ok');
  assert.equal(await turn(), 'synthetic response');
  const args: string[] = JSON.parse(log().split('\n').find(x => x.startsWith('['))!);
  assert.deepEqual(args.filter(a => a.startsWith('--tools') || a.startsWith('--setting-sources')), ['--tools=', '--setting-sources=']);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(args.includes('--no-session-persistence'));
  assert.deepEqual(args.filter(a => a.startsWith('--allowedTools')), ['--allowedTools=mcp__cue__propose']);
  mode('denied');
  await assert.rejects(turn());
  assert.equal(stage, 'result');
  assert.equal(log().split('\n').filter(s => s === 'prompt').length, 2);
});
