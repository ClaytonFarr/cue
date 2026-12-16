/** Synthetic subprocesses only: no inherited credentials, real CLI or network. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { build } from 'esbuild';
import { helperEnvironment } from './account-helper.mjs';

const root = process.cwd();
const scratch = fs.mkdtempSync(path.join(root, '.amp/in/orb-backup/account-auth-tests-'));
const fakeCLI = path.join(scratch, 'amp-fake');
fs.writeFileSync(fakeCLI, `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
const key = process.env.AMP_API_KEY;
if (process.argv[2] === 'account') {
  console.log('* AMP_API_KEY (environment override)');
} else if (process.argv[2] === 'environment') console.log(JSON.stringify(process.env));
else if (process.argv[2] === 'selected-owner') {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(process.env.CUE_CLI_SECRETS || path.join(process.env.HOME,'.local/share/amp/secrets.json'),'utf8'))['apiKey@https://ampcode.com/']; } catch {}
  console.log((key || saved) === 'fake-owner-key' ? 'user_owner' : 'user_other');
}
else if (process.argv[2] === 'session') {
  // The current CLI: a session token from amp login is refused in AMP_API_KEY; its own login works.
  if (key) { console.error("Error: AMP_API_KEY holds an OAuth session token, which is short-lived. Set it to an access token from https://ampcode.com/settings/security#access-token, or unset it and run 'amp login'."); process.exit(1); }
  console.log(JSON.stringify({home: process.env.HOME}));
}
else if (process.argv[2] === 'runner') console.log(JSON.stringify({runners:[]}));
else if (process.argv[2] === 'projects' && process.argv[3] === 'list') console.log('[]');
else if (process.argv[2] === 'threads' && process.argv[3] === 'search') {
  // Run with its own login, the CLI renews a short-lived session and saves the new token.
  // (A test sets the renewed token in HOME/renew-to; the CLI gets no other settings.)
  const to = path.join(process.env.HOME, 'renew-to');
  if (!key && fs.existsSync(to)) fs.writeFileSync(path.join(process.env.HOME, 'external-secrets.json'), JSON.stringify({'apiKey@https://ampcode.com/': fs.readFileSync(to, 'utf8')}));
  console.log(JSON.stringify([{id:'T-original',title:'Original',updatedAt:'2026-12-02T09:10:00Z'}]));
}
else if (process.argv[2] === '-ox' || process.argv[2] === '-x') { console.log(key); console.error(key); }
else if (process.argv[2] === 'fail') { console.error(key); process.exit(1); }
else if (process.argv[2] === 'hang') setInterval(() => {}, 1000);
else process.exit(2);
`, { mode: 0o700 });
const fakeWS = path.join(scratch, 'ws-fake.mjs');
fs.writeFileSync(fakeWS, `import { EventEmitter } from 'node:events';
export default class Socket extends EventEmitter {
  static OPEN = 1;
  readyState = 0;
  constructor(url, protocols) {
    super();
    globalThis.actorConnections = (globalThis.actorConnections ?? 0) + 1;
    globalThis.actorSocket = this;
    queueMicrotask(() => { this.readyState = 1; this.emit('open'); });
  }
  send(raw) {
    const m = JSON.parse(raw);
    (globalThis.actorMessages ??= []).push(m);
    queueMicrotask(() => {
      if (m.method === 'client_append_user_msg' && globalThis.actorHold) return;
      if (m.method === 'client_append_user_msg' && globalThis.actorDrop) return this.terminate();
      const error = m.method === 'client_reauthorize' && globalThis.actorReject;
      this.emit('message', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(error ? { error: { message: 'fake-secret-echo' } } : { result: {} }) })));
    });
  }
  close() { this.terminate(); }
  terminate() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.emit('close', 1006)); }
}
export { WebSocketServer, WebSocket } from ${JSON.stringify(path.join(root,'node_modules/ws/wrapper.mjs'))};
`);

let index = 0;
async function run(code: string, overrides: Record<string, string | undefined> = {}, withApi = false) {
  const dir = path.join(scratch, String(++index));
  fs.mkdirSync(dir, { recursive: true });
  const outfile = path.join(dir, 'test.mjs');
  await build({
    stdin: { contents: `
      import assert from 'node:assert/strict';
      import { initializeAccountAuth, stopAccountAuth, accountToken, accountEnv } from './server/account-auth.ts';
      import { authFetch, freshToken, tokenSource, initializeLocalAuth } from './server/token.ts';
      import { amp as cli, currentUserId, newOrbChat, newRunnerChat } from './server/amp/cli.ts';
      import { amp, wsToken, startPuck } from './server/amp/internal.ts';
      import { ThreadSocket } from './server/amp/threadSocket.ts';
      import { noteThreads, loadHistory } from './server/amp/history.ts';
      ${withApi ? "import {handleApi,route,wss} from './server/api.ts'; import {coordinatorOperations} from './server/coordinator-service.ts'; import {WebSocket as BrowserSocket} from 'ws';" : ''}
      globalThis.fetch = async (url, init) => {
        assert.equal(url, 'https://ampcode.com/api/internal?getUserInfo');
        assert.equal(init.redirect, 'error');
        assert.deepEqual(JSON.parse(init.body), { method: 'getUserInfo', params: {} });
        const key = process.env.CUE_ACCOUNT_ACCESS_TOKEN;
        assert.equal(init.headers.Authorization, 'Bearer ' + key);
        return Response.json({ ok: true, result: key === 'fake-malformed' ? {} : { id: key === 'fake-wrong-owner' ? 'user_other' : 'user_owner' } });
      };
      ${code}
    `, resolveDir: root, loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'esm', alias: { ws: fakeWS }, logLevel: 'silent',
    external: ['vite','@anthropic-ai/claude-agent-sdk','better-sqlite3'],
    banner: {js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"},
  });
  const env = {
    ...helperEnvironment({ PATH: process.env.PATH, CUE_ACCOUNT_ACCESS_TOKEN: 'fake-owner-key', CUE_PORTAL_OWNER_ID: 'user_owner', CUE_PORTAL_ORIGIN: 'https://helper.test' }, dir, path.join(dir, 'state')),
    CUE_AMP_BIN: fakeCLI, CUE_PK_KEY: 'fake-publishable-key', CUE_RUNNER_ID: 'fake-runner',
    AMP_API_KEY: 'fake-ambient-key', UNRELATED_SECRET: 'fake-unrelated', CUE_EXIT_ON_STOP: undefined, ...overrides,
    ...(overrides.CUE_LOCAL_AUTH ? { CUE_CLI_SECRETS: path.join(dir, 'external-secrets.json') } : {}),
  };
  const result = spawnSync(process.execPath, [outfile], { cwd: root, env, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const sentinel of ['fake-owner-key', 'fake-ambient-key', 'fake-unrelated', 'fake-secret-echo']) {
    assert(!`${result.stdout}${result.stderr}`.includes(sentinel), 'credential leaked in output');
  }
}

test('launcher excludes ambient auth, hooks and unrelated configuration', () => {
  const env = helperEnvironment({ PATH: '/bin', AMP_API_KEY: 'fake-ambient', NODE_OPTIONS: '--require evil', CUE_SHAPER: '1', CUE_ACCOUNT_ACCESS_TOKEN: 'fake-explicit' }, '/isolated', '/state');
  assert.equal(env.AMP_API_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.CUE_SHAPER, undefined);
  assert.equal(env.CUE_ACCOUNT_ACCESS_TOKEN, 'fake-explicit');
  assert.equal(env.HOME, '/isolated');
  // A secret saved under its name from before the rename still reaches the helper, only under the Cue name.
  const old = helperEnvironment({ PATH: '/bin', AMC_ACCOUNT_ACCESS_TOKEN: 'fake-old', AMC_SHAPER: '1' }, '/isolated', '/state');
  assert.equal(old.CUE_ACCOUNT_ACCESS_TOKEN, 'fake-old');
  assert.equal(old.AMC_ACCOUNT_ACCESS_TOKEN, undefined);
  assert.equal(old.CUE_SHAPER, undefined);
  assert.equal(helperEnvironment({ AMC_ACCOUNT_ACCESS_TOKEN: 'fake-old', CUE_ACCOUNT_ACCESS_TOKEN: 'fake-new' }, '/i', '/s').CUE_ACCOUNT_ACCESS_TOKEN, 'fake-new');
});

test('missing, wrong, malformed owner/configuration fails closed without fallback', async () => {
  for (const overrides of [
    { CUE_ACCOUNT_ACCESS_TOKEN: undefined }, { CUE_ACCOUNT_ACCESS_TOKEN: 'fake-wrong-owner' },
    { CUE_ACCOUNT_ACCESS_TOKEN: 'fake-malformed' }, { CUE_PORTAL_OWNER_ID: '' },
    { CUE_ACCOUNT_AUTH: '' }, { CUE_ACCOUNT_HOME: '/not-the-home' },
  ]) await run(`
    await assert.rejects(initializeAccountAuth(), /authentication unavailable/);
    assert.throws(freshToken, /authentication unavailable/);
    await assert.rejects(cli(['environment']), /authentication unavailable/);
    await assert.rejects(authFetch('https://ampcode.com/api/internal'), /authentication unavailable/);
    process.env.CUE_ACCOUNT_ACCESS_TOKEN = 'fake-replacement';
    await assert.rejects(initializeAccountAuth(), /authentication unavailable/);
  `, overrides);
});

test('startup rejects invalid HTTP identity envelopes and oversized bodies', async () => {
  for (const response of [
    `Response.json({ ok: true, result: { id: 'user_owner' } }, { status: 403 })`,
    `Response.json({ ok: false, result: { id: 'user_owner' } })`,
    `new Response('not JSON')`,
    `new Response(' '.repeat(65537) + JSON.stringify({ ok: true, result: { id: 'user_owner' } }))`,
  ]) await run(`
    globalThis.fetch = async () => ${response};
    await assert.rejects(initializeAccountAuth(), /authentication unavailable/);
    assert.throws(accountToken);
    await assert.rejects(initializeAccountAuth(), /authentication unavailable/);
  `);
  await run(`
    let release;
    globalThis.fetch = () => new Promise(r => release = r);
    const pending = initializeAccountAuth();
    stopAccountAuth();
    release(Response.json({ ok: true, result: { id: 'user_owner' } }));
    await assert.rejects(pending, /authentication unavailable/);
    assert.throws(accountToken);
  `);
});

test('same explicit identity for CLI and rich HTTP; replacement requires restart', async () => {
  for (const key of ['fake-owner-key', 'fake-replacement']) await run(`
    assert.throws(accountToken);
    await Promise.all([initializeAccountAuth(), initializeAccountAuth()]);
    const key = process.env.CUE_ACCOUNT_ACCESS_TOKEN;
    assert.equal(accountToken(), key);
    assert.equal(tokenSource(), 'account');
    assert.equal(await currentUserId(), 'user_owner');
    const child = JSON.parse(await cli(['environment']));
    assert.equal(child.AMP_API_KEY, key);
    assert.equal(child.HOME, process.env.HOME);
    assert.equal(child.XDG_STATE_HOME, process.env.HOME + '/.local/state');
    assert.equal(child.UNRELATED_SECRET, undefined);
    assert.equal(child.CUE_ACCOUNT_ACCESS_TOKEN, undefined);
    process.env.CUE_ACCOUNT_ACCESS_TOKEN = 'fake-changed-in-process';
    assert.equal(freshToken(), key);
    let calls = 0;
    const rich = { recentThreads: [{ id: 'T-fake', pinned: true, executor: { type: 'runner' } }], sourceThreadAncestors: { 'T-fake': ['T-parent'] } };
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(init.headers.get('Authorization'), 'Bearer ' + key);
      assert.equal(init.redirect, 'error');
      assert.equal(JSON.parse(init.body).method, 'listSidebarRecentThreads');
      return Response.json({ ok: true, result: rich });
    };
    assert.deepEqual(await amp.sidebar(), rich);
    assert.equal(calls, 1);
    await assert.rejects(authFetch('https://other.test/'));
    assert.equal(calls, 1);
    stopAccountAuth();
    assert.throws(accountToken);
  `, { CUE_ACCOUNT_ACCESS_TOKEN: key });
});

test('HTTP refusal confirmed by the identity check is terminal, cancels concurrent work and never retries mutations', async () => {
  for (const status of [401, 403]) await run(`
    await initializeAccountAuth();
    let calls = 0;
    let signal;
    let release;
    globalThis.fetch = async (url, init) => {
      calls++;
      if (calls === 1) { signal = init.signal; return new Promise(r => release = r); }
      return Response.json({ error: 'fake-secret-echo' }, { status: ${status} });
    };
    const late = authFetch('https://ampcode.com/api/internal', { method: 'POST' });
    await assert.rejects(authFetch('https://ampcode.com/api/internal', { method: 'POST' }), /authentication unavailable/);
    assert.equal(signal.aborted, true);
    release(Response.json({ ok: true }));
    await assert.rejects(late, /authentication unavailable/);
    assert.equal(calls, 3, 'one refused call and one identity check, no retry');
    await assert.rejects(cli(['environment']), /authentication unavailable/);
    await assert.rejects(initializeAccountAuth());
  `);
});

test('one refused item or failed CLI keeps a confirmed account; a refused identity check stops it', async () => {
  for (const status of [401, 403]) await run(`
    await initializeAccountAuth();
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++;
      if (url.endsWith('getUserInfo')) return Response.json({ ok: true, result: { id: 'user_owner' } });
      return Response.json({ error: 'fake-secret-echo' }, { status: ${status} });
    };
    await assert.rejects(authFetch('https://ampcode.com/api/internal', { method: 'POST' }), e => e.status === 404 && /refused this item/.test(e.message));
    assert.equal(accountToken(), 'fake-owner-key');
    assert.equal(calls, 2);
  `);
});

test('CLI refusal sanitizes diagnostics; shutdown terminates pending CLI', async () => {
  await run(`
    await initializeAccountAuth();
    await assert.rejects(cli(['fail']), /^Error: Account CLI failed/);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(accountToken(), 'fake-owner-key', 'a failed command with a confirmed identity keeps the session');
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    await assert.rejects(cli(['fail']), /^Error: Account CLI failed/);
    await new Promise(r => setTimeout(r, 50));
    assert.throws(accountToken);
  `);
  await run(`
    await initializeAccountAuth();
    const pending = cli(['hang']);
    stopAccountAuth();
    await assert.rejects(pending, /authentication unavailable/);
  `);
});

test('terminal stop rejects buffered CLI success and streaming thread IDs', async () => {
  for (const streaming of [false, true]) await run(`
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    import { EventEmitter } from 'node:events';
    await initializeAccountAuth();
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
    createRequire(import.meta.url)('node:child_process').spawn = () => child;
    syncBuiltinESMExports();
    const pending = ${streaming ? "newRunnerChat('fake prompt', process.env.HOME)" : "cli(['environment'])"};
    stopAccountAuth();
    child.stdout.emit('data', Buffer.from('T-00000000-0000-0000-0000-000000000001'));
    child.emit('close', 0); child.emit('exit', 0);
    await assert.rejects(pending, /authentication unavailable/);
  `);
});

test('malformed CLI success and HTTP error envelopes do not disclose diagnostics', async () => {
  await run(`
    await initializeAccountAuth();
    await assert.rejects(newOrbChat('fake prompt'), /^Error: Account CLI returned no thread ID; outcome unknown$/);
    await assert.rejects(newRunnerChat('fake prompt', process.env.HOME), /^Error: Account CLI returned no thread ID; outcome unknown$/);
    for (const status of [200, 500]) {
      globalThis.fetch = async () => Response.json({ ok: false, error: 'fake-secret-echo' }, { status });
      for (const fn of [amp.sidebar, startPuck, () => wsToken('T-fake')]) await assert.rejects(fn(), (e) => e.message === "Amp didn't answer just now." && e.status === 502);
    }
    // Amp refuses a missing thread with HTTP 200: its code makes it gone (404), in plain words, never its own text.
    globalThis.fetch = async () => Response.json({ ok: false, error: { code: 'thread-not-found', message: 'fake-secret-echo' } }, { status: 200 });
    await assert.rejects(amp.messagesPage('T-fake', 0, 1), (e) => e.status === 404 && e.message === 'Amp no longer has this.' && !e.message.includes('fake-secret-echo'));
    globalThis.fetch = async () => Response.json({ error: { code: 'THREAD_ARCHIVED', detail: 'fake-secret-echo' } }, { status: 409 });
    await assert.rejects(wsToken('T-fake'), /^Error: THREAD_ARCHIVED$/);
    stopAccountAuth();
  `);
});

test('SIGTERM during startup aborts the stalled identity request', { timeout: 15000 }, async t => {
  const home = fs.mkdtempSync(path.join(scratch, 'startup-'));
  const stalled = path.join(home, 'stalled.mjs');
  const started = path.join(home, 'started');
  const aborted = path.join(home, 'aborted');
  fs.writeFileSync(stalled, `import fs from 'node:fs'; globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    fs.writeFileSync(${JSON.stringify(started)}, 'started');
    const timer = setInterval(() => {}, 1000);
    init.signal.addEventListener('abort', () => { clearInterval(timer); fs.writeFileSync(${JSON.stringify(aborted)}, 'aborted'); reject(new Error('aborted')); });
  });`);
  const env = { ...helperEnvironment({ PATH: process.env.PATH, CUE_ACCOUNT_ACCESS_TOKEN: 'fake-owner-key', CUE_PORTAL_OWNER_ID: 'user_owner', CUE_PORTAL_ORIGIN: 'https://helper.test' }, home, home), CUE_RUNNER_ID: 'fake-runner', PORT: '0' };
  const child = spawn(process.execPath, ['--import', stalled, '--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  for (let i = 0; !fs.existsSync(started); i++) {
    assert(i < 100 && child.exitCode === null, 'identity request did not start');
    await new Promise(r => setTimeout(r, 50));
  }
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
  assert(fs.existsSync(aborted));
});

test('dedicated launcher removes fresh HOME after credential-free startup rejection', { timeout: 15000 }, async t => {
  const parentHome = fs.mkdtempSync(path.join(scratch, 'launcher-'));
  const bin = path.join(parentHome, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(fakeCLI, path.join(bin, 'amp'));
  const env = { HOME: parentHome, PATH: `${bin}:${process.env.PATH}`, PORT: '0', CUE_PORTAL_ORIGIN: 'https://helper.test', CUE_PORTAL_OWNER_ID: 'user_owner', AMP_API_KEY: 'fake-ambient-key' };
  const child = spawn(process.execPath, ['scripts/account-helper.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const state = path.join(parentHome, '.local/state/cue');
  for (let i = 0; !fs.existsSync(state); i++) {
    assert(i < 150 && child.exitCode === null, 'launcher did not create state');
    await new Promise(r => setTimeout(r, 50));
  }
  const homes = fs.readdirSync(state).filter(n => n.startsWith('account-home-'));
  assert.equal(homes.length, 1);
  assert.equal(fs.statSync(path.join(state, homes[0])).mode & 0o777, 0o700);
  await once(child, 'exit');
  assert.equal(child.exitCode, 1);
  assert.deepEqual(fs.readdirSync(state).filter(n => n.startsWith('account-home-')), []);
  assert(!logs.includes('fake-owner-key') && !logs.includes('fake-ambient-key'));
});

const actorSetup = `
  await initializeAccountAuth();
  let renew;
  const originalInterval = globalThis.setInterval;
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms === 240000) { renew = fn; return originalInterval(() => {}, ms); }
    return originalInterval(fn, ms, ...args);
  };
  noteThreads([{ id: 'T-fake', messageCount: 1, v: 17 }]);
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/api/thread-actors')) return Response.json({ wsToken: 'fake-actor-key' });
    return Response.json({ ok: true, result: { messages: [{ role: 'user', protocolMessageID: 'M-original', content: [{ type: 'text', text: 'retained history' }] }], nextMessageIndex: null } });
  };
  const socket = new ThreadSocket('T-fake');
  await socket.open();
  assert.equal(socket.log[0].params.message.messageId, 'M-original');
  assert.equal(globalThis.actorMessages[0].method, 'client_resume');
  assert.equal(globalThis.actorMessages[0].params.version, 17);
`;

test('actor history/resume and renewal preserved; renewal rejection closes account', async () => {
  await run(actorSetup + `
    await renew();
    assert.equal(globalThis.actorMessages.at(-1).method, 'client_reauthorize');
    assert.equal(accountToken(), 'fake-owner-key');
    globalThis.actorReject = true;
    const actorFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => url.endsWith('getUserInfo') ? Response.json({ ok: true, result: { id: 'user_owner' } }) : actorFetch(url, init);
    await renew();
    assert.equal(accountToken(), 'fake-owner-key', 'a failed renewal with a confirmed identity keeps the account');
    assert.equal(globalThis.actorSocket.readyState, 3, 'and drops that socket');
    globalThis.fetch = async (url, init) => url.endsWith('getUserInfo') ? Response.json({}, { status: 403 }) : actorFetch(url, init);
    await renew();
    assert.throws(accountToken);
    await assert.rejects(socket.send('not sent', 'smart'));
    assert.equal(globalThis.actorSocket.readyState, 3);
    socket.close();
  `);
});

test('actor disconnect never replays a submitted mutation', async () => {
  await run(actorSetup + `
    globalThis.actorDrop = true;
    await assert.rejects(socket.call(s => s.send('one attempt', 'smart')), /socket closed/);
    assert.equal(globalThis.actorMessages.filter(m => m.method === 'client_append_user_msg').length, 1);
    stopAccountAuth();
    socket.close();
  `);
});

test('terminal stop during an actor call leaves no idle timer after release', async () => {
  await run(actorSetup + `
    globalThis.actorHold = true;
    const pending = socket.call(s => s.send('pending', 'smart'));
    await Promise.resolve();
    stopAccountAuth();
    await assert.rejects(pending, /socket closed/);
    // No socket.close() here: production cleanup must let this process exit.
  `);
});

const localMode = { CUE_ACCOUNT_AUTH:undefined, CUE_PORTAL_ORIGIN:undefined, CUE_PORTAL_OWNER_ID:undefined, CUE_ACCOUNT_HOME:undefined, CUE_LOCAL_AUTH:'1', AMP_API_KEY:undefined };
const localSource = `
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-owner-key'}));
`;

test("verified local owner: the CLI uses the person's own login, and a saved login naming someone else ends the session", async () => {
  await run(localSource + `
    await initializeLocalAuth();
    assert.equal(await currentUserId(),'user_owner');
    assert.equal(tokenSource(),'cli');
    // The CLI runs as it does in Terminal: its own saved login, never the session token in AMP_API_KEY.
    const own = JSON.parse(await cli(['environment']));
    assert.equal(own.AMP_API_KEY,undefined);
    assert.equal(own.HOME,process.env.HOME);
    assert.equal(own.CUE_CLI_SECRETS,undefined);
    assert.equal(own.CUE_ACCOUNT_ACCESS_TOKEN,undefined);
    assert.equal(own.UNRELATED_SECRET,undefined);
    let calls=0;
    globalThis.fetch=async (url,init)=>{
      calls++;assert.equal(init.headers.get('Authorization'),'Bearer fake-owner-key');
      return Response.json({ok:true,result:{threads:[{id:'T-original',pinned:true,labels:['design'],executor:{type:'runner'}}]}});
    };
    const rich=await amp.threads({limit:1});assert.equal(rich.threads[0].executor.type,'runner');assert.equal(calls,1);
    // amp login as someone else: neither the CLI nor a request acts for them; the session ends.
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-changed-owner'}));
    globalThis.fetch=async (url,init)=>{
      assert.equal(url,'https://ampcode.com/api/internal?getUserInfo');
      return Response.json({ok:true,result:{id:'user_other'}});
    };
    await assert.rejects(amp.threads({limit:1}),/authentication unavailable/);
    await assert.rejects(cli(['environment']),/authentication unavailable/);
    assert.throws(accountToken);
  `,localMode);
  // An environment key keeps the pinned, isolated CLI: a replaced saved login changes nothing.
  await run(localSource + `
    await initializeLocalAuth();
    const before = JSON.parse(await cli(['environment']));
    assert.notEqual(before.HOME,process.env.HOME);
    assert.equal(before.AMP_API_KEY,'fake-owner-key');
    assert.equal(before.XDG_DATA_HOME,path.join(before.HOME,'.local/share'));
    assert.equal(fs.statSync(before.HOME).mode & 0o777,0o700);
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-changed-owner'}));
    assert.equal(freshToken(),'fake-owner-key');
    assert.equal(JSON.parse(await cli(['environment'])).AMP_API_KEY,'fake-owner-key');
  `,{ ...localMode, AMP_API_KEY: 'fake-owner-key' });
});

test("amp login's short-lived session token: the CLI runs with its own login, and a renewed token is taken only for the same person", async () => {
  for (const renewedOwner of ['user_owner', 'user_other']) await run(localSource + `
    fs.writeFileSync(path.join(process.env.HOME, 'renew-to'), 'fake-renewed-session');
    await initializeLocalAuth();
    // The CLI runs with the person's own login from the start, never the session token in AMP_API_KEY.
    const own = JSON.parse(await cli(['session']));
    assert.equal(own.home, process.env.HOME);
    assert.equal(JSON.parse(await cli(['environment'])).AMP_API_KEY, undefined);
    // The token expires: Amp refuses it, the CLI renews its login, and the request repeats with the renewed token.
    const seen = [];
    globalThis.fetch = async (url, init) => {
      const auth = init.headers.get ? init.headers.get('Authorization') : init.headers.Authorization;
      seen.push(auth);
      // An expired session token: Amp refuses it everywhere, including the identity check.
      if (auth === 'Bearer fake-owner-key') return Response.json({}, { status: 401 });
      if (url === 'https://ampcode.com/api/internal?getUserInfo') return Response.json({ ok: true, result: { id: '${renewedOwner}' } });
      return Response.json({ ok: true, result: { threads: [] } });
    };
    ${renewedOwner === 'user_owner' ? `
    const r = await amp.threads({ limit: 1 });
    assert.deepEqual(r.threads, []);
    assert.equal(seen.at(-1), 'Bearer fake-renewed-session');
    assert.equal(accountToken(), 'fake-renewed-session');` : `
    await assert.rejects(amp.threads({ limit: 1 }));
    assert.equal(seen.filter(s => s === 'Bearer fake-renewed-session').length, 1, 'a renewed token naming someone else is only checked, never used');
    assert.throws(accountToken);`}
  `, localMode);
});

test("with the person's own CLI login, a saved login that now names someone else ends the session", async () => {
  await run(localSource + `
    await initializeLocalAuth();
    await cli(['session']);
    // The person runs amp login as someone else: the next CLI call must not act for that account.
    fs.writeFileSync(process.env.CUE_CLI_SECRETS, JSON.stringify({'apiKey@https://ampcode.com/': 'fake-other-login'}));
    globalThis.fetch = async (url, init) => Response.json({ ok: true, result: { id: 'user_other' } });
    await assert.rejects(cli(['environment']), /authentication unavailable/);
    assert.throws(accountToken);
  `, localMode);
  // Amp can't be reached while the saved login changed (the CLI renewed it): that call fails, the session stays.
  await run(localSource + `
    await initializeLocalAuth();
    await cli(['session']);
    fs.writeFileSync(process.env.CUE_CLI_SECRETS, JSON.stringify({'apiKey@https://ampcode.com/': 'fake-owner-rotated'}));
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    await assert.rejects(cli(['environment']), /Account CLI failed/);
    assert.equal(accountToken(), 'fake-owner-key');
    globalThis.fetch = async () => Response.json({ ok: true, result: { id: 'user_owner' } });
    await cli(['session']);
    assert.equal(accountToken(), 'fake-owner-rotated');
  `, localMode);
  // Calls run at once all use the own login (2026-12-09: with the token first, the calls in flight failed, so catch-up did).
  await run(localSource + `
    await initializeLocalAuth();
    const all = await Promise.all([cli(['session']), cli(['session']), cli(['session'])]);
    for (const out of all) assert.equal(JSON.parse(out).home, process.env.HOME);
  `, localMode);
  // The CLI rewrites its saved login when it renews: a file caught half-written fails that one call, not the session.
  await run(localSource + `
    await initializeLocalAuth();
    fs.writeFileSync(process.env.CUE_CLI_SECRETS, '{"apiKey@https://ampc');
    await assert.rejects(cli(['session']), /Account CLI failed/);
    fs.writeFileSync(process.env.CUE_CLI_SECRETS, JSON.stringify({'apiKey@https://ampcode.com/': 'fake-owner-key'}));
    assert.equal(JSON.parse(await cli(['session'])).home, process.env.HOME);
  `, localMode);
  // Amp refuses the key and the CLI's renewal saves nothing new: the session ends, and no call or request goes on.
  await run(localSource + `
    await initializeLocalAuth();
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    await assert.rejects(authFetch('https://ampcode.com/api/internal'), /authentication unavailable/);
    assert.throws(accountToken);
    await assert.rejects(cli(['session']), /authentication unavailable/);
  `, localMode);
  // A saved login that expired between the CLI's renewals: Amp refuses it, the CLI renews it, and the session goes on
  // with the renewed token for the same person (2026-12-09: this ended the session and restarted the helper).
  await run(localSource + `
    await initializeLocalAuth();
    await cli(['session']);
    fs.writeFileSync(process.env.CUE_CLI_SECRETS, JSON.stringify({'apiKey@https://ampcode.com/': 'fake-owner-expired'}));
    fs.writeFileSync(path.join(process.env.HOME, 'renew-to'), 'fake-owner-renewed');
    globalThis.fetch = async (url, init) => {
      const auth = init.headers.get ? init.headers.get('Authorization') : init.headers.Authorization;
      return auth === 'Bearer fake-owner-expired' ? Response.json({}, { status: 401 }) : Response.json({ ok: true, result: { id: 'user_owner' } });
    };
    await cli(['environment']);
    assert.equal(accountToken(), 'fake-owner-renewed');
  `, localMode);
  // An environment key never falls back to the saved login.
  await run(`
    await initializeLocalAuth();
    await assert.rejects(cli(['session']), /Account CLI failed/);
  `, { ...localMode, AMP_API_KEY: 'fake-owner-key' });
});

test('local restart selects and verifies replacement instead of inheriting the previous owner', async () => {
  await run(localSource + `
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-replacement'}));
    globalThis.fetch=async(url,init)=>{
      assert.equal(url,'https://ampcode.com/api/internal?getUserInfo');assert.equal(init.redirect,'error');
      assert.equal(init.headers.Authorization,'Bearer fake-replacement');
      return Response.json({ok:true,result:{id:'user_other'}});
    };
    await initializeLocalAuth();assert.equal(await currentUserId(),'user_other');
    assert.equal(String(await cli(['selected-owner'])).trim(),'user_other');stopAccountAuth();
  `,localMode);
});

test('local identity failure/redirect/body bounds and stalled cancellation never establish an epoch', async () => {
  for(const response of [
    `Response.json({ok:true,result:{id:'user_owner'}},{status:302,headers:{Location:'https://other.test/'}})`,
    `Response.json({ok:true,result:{id:'not-a-user'}})`,
    `Response.json({ok:true,result:{}})`,
    `Response.json({ok:false,result:{id:'user_owner'}})`,
    `new Response('x'.repeat(65537))`,
  ]) await run(localSource + `
    globalThis.fetch=async(url,init)=>{assert.equal(url,'https://ampcode.com/api/internal?getUserInfo');assert.equal(init.redirect,'error');return ${response}};
    await assert.rejects(initializeLocalAuth(),/authentication unavailable/);assert.throws(freshToken);
    await assert.rejects(cli(['environment']));await assert.rejects(initializeLocalAuth());
  `,localMode);
  await run(localSource + `
    let release;globalThis.fetch=(url,init)=>{assert(init.signal instanceof AbortSignal);return new Promise(r=>release=r)};
    const pending=initializeLocalAuth();stopAccountAuth();release(Response.json({ok:true,result:{id:'user_owner'}}));
    await assert.rejects(pending);assert.throws(freshToken);
  `,localMode);
});

test('local refusal never adopts a replaced credential; rejects late HTTP bodies and child completions', async () => {
  for(const status of [401,403]) await run(localSource + `
    await initializeLocalAuth();
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-other-owner'}));
    let body;let reads=0;
    globalThis.fetch=async(url,init)=>{
      assert.equal(init.headers.get('Authorization'),'Bearer fake-owner-key');reads++;
      if(reads===1)return {ok:true,status:200,json:()=>new Promise(r=>body=r)};
      return Response.json({}, {status:${status}});
    };
    const late=amp.sidebar();await new Promise(r=>setImmediate(r));
    const child=cli(['hang']);const childRejected=assert.rejects(child,/authentication unavailable/);
    await assert.rejects(authFetch('https://ampcode.com/api/internal'),/authentication unavailable/);
    body({ok:true,result:{recentThreads:[{id:'T-late-private'}]}});
    await assert.rejects(late,/authentication unavailable/);await childRejected;
    assert.equal(reads,3);assert.throws(freshToken);await assert.rejects(initializeLocalAuth());
  `,{ ...localMode, AMP_API_KEY: 'fake-owner-key' });
});

test('local identity deadline terminates a stalled body without establishing a credential epoch', {timeout:15000}, async () => {
  await run(localSource + `
    const keepAlive=setInterval(()=>{},1000);
    globalThis.fetch=async(url,init)=>new Response(new ReadableStream({start(body){
      body.enqueue(new TextEncoder().encode('{"ok":true,"result":'));
      init.signal.addEventListener('abort',()=>body.error(init.signal.reason),{once:true});
    }}));
    try {
      const started=Date.now();await assert.rejects(initializeLocalAuth(),/authentication unavailable/);
      assert(Date.now()-started>=9000);assert(Date.now()-started<13000);
      assert.throws(freshToken);await assert.rejects(cli(['environment']));
    } finally {clearInterval(keepAlive)}
  `,localMode);
});

test('local actor epoch preserves history and renewal, rejects late events and never replays mutations', async () => {
  await run(localSource + actorSetup.replace('await initializeAccountAuth();','await initializeLocalAuth();') + `
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-other-owner'}));
    let issued;
    globalThis.fetch=async(url,init)=>{issued=init.headers.get('Authorization');return Response.json({wsToken:'fake-same-owner-actor'})};
    await renew();assert.equal(issued,'Bearer fake-owner-key');
    globalThis.actorDrop=true;
    await assert.rejects(socket.call(s=>s.send('only one attempt','smart')),/socket closed/);
    assert.equal(globalThis.actorMessages.filter(m=>m.method==='client_append_user_msg').length,1);
    let events=0;socket.subscribe(()=>events++);stopAccountAuth();
    globalThis.actorSocket.emit('message',Buffer.from(JSON.stringify({method:'message_added',params:{message:{content:[{text:'LATE-PRIVATE'}]}}})));
    assert.equal(events,0);assert.deepEqual(socket.log,[]);assert.equal(socket.preview,null);
    assert.throws(freshToken);await assert.rejects(socket.open());socket.close();
  `,{ ...localMode, AMP_API_KEY: 'fake-owner-key' });
});

test('M6: an authenticated owner can configure and reset a character before the first ask', async () => {
  await run(`
    await initializeAccountAuth();
    globalThis.fetch = async () => assert.fail('Settings must stay local');
    const request = async (value, expected = 200) => {
      const req = value === undefined ? [] : [Buffer.from(JSON.stringify(value))];
      Object.assign(req, { url: '/api/cue/character', method: value === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' } });
      let status, body;
      await handleApi(req, { setHeader() {}, writeHead(code) { status = code; }, end(data) { body = JSON.parse(data); } });
      assert.equal(status, expected, JSON.stringify(body));
      return body.character;
    };
    assert.equal(await request(), null);
    const custom = { name: 'Finch', style: 'warm', voice: 'local-only' };
    await request(custom);
    await request({ ...custom, provider: 'puck' }, 400);
    await request({ ...custom, style: 'send to worker' }, 400);
    assert.deepEqual(await request(), custom);
    await request(null);
    assert.equal(await request(), null);
    stopAccountAuth();
  `, {}, true);
});

test('verified local HTTP/WS/SSE enforce one epoch through refusal, including held JSON/media completion', async () => {
  await run(localSource + `
    const http=await import('node:http');const {once}=await import('node:events');
    await initializeLocalAuth();
    noteThreads([{id:'T-fake',messageCount:1,v:17}]);
    globalThis.fetch=async(url,init)=>{
      assert.equal(init.headers.get('Authorization'),'Bearer fake-owner-key');
      if(url.endsWith('/api/thread-actors'))return Response.json({wsToken:'fake-actor-key'});
      return Response.json({ok:true,result:{messages:[{role:'user',protocolMessageID:'M-original',content:[{type:'text',text:'Authorized history'}]}],nextMessageIndex:null}});
    };
    const server=http.createServer((q,r)=>handleApi(q,r));
    server.on('upgrade',(q,s,h)=>wss.handleUpgrade(q,s,h,ws=>wss.emit('connection',ws,q)));
    await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
    const get=url=>new Promise((resolve,reject)=>{
      http.get({host:'127.0.0.1',port,path:url},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));}).on('error',reject);
    });
    let release;route('GET','/held-epoch',()=>new Promise(r=>release=r));
    const initial=await get('/api/settings');assert.equal(initial.status,200);
    const tuple=JSON.parse(initial.headers['x-cue-recovery-scope']);assert.equal(tuple[0],'user_owner');
    const st=JSON.parse((await get('/api/status')).body);assert.deepEqual(st.authentication,{ownerId:'user_owner',credentialPolicy:'restart-only'});
    fs.writeFileSync(process.env.CUE_CLI_SECRETS,JSON.stringify({'apiKey@https://ampcode.com/':'fake-other-owner'}));
    assert.equal((await get('/api/settings')).headers['x-cue-recovery-scope'],initial.headers['x-cue-recovery-scope']);
    const ws=new BrowserSocket('ws://127.0.0.1:'+port+'/ws?thread=T-fake');let frames=[];
    ws.on('message',raw=>frames.push(JSON.parse(raw.toString())));await once(ws,'open');
    while(!frames.some(f=>f.type==='events' && f.events.some(e=>e.method==='cue_resumed')))await new Promise(r=>setTimeout(r,5));
    const stream=await new Promise(resolve=>http.get({host:'127.0.0.1',port,path:'/api/events'},resolve));let events='';stream.on('data',c=>events+=c);
    const ended=once(stream,'end');
    const pending=get('/api/held-epoch');while(!release)await new Promise(r=>setTimeout(r,5));
    let image;globalThis.fetch=async()=>({ok:true,status:200,headers:new Headers({'content-type':'image/png'}),arrayBuffer:()=>new Promise(r=>image=r)});
    const media=get('/api/media?url='+encodeURIComponent('https://ampcode.com/user-content/attachments/fake-image.png'));
    while(!image)await new Promise(r=>setTimeout(r,5));
    const closed=once(ws,'close');stopAccountAuth();release({private:'late private JSON'});image(Buffer.from('late private image'));
    const late=await pending;assert.equal(late.status,503);assert.equal(JSON.parse(late.body).code,'ACCOUNT_ACCESS_UNAVAILABLE');assert(!late.body.includes('late private JSON'));
    const photo=await media;assert.equal(photo.status,503);assert(!photo.body.includes('late private image'));
    await ended;assert(events.includes('event: access-refused'));
    await closed;assert(frames.some(f=>f.type==='error' && f.status===403));
    const count=frames.length;globalThis.actorSocket.emit('message',Buffer.from(JSON.stringify({method:'message_added',params:{message:{content:[{text:'LATE-PRIVATE'}]}}})));
    await new Promise(r=>setImmediate(r));assert.equal(frames.length,count);
    assert.equal((await get('/api/settings')).status,503);
    server.closeAllConnections();await new Promise(r=>server.close(r));wss.close();
  `,{ ...localMode, AMP_API_KEY: 'fake-owner-key' },true);
});

test('authenticated coordinator HTTP reservations reauthorize discovery and never expose a dispatch route', async () => {
  await run(localSource + `
    const http=await import('node:http');
    await initializeLocalAuth();
    let allowed=true, reads=0, mutations=0, streaming=true;
    noteThreads([{id:'T-original',messageCount:1,v:17},{id:'T-source',messageCount:1,v:4}]);
    globalThis.fetch=async(url,init)=>{
      assert.equal(init.headers.get('Authorization'),'Bearer fake-owner-key');
      const body=JSON.parse(init.body);reads++;
      if(body.method==='listThreads') return Response.json({ok:true,result:{threads:[{id:'T-original',creatorUserID:allowed?'user_owner':'user_other',agentMode:'puck',messageCount:1,created:1,archived:false}]}});
      if(body.method==='listSidebarRecentThreads') return Response.json({ok:true,result:{recentThreads:[]}});
      if(body.method==='getThreadMessagesPage') return Response.json({ok:true,result:{messages:[{role:'user',protocolMessageID:'M-source-exact',content:[{type:'text',text:'Current source'}]},{role:'assistant',protocolMessageID:'M-later',state:{type:streaming?'streaming':'complete'},content:[]}],nextMessageIndex:null}});
      mutations++;throw new Error('Unexpected upstream effect');
    };
    const server=http.createServer((q,r)=>handleApi(q,r));
    await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
    const request=(method,url,body)=>new Promise((resolve,reject)=>{
      const q=http.request({host:'127.0.0.1',port,path:'/api/'+url,method,headers:{'Content-Type':'application/json'}},r=>{let text='';r.on('data',c=>text+=c);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,body:JSON.parse(text)}));});q.on('error',reject);q.end(body===undefined?undefined:JSON.stringify(body));
    });
    const op={id:'operation-http-00001',topic:'topic-http-00000001',recipient:'T-original',text:'Preserve 17 findings, not the 3 private comments.',source:{thread:'T-source',message:'M-source-exact'}};
    try {
      delete process.env.CUE_COORDINATOR_OPERATIONS;
      assert.equal((await request('GET','coordinator/operations')).status,501);
      assert.equal((await request('GET','coordinator')).body.conversations[0].id,'T-original','current owner Puck remains discoverable');
      process.env.CUE_COORDINATOR_OPERATIONS='1';
      const initial=await request('GET','coordinator/operations');assert.equal(initial.status,200);assert.equal(initial.body.dispatchEnabled,false);assert.equal(initial.body.boundaryAcknowledged,false);
      const reserve=value=>request('POST','coordinator/operations',{generation:initial.body.generation,reservation:value});
      assert.equal((await request('POST','coordinator/operations',{generation:'stale',reservation:op})).status,409);
      const a=await reserve(op);assert.equal(a.status,200);assert.equal(a.body.state,'reserved');
      const b=await reserve(op);assert.equal(b.body.messageId,a.body.messageId);
      assert.equal((await request('GET','coordinator/operations')).body.operations[0].id,op.id,'HTTP discovery during source streaming');
      streaming=false;assert.equal((await request('GET','coordinator/operations')).body.operations[0].id,op.id,'HTTP discovery after source completion');streaming=true;
      assert.equal((await reserve({...op,text:'Changed decision'})).status,409);
      assert.equal((await reserve({...op,attachments:[]})).status,400);
      assert.equal((await reserve({...op,ownerId:'user_other'})).status,400);
      assert.equal((await reserve({...op,text:'x'.repeat(262145)})).status,413);
      assert.equal((await request('POST','coordinator/operations/acknowledge',{generation:'stale'})).status,409);
      assert.equal((await request('POST','coordinator/operations/acknowledge',{generation:initial.body.generation})).status,200);
      assert.equal((await request('POST','coordinator/operations/'+op.id+'/dispatch',{})).status,404);
      const before=reads;allowed=false;
      assert.deepEqual((await request('GET','coordinator')).body.conversations,[],'a search hit cannot override verified foreign ownership');
      const denied=await request('GET','coordinator/operations');assert.equal(denied.status,404);assert(!JSON.stringify(denied.body).includes(op.text));assert(reads>before);
      allowed=true;assert.equal((await request('POST','coordinator/operations/'+op.id+'/cancel',{})).body.state,'cancelled');
      stopAccountAuth();assert.equal((await request('GET','coordinator/operations')).status,503);
      assert.equal(mutations,0);assert.equal(globalThis.actorMessages?.filter(m=>m.method==='client_append_user_msg').length??0,0);
    } finally {server.closeAllConnections();await new Promise(r=>server.close(r));wss.close();}
  `,localMode,true);
});

test('verified coordinator adapter pins actor identity, reconciles exact user receipts and never replays ambiguous effects', async () => {
  await run(localSource + `
    await initializeLocalAuth();process.env.CUE_COORDINATOR_OPERATIONS='1';
    noteThreads([{id:'T-original',messageCount:1,v:17},{id:'T-drop',messageCount:1,v:19},{id:'T-source',messageCount:1,v:4}]);
    let role='user', wrong=false, creations=0, streaming=true, sourceMissing=false, denied=false, sourceDenied=false, identityRefused=false, sourceRole='user', receiptMissing=false;
    globalThis.fetch=async(url,init)=>{
      assert.equal(init.headers.get('Authorization'),'Bearer fake-owner-key');
      if(url.endsWith('/api/thread-actors')){
        const params=JSON.parse(init.body);
        if(params.executorType){creations++;throw new Error('creation response lost');}
        return Response.json({wsToken:'fake-owner-actor-key'});
      }
      const {method,params}=JSON.parse(init.body);
      if(method==='getUserInfo') return identityRefused?Response.json({ok:false},{status:401}):Response.json({ok:true,result:{id:'user_owner'}});
      if(method==='listThreads') return Response.json({ok:true,result:{threads:[{id:params.threadIDs[0],creatorUserID:denied?'user_other':'user_owner',agentMode:'puck',created:1,archived:false}]}});
      assert.equal(method,'getThreadMessagesPage');
      if(params.thread==='T-source'&&sourceDenied) return Response.json({ok:false},{status:403});
      const receipts=params.thread==='T-source'||receiptMissing?[]:(globalThis.actorMessages??[]).filter(m=>m.method==='client_append_user_msg').map(m=>({role,state:{type:'complete'},protocolMessageID:wrong?'M-not-the-operation':m.params.messageId,content:m.params.content}));
      const messages=[...(sourceMissing?[]:[{role:sourceRole,protocolMessageID:'M-source-exact',content:[{type:'text',text:'Authorized source'}]}]),...receipts,{role:'assistant',protocolMessageID:'M-later-reply',state:{type:streaming?'streaming':'complete'},content:[]}];
      const end=params.fromIndex+Math.min(1,params.limit);
      return Response.json({ok:true,result:{messages:messages.slice(params.fromIndex,end),nextMessageIndex:end<messages.length?end:null}});
    };
    const operations=coordinatorOperations();const discovery=await operations.discover();operations.acknowledge(discovery.generation);
    const input=(id,recipient)=>({id,topic:'topic-'+id,recipient,text:'Review the 17 selected public findings.',source:{thread:'T-source',message:'M-source-exact'}});
    try {
      assert.deepEqual(await loadHistory('T-source',()=>{}),{version:0,events:[]},'streaming replay still defers to socket');
      const unsent=await operations.reserve(input('adapter-streaming-00001','T-original'));
      assert.equal((await operations.discover()).operations.length,1,'busy source remains discoverable');
      assert.equal((await operations.cancel(unsent.id)).state,'cancelled','busy source permits known-unsent cancellation');
      sourceMissing=true;
      await assert.rejects(operations.reserve(input('adapter-missing-000001','T-original')),e=>e.status===404);
      await assert.rejects(operations.discover(),e=>e.status===404,'missing source blocks recovery rather than hiding rows');
      sourceMissing=false;sourceRole='info';
      await assert.rejects(operations.discover(),e=>e.status===404,'compaction info cannot satisfy an exact source');
      sourceRole='user';denied=true;
      await assert.rejects(operations.discover(),e=>e.status===404,'foreign recipient remains inaccessible during streaming');
      denied=false;
      const first=await operations.reserve(input('adapter-operation-00001','T-original'));
      assert.equal((await operations.dispatch(first.id)).state,'received');
      const sent=globalThis.actorMessages.filter(m=>m.method==='client_append_user_msg');assert.equal(sent.length,1);assert.equal(sent[0].params.messageId,first.messageId);assert.equal(sent[0].params.agentMode,'puck');
      globalThis.actorDrop=true;const dropped=await operations.reserve(input('adapter-operation-00002','T-drop'));
      assert.equal((await operations.dispatch(dropped.id)).state,'unconfirmed');
      await operations.dispatch(dropped.id);assert.equal(globalThis.actorMessages.filter(m=>m.method==='client_append_user_msg').length,2);
      receiptMissing=true;assert.equal((await operations.reconcile(dropped.id)).state,'unconfirmed','absence does not establish non-delivery');receiptMissing=false;
      role='assistant';assert.equal((await operations.reconcile(dropped.id)).state,'unconfirmed','assistant ID is not a user receipt');
      role='user';wrong=true;assert.equal((await operations.reconcile(dropped.id)).state,'unconfirmed','matching body is not an exact actor ID');
      wrong=false;denied=true;
      await assert.rejects(operations.reconcile(dropped.id),e=>e.status===404,'receipt cannot bypass recipient authority');
      denied=false;assert.equal((await operations.reconcile(dropped.id)).state,'received','exact user receipt survives later assistant streaming');
      streaming=false;
      assert((await loadHistory('T-source',()=>{})).events.length>0,'completed replay remains available');
      assert.equal((await operations.reconcile(dropped.id)).state,'received','completion does not change the receipt');
      assert.equal((await operations.discover()).operations.length,3,'unchanged sources survive completion');
      const unknown=await operations.reserve(input('adapter-operation-00003',null));assert.equal((await operations.dispatch(unknown.id)).state,'unconfirmed');
      const another=await operations.reserve(input('adapter-operation-00004',null));assert.equal((await operations.dispatch(another.id)).state,'reserved');assert.equal(creations,1);
      assert.equal(globalThis.actorMessages.filter(m=>m.method==='client_append_user_msg').length,2);
      sourceDenied=true;
      await assert.rejects(operations.discover(),e=>e.status===404,'a refused source fails without replay/cache fallback while the identity is confirmed');
      identityRefused=true;
      await assert.rejects(operations.discover(),e=>e.status===503,'a refusal the identity check confirms stops verified authentication');
      sourceDenied=false;identityRefused=false;
      await assert.rejects(operations.discover(),e=>e.status===503,'terminal refusal cannot revive cached authorization');
    } finally {stopAccountAuth();operations.close();wss.close();}
  `,localMode,true);
});
