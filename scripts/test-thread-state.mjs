// Real Svelte compilation; fake WebSockets and time, no account/network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { transform, build } from 'esbuild';
import { compileModule } from 'svelte/compiler';

test('draft recovery never attributes legacy text and isolates fresh owner/helper pages', async t => {
  const bundled = await build({ stdin: { contents: `export {api,store} from './ui/lib/api.ts'; export {onAccessRefused} from './ui/lib/access.ts'; export {CoordinatorRecovery} from './ui/lib/coordinator-recovery.ts';`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', platform: 'browser', define: { 'import.meta.env.BASE_URL': JSON.stringify('/'), 'import.meta.env.VITE_CUE_PREVIEW': 'false', 'import.meta.env.VITE_CUE_BROWSER_SPEECH': 'false' } });
  let page = 0;
  const fresh = () => import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text + `\n// page ${page++}`).toString('base64')}`);
  const data = new Map([['cue:/:compose:T-private', 'Unattributed legacy']]);
  for (const [key,value] of Object.entries({ location: { search: '' }, sessionStorage: {removeItem() {}}, localStorage: new Proxy({ getItem: key => data.get(key) ?? null, setItem: (key,value) => data.set(key,value), removeItem: key => data.delete(key) }, {ownKeys: () => [...data.keys()], getOwnPropertyDescriptor: () => ({configurable:true,enumerable:true})}) })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{ configurable:true, value });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; });
  }
  let owner = 'owner-a', helper = 'helper-a', kind = 'personal', status = 200;
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status, headers: { 'X-Cue-Recovery-Scope': JSON.stringify([owner, kind, helper, '/']) } }));
  const a = await fresh();
  assert.equal(a.store.get('compose:T-private'), null);
  a.store.set('compose:T-private', 'Must not write before verification');
  assert.equal(data.size, 1);
  status = 500;
  await assert.rejects(a.api('settings'));
  assert.equal(a.store.get('compose:T-private'), null, 'failed first replies cannot authorize browser restoration');
  status = 200;
  await a.api('settings');
  assert.equal(a.store.get('compose:T-private'), null, 'a matching page cannot attribute a legacy value');
  a.store.set('compose:T-private', 'Private owner A');
  const drafts = { 'compose:T-private': 'Private owner A', 'compose:new': 'New Chat draft', 'puck:new': 'Personal Puck draft', 'shaper:text': 'Shaper request draft' };
  for (const [key, text] of Object.entries(drafts)) a.store.set(key, text);
  const same = await fresh(); await same.api('settings');
  for (const [key, text] of Object.entries(drafts)) assert.equal(same.store.get(key), text, `same verified owner/helper restores ${key}`);
  owner = 'owner-b';
  const b = await fresh(); await b.api('settings');
  for (const key of Object.keys(drafts)) assert.equal(b.store.get(key), null, `a different verified owner cannot restore ${key}`);
  b.store.set('compose:T-private', 'Private owner B');
  owner = 'owner-a'; helper = 'helper-b';
  const replacement = await fresh(); await replacement.api('settings');
  for (const key of Object.keys(drafts)) assert.equal(replacement.store.get(key), null, `a different helper cannot restore ${key}`);
  helper = 'helper-a';
  await assert.rejects(replacement.api('settings'), /owner or helper changed/);
  replacement.store.set('compose:T-private', 'Late write');
  assert.equal(data.get('cue:/:compose:T-private'), 'Unattributed legacy');
  assert.equal(a.store.get('compose:T-private'), 'Private owner A');

  const recovery = new a.CoordinatorRecovery({scope:{kind:'personal',ownerId:owner},helperId:helper}, message => assert.fail(message));
  const old = {text:'Stored earlier',selection:{start:2,end:8,direction:'backward'},place:null};
  recovery.write('T-private', old); recovery.retain('T-private', old);
  recovery.write('T-private',{text:'Newer current',selection:null,place:null});
  const reopened = new a.CoordinatorRecovery({scope:{kind:'personal',ownerId:owner},helperId:helper}, message => assert.fail(message));
  assert.equal(reopened.read('T-private').text, 'Newer current');
  assert.deepEqual(reopened.earlier('T-private'), [old]);
  reopened.purge(); reopened.retain('T-private',old); reopened.write('T-private',old);
  assert.deepEqual(reopened.earlier('T-private'), []);
  assert.equal(data.has(reopened.key),false);

  const retainedA = new a.CoordinatorRecovery({scope:{kind:'personal',ownerId:'owner-a'},helperId:'helper-a'}, message => assert.fail(message));
  retainedA.write('T-private',old);
  const retainedB = new b.CoordinatorRecovery({scope:{kind:'personal',ownerId:'owner-b'},helperId:'helper-a'}, message => assert.fail(message));
  retainedB.write('T-private',{...old,text:'Owner B coordinator'});
  assert.equal(data.has(retainedA.key),true,'opening another owner never deletes the first owner recovery');
  a.onAccessRefused((_message,scope) => a.store.clearProtected(scope));
  status = 403;
  await assert.rejects(a.api('settings'));
  assert.equal(data.has(retainedA.key),false,'refusal purges current-scope coordinator storage without a mounted coordinator');
  assert(![...data.values()].includes('Private owner A'),'refusal purges current owner ordinary payload');
  assert.equal(b.store.get('compose:T-private'),'Private owner B','refusal preserves unrelated ordinary payload');
  assert.equal(JSON.parse(data.get(retainedB.key)).drafts['T-private'].text,'Owner B coordinator','refusal preserves unrelated coordinator payload');
  assert.equal(data.get('cue:/:compose:T-private'),'Unattributed legacy','refusal does not claim unscoped legacy bytes');
  kind = 'workspace'; status = 200;
  const workspace = await fresh();
  await assert.rejects(workspace.api('settings'),/personal recovery scope/);
  assert.equal(workspace.store.get('compose:T-private'),null,'unsupported workspace cannot authorize personal recovery');
});

const source = (await readFile(new URL('../ui/lib/thread.svelte.ts', import.meta.url), 'utf8'))
  .replace("import { BASE, wsUrl } from './api.ts';", "const BASE = '/'; const wsUrl = path => 'ws://fixture.test/' + path;");
const js = await transform(source, { loader: 'ts' });
const compiled = compileModule(js.code, { filename: 'thread.svelte.js', generate: 'client' });
const bundle = await build({ stdin: { contents: compiled.js.code, resolveDir: fileURLToPath(new URL('../ui/lib/', import.meta.url)) }, bundle: true, write: false, format: 'esm', platform: 'browser' });
const { ThreadState } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('a conflicting snapshot or closure cannot present an ambiguous dialog', () => {
  const state = new ThreadState('T-dialog');
  const send = (event, data) => state.apply('plugin_message', { message: { event: `plugin.ui.${event}`, data } });
  const a = { requestId: 'a', method: 'ui.confirm', status: 'pending' };
  const b = { ...a, requestId: 'b' };
  send('snapshot', { requests: [null, a, b, { ...a, method: 'ui.input' }] });
  assert.deepEqual(state.dialogs.map(d => d.requestId), ['b']);
  send('snapshot', { requests: [a, b] });
  assert.equal(state.dialogs.length, 2);
  send('request_removed', { requestId: 'b', request: a });
  assert.equal(state.dialogs.length, 0);
});

test('closing a reader cancels reconnection and rejects late events from its old subscription', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.WebSocket;
  const sockets = [];
  globalThis.WebSocket = class {
    constructor() { sockets.push(this); }
    close() { this.onclose?.(); }
  };
  t.after(() => { globalThis.WebSocket = original; });
  const state = new ThreadState('T-reader');
  const message = id => ({ data: JSON.stringify({ type: 'event', event: { method: 'message_added', params: { message: { messageId: id, role: 'assistant', content: [{ type: 'text', text: id }] } } } }) });
  state.connect();
  const old = sockets[0];
  old.onopen();
  old.onmessage(message('M-visible'));
  assert.deepEqual(state.messages.map(m => m.id), ['M-visible']);
  old.onclose();
  state.close();
  t.mock.timers.tick(1501);
  assert.equal(sockets.length, 1, 'a closed reader must not reopen a network subscription');
  old.onmessage(message('M-late'));
  assert.deepEqual(state.messages.map(m => m.id), ['M-visible'], 'closed readers must reject old-scope events');
  state.connect();
  const current = sockets[1];
  current.onopen();
  old.onclose();
  old.onmessage(message('M-old-after-reopen'));
  old.onmessage({ data: JSON.stringify({ type: 'error', status: 403, error: 'Late old refusal' }) });
  assert.equal(state.connected, true, 'an old socket must not disconnect its replacement');
  assert.equal(state.error, null, 'late failures must not invalidate the replacement reader');
  assert.equal(state.errorStatus, null);
  current.onmessage(message('M-current'));
  assert.deepEqual(state.messages.map(m => m.id), ['M-visible', 'M-current']);
  current.onmessage({ data: JSON.stringify({ type: 'error', error: 'Temporary source failure' }) });
  assert.equal(state.error, 'Temporary source failure');
  assert.equal(state.errorStatus, null, 'an untyped read failure is not an authorization refusal');
  assert.deepEqual(state.messages.map(m => m.id), ['M-visible', 'M-current'], 'a read failure retains loaded history');
  current.onmessage({ data: JSON.stringify({ type: 'error', status: 403, error: 'Access refused' }) });
  assert.equal(state.errorStatus, 403, 'confirmed refusal remains distinguishable from transport failure');
  current.onmessage({ data: JSON.stringify({ type: 'events', events: [] }) });
  assert.equal(state.error, null);
  assert.equal(state.errorStatus, null, 'a successful refresh clears the old error classification');
  assert.equal(state.complete, true);
  current.onclose();
  assert.equal(state.complete, false, 'cached controls are not fresh history');
  t.mock.timers.tick(1501);
  assert.equal(sockets.length, 3, 'an open reader still reconnects after an ordinary disconnect');
  state.close();
});
