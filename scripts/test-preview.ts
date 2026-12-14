/** Real isolated HTTP/WS server. Synthetic proxy identity, no Amp credentials or writes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { previewAccess } from '../server/preview-access.ts';
import { orderedWork, waitingQuestions, workStatus } from '../ui/lib/coordinator.ts';
import { coordinatorIdentity } from '../server/coordinator-identity.ts';
import { puckConversation } from '../server/sidebar.ts';
import { amp } from '../server/amp/internal.ts';

test('exact older Puck lookup requires current owner, exact ID, Puck mode and accessible source', async t => {
  const id = `T-${crypto.randomUUID()}`;
  const valid = { id, creatorUserID: 'user_test', agentMode: 'puck', title: 'Older concern', created: Date.parse('2026-10-01T12:00:00Z'), archived: false };
  let row: any = valid;
  let source: any = { messages: [] };
  t.mock.method(amp, 'threads', async () => ({ threads: row ? [row] : [] }));
  t.mock.method(amp, 'messagesPage', async () => { if (source instanceof Error) throw source; return source; });
  for (const denied of [null, { ...valid, id: 'T-wrong' }, { ...valid, creatorUserID: 'user_other' }, { ...valid, creatorUserID: undefined }, { ...valid, agentMode: 'project-puck' }, { ...valid, archived: true }]) {
    row = denied;
    assert.equal(await puckConversation(id, 'user_test'), null);
  }
  row = valid;
  source = new Error('Current source access cannot be verified');
  await assert.rejects(puckConversation(id, 'user_test'), /cannot be verified/);
  source = { messages: [{ content: [{ text: '<sideview_editor>private editor</sideview_editor>' }] }] };
  assert.equal(await puckConversation(id, 'user_test'), null);
  row = { ...valid, id: `T-${crypto.randomUUID()}` };
  source = { messages: [] };
  assert.deepEqual(await puckConversation(row.id, 'user_test'), { id: row.id, title: 'Older concern', updatedAt: '2026-10-01T12:00:00.000Z', pinned: false });
  source = new Error('Current access was removed after the previous read');
  await assert.rejects(puckConversation(row.id, 'user_test'), /access was removed/);
});

test('local coordinator identity survives recreation and corrupt identity fails closed', () => {
  const directory = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/coordinator-identity-test-'));
  const first = coordinatorIdentity(directory);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(coordinatorIdentity(directory), first);
  assert.equal(fs.statSync(path.join(directory, 'coordinator-identity-v1.json')).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(directory, 'coordinator-identity-v1.json'), '{broken');
  assert.throws(() => coordinatorIdentity(directory));
});

test('arrival ordering deduplicates IDs, breaks time ties and puts unknown times last', () => {
  const rows = [
    { id: 'unknown-z', updatedAt: 'not a timestamp' },
    { id: 'b', updatedAt: '2026-12-02T09:00:00-07:00' },
    { id: 'a', updatedAt: '2026-12-02T16:00:00Z' },
    { id: 'old', updatedAt: '2026-11-20T18:30:00Z' },
    { id: 'unknown-a', updatedAt: '' },
    { id: 'b', updatedAt: '2026-12-02T09:00:00-07:00' },
  ];
  assert.deepEqual(orderedWork(rows).map(row => row.id), ['a', 'b', 'old', 'unknown-a', 'unknown-z']);
  assert.equal(rows.length, 6, 'ordering must not mutate the loaded data');
});

test('preview refuses missing configuration', () => {
  for (const [url, owner] of [[undefined, 'user_test'], ['https://preview.test', undefined], ['http://preview.test', 'user_test']]) {
    assert.throws(() => previewAccess(url, owner));
  }
});

test('owner-only HTTP, CSRF, WS/HMR and fake-only contracts', { timeout: 30000 }, async t => {
  const allocator = http.createServer();
  allocator.listen(0, '127.0.0.1');
  await once(allocator, 'listening');
  const port = (allocator.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(resolve => allocator.close(() => resolve()));
  const host = 'preview.test';
  const origin = `https://${host}`;
  const headers: Record<string, string> = { Host: host, 'X-Amp-User-ID': 'user_test', 'X-Amp-Authenticated': 'amp-user=yes, workspace-member=no, collaborator=yes' };
  const child = spawn(process.execPath, ['scripts/preview.mjs', '--isolated'], {
    env: { PATH: process.env.PATH, PORT: String(port), PUBLIC_URL: origin, CUE_PREVIEW_OWNER_ID: 'user_test', AMP_API_KEY: 'test-must-not-be-inherited' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  t.after(async () => { child.kill(); await once(child, 'exit'); });
  const request = (path: string, options: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers ?? headers }, res => {
      let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on('error', reject); req.end(options.body);
  });
  for (let i = 0; ; i++) {
    try { if ((await request('/healthz')).status === 200) break; } catch {}
    if (child.exitCode !== null || i > 100) throw new Error(`Preview failed to start: ${logs}`);
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal((await request('/api/status')).status, 200);
  const coordinator = JSON.parse((await request('/api/coordinator')).body);
  const readScope = (await request('/api/coordinator')).headers['x-cue-recovery-scope'];
  assert.deepEqual(JSON.parse(String(readScope)), ['user_test', 'personal', coordinator.helperId, '/']);
  assert.deepEqual(coordinator.scope, { kind: 'personal', ownerId: 'user_test' });
  assert.equal(coordinator.coverage.complete, false);
  assert.equal(coordinator.coverage.loaded, coordinator.work.length);
  const recentIDs = orderedWork(coordinator.work).slice(0, 3).map(row => row.id);
  const oldWait = coordinator.work.find((row: any) => row.id === 'T-preview-wait');
  assert.equal(oldWait.waitingOnInput, true);
  assert.deepEqual(workStatus(oldWait), { label: 'Waiting for input', detail: 'Include private reviewer comments?' });
  assert.deepEqual(workStatus({ ...oldWait, asking: null }), { label: 'Idle', detail: null });
  assert.equal(workStatus({ ...oldWait, state: 'error' }).label, 'Error');
  const linked = { ...oldWait, ownerId: coordinator.scope.ownerId, startedBy: 'T-space' };
  const space = { ...linked, id: 'T-space', kind: 'space', title: 'Editorial', model: null, startedBy: null };
  const work = [space, linked, { ...linked, id: 'T-archived', archived: true }, { ...linked, id: 'T-matched' },
    { ...linked, id: 'T-foreign', ownerId: 'other' }, { ...linked, id: 'T-puck', model: 'puck' },
    { ...linked, id: 'T-old', asking: null }, { ...linked, id: 'T-subagent', model: 'subagent' }];
  const waiting = waitingQuestions({ ...coordinator, work }, row => row.id === 'T-matched');
  assert.deepEqual(waiting.map(w => [w.id, w.parentTitle]), [[oldWait.id, 'Editorial'], ['T-puck', 'Editorial'],
    ['T-space', undefined], ['T-subagent', 'Editorial']]);
  assert(!recentIDs.includes(oldWait.id), 'the oldest unresolved wait must remain recoverable beyond the sample');
  assert.equal(coordinator.work.find((row: any) => row.id === 'T-preview-field').waitingOnInput, null);
  assert.equal(coordinator.work.find((row: any) => row.id === 'T-preview-error').state, 'error');
  for (const path of ['/', '/api/sidebar', '/api/coordinator', '/api/events', '/@vite/client', '/lib/api.ts']) {
    for (const bad of [
      { Host: host },
      { ...headers, 'X-Amp-User-ID': 'user_someoneelse' },
      { ...headers, 'X-Amp-Authenticated': 'amp-user=yes, workspace-member=yes, collaborator=no' },
      { ...headers, Host: 'evil.test' },
      { ...headers, Origin: 'https://evil.test' },
      { ...headers, 'X-Amp-User-ID': ['user_test', 'user_someoneelse'] },
    ]) assert.equal((await request(path, { headers: bad })).status, 403, path);
  }
  const post = { ...headers, Origin: origin, 'Content-Type': 'application/json' };
  for (const path of ['//[', '/%zz', 'https://evil.test/api/status', '/__open-in-editor/../anything', '/__open-in-editor/%2e%2e/anything']) {
    assert.equal((await request(path)).status, 400);
    assert.equal((await request(path, { headers: { ...headers, Origin: origin, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } })).status, 400);
    assert.equal((await request('/api/status')).status, 200, 'malformed input must not terminate the server');
  }
  for (const path of ['/__open-in-editor', '/__open-in-editor/anything', '/__open%2din-editor', '/__OPEN-IN-EDITOR', '/__Open-In-Editor']) {
    assert.equal((await request(path, { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } })).status, 403);
  }
  for (const bad of [headers, { ...post, Origin: 'null' }, { ...post, Origin: 'http://preview.test' }, { ...post, 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await request('/api/chats', { method: 'POST', headers: bad, body: '{"text":"forbidden"}' })).status, 403);
  }
  assert.equal((await request('/api/chats', { method: 'POST', headers: { ...post, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await request('/api/chats', { method: 'POST', headers: post, body: JSON.stringify({ text: 'x'.repeat(17000) }) })).status, 413);
  for (const path of ['/api/voice/start', '/api/projects', '/api/update/apply', '/api/runner/dirs', '/api/puck']) {
    assert.equal((await request(path, { method: 'POST', headers: post, body: '{}' })).status, 501);
  }
  assert.equal((await request('/api/settings', { method: 'POST', headers: post, body: '{"editing":true}' })).status, 501);
  const { generation, record } = JSON.parse((await request('/api/cue')).body);
  const turn = { ask: null, generation, revision: record.revision, text: 'I am weighing the tradeoffs.' };
  const discuss = (provider?: string) => request('/api/cue/discussion', { method: 'POST', headers: post,
    body: JSON.stringify({ ...turn, id: crypto.randomUUID(), provider }) });
  assert.equal((await discuss()).status, 400);
  const reply = await discuss('puck');
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body).map((line: { role: string }) => line.role), ['user', 'agent']);
  const created = await request('/api/chats', { method: 'POST', headers: post, body: '{"text":"A fixture message","where":"orb"}' });
  assert.equal(created.status, 200);
  const id = JSON.parse(created.body).id;
  assert.match((await request('/api/sidebar')).body, /A fixture message/);
  assert.equal((await request('/api/status')).headers['permissions-policy'], 'microphone=(), camera=()');
  // Amp's Portal tab opens the page as a cross-site iframe navigation; only that may come from Amp's frame.
  const fromAmp = { ...headers, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' };
  const framed = await request('/', { headers: { ...fromAmp, 'Sec-Fetch-Dest': 'iframe' } });
  assert.equal(framed.status, 200);
  assert.equal(framed.headers['content-security-policy'], "frame-ancestors 'self' https://ampcode.com");
  assert.equal((await request('/api/status', { headers: { ...fromAmp, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } })).status, 403);
  assert.equal((await request('/', { headers: { ...fromAmp, 'Sec-Fetch-Dest': 'embed' } })).status, 403);
  for (const path of ['/ws?thread=' + id, '/__vite_hmr']) {
    for (const bad of [headers, { ...headers, Origin: origin, 'X-Amp-User-ID': 'user_other' }, { ...headers, Origin: 'https://evil.test' }]) {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, path === '/__vite_hmr' ? 'vite-hmr' : [], { headers: bad });
        ws.on('open', () => { ws.close(); reject(new Error('Unauthorized upgrade accepted')); });
        ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); assert.equal(res.statusCode, 403); resolve(); });
        ws.on('error', () => {});
      });
    }
  }
  for (let reconnect = 0; reconnect < 2; reconnect++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?thread=${id}`, { headers: { ...headers, Origin: origin } });
    const [message] = await once(ws, 'message');
    assert.match(message.toString(), /A fixture message/);
    if (reconnect === 0) {
      const incoming = once(ws, 'message');
      assert.equal((await request(`/api/chats/${id}/send`, { method: 'POST', headers: post, body: '{"text":"Live update"}' })).status, 200);
      assert.match((await incoming)[0].toString(), /Live update/);
    }
    ws.close(); await once(ws, 'close');
  }
  await new Promise<void>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers }, res => {
      res.once('data', data => { assert.match(data.toString(), /event: hello/); req.destroy(); resolve(); });
    }); req.on('error', reject);
  });
});

test('a real-account helper with a built UI serves only the build, behind the same gate', { timeout: 30000 }, async t => {
  fs.mkdirSync(path.resolve('.amp/in/orb-backup'), { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/helper-built-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const ui = path.join(home, 'dist/ui');
  fs.mkdirSync(path.join(ui, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(ui, 'index.html'), '<!doctype html><p>built page</p>');
  fs.writeFileSync(path.join(ui, 'assets/app-1.js'), 'built script');
  fs.writeFileSync(path.join(home, 'dist/build.json'), JSON.stringify({ uiHash: 'hash-of-build' }));
  fs.writeFileSync(path.join(home, 'dist/secret.txt'), 'outside the UI folder');
  const allocator = http.createServer();
  allocator.listen(0, '127.0.0.1'); await once(allocator, 'listening');
  const port = (allocator.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(r => allocator.close(() => r()));
  const headers = { Host: 'helper.test', 'X-Amp-User-ID': 'user_test', 'X-Amp-Authenticated': 'amp-user=yes, collaborator=yes' };
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, CUE_HOME: home, PORT: String(port), CUE_MODE: 'dev', CUE_RUNNER_ID: 'test',
    CUE_PORTAL_ORIGIN: 'https://helper.test', CUE_PORTAL_OWNER_ID: 'user_test', CUE_AMP_BIN: '/nonexistent-amp', CUE_UI_DIR: ui,
    CUE_ACCOUNT_AUTH: '1', CUE_ACCOUNT_HOME: home, CUE_ACCOUNT_ACCESS_TOKEN: 'fake-explicit-key' };
  const noNetwork = 'data:text/javascript,' + encodeURIComponent(`globalThis.fetch = async (url, init) => {
    if (url === 'https://ampcode.com/api/internal?getUserInfo' && init.headers.Authorization === 'Bearer fake-explicit-key') return Response.json({ ok: true, result: { id: 'user_test' } });
    if (url === 'https://ampcode.com/api/internal?getAgentSettings') return Response.json({ ok: true, result: { settings: [] } });
    throw new Error('Network forbidden in helper gate test');
  }`);
  const child = spawn(process.execPath, ['--import', noNetwork, '--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } });
  const request = (url: string, h: http.OutgoingHttpHeaders = headers) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: url, headers: h }, res => {
      let body = ''; res.on('data', d => { body += d; if (/event: hello/.test(body)) req.destroy(); }); res.on('close', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    }); req.on('error', reject);
  });
  for (let i = 0; ; i++) {
    try { if ((await request('/api/health')).status === 200) break; } catch {}
    if (child.exitCode !== null || i > 100) throw new Error(`Helper failed: ${logs}`);
    await new Promise(r => setTimeout(r, 100));
  }
  const page = await request('/');
  assert.equal(page.body, '<!doctype html><p>built page</p>');
  assert.equal(page.headers['permissions-policy'], 'microphone=(self), on-device-speech-recognition=(self), camera=()');
  assert.equal((await request('/assets/app-1.js')).body, 'built script');
  // No Vite and no source: a source path or Vite's own client gets the built page, as any unknown path does.
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  // No Vite and no source: a source path or Vite's own client gets the built page, as any unknown path does, and so
  // does a path the gate lets through that names a parent folder once decoded.
  for (const url of ['/@vite/client', '/lib/api.ts', '/components/CueView.svelte', '/%252e%252e/secret.txt', '/assets/%252e%252e/%252e%252e/build.json']) {
    assert.equal((await request(url)).body, page.body, url);
  }
  for (const url of ['/../build.json', '/%2e%2e/secret.txt']) assert.equal((await request(url)).status, 400, url);
  assert.equal((await request('/', { ...headers, 'X-Amp-User-ID': 'user_other' })).status, 403);
  assert.equal((await request('/assets/app-1.js', { Host: 'helper.test' })).status, 403);
  // Open pages reload when a new build arrives: the helper announces the build's hash.
  assert.match((await request('/api/events')).body, /"uiHash":"hash-of-build"/);
  const hmr = new WebSocket(`ws://127.0.0.1:${port}/__vite_hmr`, 'vite-hmr', { headers: { ...headers, Origin: 'https://helper.test' } });
  const [, refused] = await once(hmr, 'unexpected-response') as [unknown, http.IncomingMessage];
  assert.equal(refused.statusCode, 404);
});

for (const account of [false, true]) test(`real helper gates every dispatcher (fake account auth: ${account})`, { timeout: 30000 }, async t => {
  fs.mkdirSync(path.resolve('.amp/in/orb-backup'), { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/helper-gate-'));
  let upstreamRequests = 0;
  const upstream = http.createServer((_req, res) => { upstreamRequests++; res.end('must not be proxied'); });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  t.after(() => new Promise<void>(r => upstream.close(() => r())));
  fs.mkdirSync(path.join(home, 'state'));
  fs.writeFileSync(path.join(home, 'state/drafts.json'), JSON.stringify([{ id: 'test', preview: 'running', folderRemoved: false, port: (upstream.address() as import('node:net').AddressInfo).port }]));
  const allocator = http.createServer();
  allocator.listen(0, '127.0.0.1'); await once(allocator, 'listening');
  const port = (allocator.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(r => allocator.close(() => r()));
  const origin = 'https://helper.test';
  const headers = { Host: 'helper.test', 'X-Amp-User-ID': 'user_test', 'X-Amp-Authenticated': 'amp-user=yes, collaborator=yes' };
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, CUE_HOME: home, PORT: String(port),
    CUE_MODE: 'dev', CUE_RUNNER_ID: 'test', CUE_PORTAL_ORIGIN: origin,
    CUE_PORTAL_OWNER_ID: 'user_test', AMP_API_KEY: 'synthetic-not-a-credential', CUE_AMP_BIN: '/nonexistent-amp' };
  if (account) {
    Object.assign(env, { CUE_ACCOUNT_AUTH: '1', CUE_ACCOUNT_HOME: home, CUE_ACCOUNT_ACCESS_TOKEN: 'fake-explicit-key' });
  }
  // Block fetch calls too; the separate upstream counter checks proxy dispatch.
  const noNetwork = 'data:text/javascript,' + encodeURIComponent(`globalThis.fetch = async (url, init) => {
    if (${account} && url === 'https://ampcode.com/api/internal?getUserInfo' && init.headers.Authorization === 'Bearer fake-explicit-key') return Response.json({ ok: true, result: { id: 'user_test' } });
    if (${account} && url === 'https://ampcode.com/api/internal?getAgentSettings') return Response.json({ ok: true, result: { settings: [] } });
    throw new Error('Network forbidden in helper gate test');
  }`);
  const child = spawn(process.execPath, ['--import', noNetwork, '--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } });
  const request = (url: string, method = 'GET', h: http.OutgoingHttpHeaders = headers) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: h }, res => {
      let body = ''; res.on('data', d => body += d); res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    }); req.on('error', reject); req.end(method === 'POST' ? '{"theme":"theme-2"}' : undefined);
  });
  for (let i = 0; ; i++) {
    try { if ((await request('/api/health')).status === 200) break; } catch {}
    if (child.exitCode !== null || i > 100) throw new Error(`Helper failed: ${logs}`);
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(JSON.parse((await request('/api/health')).body).mode, 'dev');
  assert.equal((await request('/')).headers['permissions-policy'], account
    ? 'microphone=(self), on-device-speech-recognition=(self), camera=()'
    : 'microphone=(), camera=()');
  const clientEnv = /import.meta.env = (\{[^\n]+?\});/.exec((await request('/lib/api.ts')).body);
  assert(clientEnv, 'Vite must provide the client environment');
  assert.equal(JSON.parse(clientEnv[1]).VITE_CUE_BROWSER_SPEECH, account);
  const settings = await request('/api/settings');
  assert.equal(settings.status, 200);
  // The real-account helper still admits only top-level cross-site opens.
  const fromAmp = { ...headers, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' };
  assert.equal((await request('/', 'GET', { ...fromAmp, 'Sec-Fetch-Dest': 'document' })).status, 200);
  assert.equal((await request('/', 'GET', { ...fromAmp, 'Sec-Fetch-Dest': 'iframe' })).status, 403);
  for (const url of ['/', '/api/health', '/api/settings', '/api/events', '/api/sidebar', '/preview/test/', '/voice/puck', '/@vite/client', '/lib/api.ts']) {
    for (const bad of [{ Host: 'helper.test' }, { ...headers, 'X-Amp-User-ID': 'user_other' }, { ...headers, Host: 'evil.test' }, { ...headers, Origin: 'https://evil.test' }]) {
      assert.equal((await request(url, 'GET', bad)).status, 403, url);
    }
  }
  for (const url of ['/api/runner/dirs', '/api/voice/status', '/preview/test/', '/voice/puck']) {
    assert.equal((await request(url)).status, account && url.startsWith('/api/') ? 501 : 503, url);
  }
  if (account) assert.equal((await request('/api/composer-settings')).status, 200);
  else for (const url of ['/api/status', '/api/sidebar']) assert.equal((await request(url)).status, 503);
  const post = { ...headers, Origin: origin, 'Content-Type': 'application/json' };
  for (const url of ['/api/settings', '/api/chats', '/api/voice/start', '/api/update/apply']) {
    assert.equal((await request(url, 'POST', headers)).status, 403);
    const status = account ? ({ '/api/settings': 200, '/api/chats': 400, '/api/voice/start': 501, '/api/update/apply': 409 }[url]) : 503;
    assert.equal((await request(url, 'POST', post)).status, status);
  }
  if (!account) assert.equal((await request('/api/settings')).body, settings.body, 'verification writes must not mutate state');
  else assert.equal(JSON.parse((await request('/api/settings')).body).theme, 'theme-2');
  for (const url of ['//[', '/%zz', '/__open-in-editor/../anything', '/__open-in-editor/%2e%2e/anything', '/preview/test/../../api/health', '/preview/test/%2e%2e/%2e%2e/api/health']) assert.equal((await request(url)).status, 400);
  assert.equal(upstreamRequests, 0, 'persisted draft must never receive a request');
  for (const url of ['/__OPEN-IN-EDITOR', '/__open%2din-editor', '/@fs/etc/passwd']) assert.equal((await request(url)).status, 403);
  assert.equal((await request('/')).status, 200);
  const vite = await request('/@vite/client');
  assert.equal(vite.status, 200);
  const hmrToken = /const wsToken = ("[^"]+")/.exec(vite.body);
  assert(hmrToken);
  const hmrPath = '/__vite_hmr?token=' + encodeURIComponent(JSON.parse(hmrToken[1]));
  const hmr = new WebSocket(`ws://127.0.0.1:${port}${hmrPath}`, 'vite-hmr', { headers: post });
  assert.equal(JSON.parse((await once(hmr, 'message'))[0].toString()).type, 'connected');
  hmr.close(); await once(hmr, 'close');
  for (const url of ['/ws?thread=T-test', '/voice/puck', '/preview/test/ws', hmrPath]) {
    for (const bad of [headers, { ...post, 'X-Amp-User-ID': 'user_other' }, { ...post, Origin: 'https://evil.test' }]) {
      assert.equal((await request(url, 'GET', { ...bad, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'vite-hmr', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' })).status, 403);
    }
    if (url !== hmrPath && !(account && url.startsWith('/ws?'))) assert.equal((await request(url, 'GET', { ...post, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' })).status, 503);
  }
  if (account) {
    // Exercise the original upgrade dispatcher without attaching an account thread.
    const chat = new WebSocket(`ws://127.0.0.1:${port}/ws?thread=invalid`, { headers: post });
    assert.equal((await once(chat, 'close'))[0], 1008);
  }
  await new Promise<void>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers }, res => {
      res.once('data', d => { assert.match(d.toString(), /event: hello/); req.destroy(); resolve(); });
    }); req.on('error', reject);
  });
  const tokenCheck = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    'import assert from "node:assert/strict"; import {token,freshToken,tokenSource} from "./server/token.ts"; for(const fn of [token,freshToken,tokenSource]) assert.throws(fn,/disabled during portal verification|authentication unavailable/);'], { env, stdio: 'pipe' });
  assert.equal((await once(tokenCheck, 'exit'))[0], 0, 'token fallback must reject even supplied synthetic credentials');
  const { CUE_PORTAL_ORIGIN: _origin, CUE_PORTAL_OWNER_ID: _owner, CUE_ACCOUNT_AUTH: _auth, CUE_ACCOUNT_HOME: _home, CUE_ACCOUNT_ACCESS_TOKEN: _token, ...localEnv } = env;
  for (const invalid of [{ PUBLIC_URL: origin }, { CUE_PORTAL_ORIGIN: '' }, { CUE_PORTAL_OWNER_ID: 'user_test' },
    { ...env, CUE_MODE: 'live' }, { ...env, CUE_BASE: '/nested/' }]) {
    const failed = spawnSync(process.execPath, ['--import', 'tsx', 'server/main.ts'], { env: { ...localEnv, ...invalid, PORT: '0' }, timeout: 3000, stdio: 'pipe' });
    assert.equal(failed.status, 1, 'incomplete or unsafe portal configuration must fail before listening');
  }
  const localToken = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    'import assert from "node:assert/strict"; import {token} from "./server/token.ts"; assert.equal(token(),process.env.AMP_API_KEY);'], { env: localEnv, timeout: 3000, stdio: 'pipe' });
  assert.equal(localToken.status, 0, 'local token behavior is unchanged without portal configuration');
});

// pnpm dev uses Chrome voice except on a Mac, which keeps Mac voice; preview mode has none.
for (const [mode, speech] of [['dev', process.platform !== 'darwin'], ['preview', false]] as const) test(`local ${mode} server sets browser speech ${speech}`, { timeout: 30000 }, async t => {
  fs.mkdirSync(path.resolve('.amp/in/orb-backup'), { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/local-speech-'));
  const allocator = http.createServer();
  allocator.listen(0, '127.0.0.1'); await once(allocator, 'listening');
  const port = (allocator.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(r => allocator.close(() => r()));
  const env = { PATH: process.env.PATH, HOME: home, CUE_HOME: home, PORT: String(port), CUE_MODE: mode, CUE_RUNNER_ID: 'test', CUE_AMP_BIN: '/nonexistent-amp' };
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  t.after(async () => { if (child.exitCode === null) { child.kill(); await once(child, 'exit'); } });
  const get = (url: string) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url }, res => { let body = ''; res.on('data', d => body += d); res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers })); }).on('error', reject);
  });
  for (let i = 0; ; i++) {
    try { if ((await get('/api/health')).status === 200) break; } catch {}
    if (child.exitCode !== null || i > 100) throw new Error(`Helper failed: ${logs}`);
    await new Promise(r => setTimeout(r, 100));
  }
  const clientEnv = /import.meta.env = (\{[^\n]+?\});/.exec((await get('/lib/api.ts')).body);
  assert(clientEnv, 'Vite must provide the client environment');
  assert.equal(JSON.parse(clientEnv[1]).VITE_CUE_BROWSER_SPEECH, speech);
  // No policy header: Chrome's defaults allow the microphone and on-device recognition for the page itself.
  assert.equal((await get('/')).headers['permissions-policy'], undefined);
});
