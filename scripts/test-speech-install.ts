/** No account, launchd, socket, package installation or model download. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import ts from 'typescript';
import { readJSON, sendJSON } from '../server/http.ts';
import * as speech from '../server/speech-install.ts';

const port = 4326;
const host = `127.0.0.1:${port}`;
const headers = { host, origin: `http://${host}`, 'content-type': 'application/json' };
function request(body?: unknown, overrides = {}) {
  return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    headers: { ...headers, ...overrides }, url: '/api/voice/models', method: body === undefined ? 'GET' : 'POST',
    socket: { remoteAddress: '127.0.0.1' },
  }) as any;
}
const total = speech.speechModels.reduce((sum, model) => sum + model.bytes, 0);
const base = total - speech.michael.size;
class FakeChild extends EventEmitter {
  readonly verify: boolean;
  constructor(verify = false) { super(); this.verify = verify; }
  stdout = new PassThrough();
  signals: string[] = [];
  kill(signal: string) { this.signals.push(signal); }
  line(event: string, bytes: number, fields = {}) {
    this.stdout.write(JSON.stringify({ ...speech.speechModels[0], file: 'config.json', total: this.verify ? base : total, event, bytes, ...fields }) + '\n');
  }
  complete() {
    let bytes = 0;
    for (const { model, revision, file, size } of this.verify ? speech.speechFiles : [...speech.speechFiles, speech.michael]) {
      this.line('checking', bytes, { model, revision, file });
      bytes += size;
      this.line('verified', bytes, { model, revision, file });
    }
    this.line('ready', this.verify ? base : total);
  }
}

test('UI pins equal the Python manifest; actual installer only reads an absent synthetic cache', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const pins = execFileSync('python3', ['-B', '-c', `import json, speech_models as m
print(json.dumps([dict(model=k, revision=r, bytes=sum(a.size for a in files)) for k,(r,files) in m.MODELS.items()]))`],
    { cwd: path.join(root, 'voice'), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.deepEqual(speech.speechModels, JSON.parse(pins));
  const files = execFileSync('python3', ['-B', '-c', `import json, speech_models as m
print(json.dumps([dict(model=k, revision=r, file=a.name, size=a.size, **({} if m.required(a) else {'sha256': a.sha256})) for k,(r,files) in m.MODELS.items() for a in files]))`],
    { cwd: path.join(root, 'voice'), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.deepEqual([...speech.speechFiles, speech.michael].map(({ bytes, ...file }) => file), JSON.parse(files));
  const cache = path.join(root, 'scripts/speech-models.py', 'not-a-directory');
  const install = speech.speechInstall(port, () => {}, action => child = speech.launchInstaller(root, cache, process.env.PATH!, action));
  let child: ReturnType<typeof speech.launchInstaller>;
  await install.handle(request({ action: 'verify' }));
  const [code] = await once(child!, 'close');
  assert.equal(code, 1);
  assert.equal(install.status().state, 'error');
  assert.equal(install.status().phase, 'checking');
  assert.ok(!JSON.stringify(install.status()).includes(root));
});

test('authentication, exact loopback host/origin and action-only JSON before any work', async () => {
  let signedIn = false;
  const service = speech.speechInstall(port, () => { if (!signedIn) throw Error('signed out'); }, () => assert.fail('spawned'));
  const action = { action: 'install' };
  for (const body of [undefined, action]) await assert.rejects(service.handle(request(body)), /signed out/);
  signedIn = true;
  for (const bad of [{ host: 'evil.test', origin: 'http://evil.test' }, { host: 'localhost:4317' }, { origin: 'null' },
    { origin: `https://${host}` }, { 'sec-fetch-site': 'cross-site' }, { origin: undefined }]) {
    await assert.rejects(service.handle(request(action, bad)), { status: 403 });
  }
  const remote = request();
  remote.socket.remoteAddress = '192.0.2.1';
  await assert.rejects(service.handle(remote), { status: 403 });
  const query = request(action);
  query.url += '?path=/tmp';
  await assert.rejects(service.handle(query), { status: 400 });
  for (const body of [{ ...action, cache: '/tmp' }, { action: 'delete' }, {}, null, 'install']) {
    await assert.rejects(service.handle(request(body)), { status: 400 });
  }
  await assert.rejects(service.handle(request({ action: 'a'.repeat(300) })), { status: 413 });
  assert.equal((await service.handle(request(undefined, { origin: undefined }))).state, 'unchecked');
});

test('progress, single child, cancellation until close, retry, no ready until clean completion', async () => {
  const children: FakeChild[] = [];
  const service = speech.speechInstall(port, () => {}, action => {
    const child = new FakeChild(action === 'verify'); children.push(child); return child as any;
  });
  const run = (action: string) => service.handle(request({ action }));
  assert.equal((await run('install')).state, 'running');
  children[0].line('checking', 0);
  children[0].line('downloading', 12);
  assert.equal((await service.handle(request())).bytes, 12);
  await assert.rejects(run('verify'), { status: 409 });
  assert.equal((await run('cancel')).state, 'cancelling');
  await run('cancel');
  await assert.rejects(run('repair'), { status: 409 });
  assert.deepEqual(children[0].signals, ['SIGTERM']);
  children[0].emit('close', 130);
  assert.equal(service.status().state, 'cancelled');
  await run('verify');
  children[1].line('checking', 0, { revision: 'main' });
  children[1].complete();
  children[1].emit('close', 0);
  assert.equal(service.status().state, 'error');
  await run('repair');
  children[2].complete();
  assert.equal(service.status().state, 'running');
  children[2].emit('close', 0);
  assert.equal(service.status().state, 'ready');
  assert.equal(service.status().bytes, total);
  await run('verify');
  children[3].complete();
  children[3].emit('close', 0);
  assert.equal(service.status().state, 'ready');
  assert.equal(service.status().bytes, base);
  assert.equal(service.status().total, base);
});

test('one verified file cannot claim the rest, and verify must never download', async () => {
  for (const event of ['verified', 'downloading']) {
    const child = new FakeChild(true);
    const service = speech.speechInstall(port, () => {}, () => child as any);
    await service.handle(request({ action: 'verify' }));
    child.line('checking', 0);
    child.line(event, event === 'verified' ? base : 10);
    child.line('ready', base);
    child.emit('close', 0);
    assert.equal(service.status().state, 'error');
    assert.deepEqual(child.signals, ['SIGTERM']);
  }
});

test('update uses the same checked protocol and does not surface local paths on failure', async () => {
  const child = new FakeChild();
  const service = speech.speechInstall(port, () => {}, action => {
    assert.equal(action, 'update');
    return child as any;
  });
  await service.handle(request({ action: 'update' }));
  child.line('checking', 0);
  child.line('error', 0, { code: 'integrity', message: 'checksum mismatch /Users/private/path' });
  child.emit('close', 1);
  assert.equal(service.status().state, 'error');
  assert.match(service.status().error!, /checksum/);
  assert.ok(!JSON.stringify(service.status()).includes('/Users/private'));
});

test('voice uses Settings pins: missing models never launch, corrupt models fail verification, repaired models start offline', async () => {
  const source = fs.readFileSync(new URL('../server/voice.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const routes = new Map<string, Function>();
  const cache = '/fixture/shared models';
  const sizes = new Map(speech.speechFiles.map(({ model, revision, file, size }) => [path.join(cache, revision, path.basename(model), file), size]));
  const jobs: any[] = [], actions: string[] = [], requests: string[] = [];
  let present = false, valid = false, venv = false;
  const fake = {
    'node:fs': {
      existsSync: (p: string) => !p.endsWith('/.venv') || venv,
      lstatSync: (p: string) => ({ isFile: () => present, size: sizes.get(p) }),
      readdirSync: () => [], readFileSync: () => '', mkdirSync() {}, writeFileSync() {}, chmodSync() {},
    },
    './api.ts': { route: (method: string, name: string, handler: Function) => routes.set(`${method} ${name}`, handler) },
    './amp/internal.ts': {}, './amp/threadSocket.ts': {}, './http.ts': { readJSON, sendJSON },
    './config.ts': { INSTANCE: 'test', LABEL_PREFIX: 'com.cue.test', PORT: port, MODE: 'live', APP_ROOT: '/build', PATHS: { live: '/checkout', state: '/state' } },
    './supervisor.ts': { jobPath: () => '/bin', jobInfo: () => ({ pid: jobs.length }), startJob: (job: any) => jobs.push(job) },
    './speech-install.ts': { ...speech, speechCache: cache, launchInstaller(root: string, dir: string, _path: string, action: string) {
      assert.equal(root, '/checkout');
      assert.equal(dir, cache);
      actions.push(action);
      const child = new FakeChild();
      queueMicrotask(() => child.emit('close', valid ? 0 : 1));
      return child;
    } },
  };
  const require = createRequire(import.meta.url);
  new Function('require', 'exports', 'process', 'fetch', js)(
    (id: string) => fake[id as keyof typeof fake] ?? require(id), {}, { env: {} },
    (url: string) => { requests.push(url); throw Error('offline'); });
  const start = routes.get('POST /voice/start')!;
  const warm = routes.get('POST /voice/warm')!;
  for (const state of [await start(request({ prewarm: true })), await start(request({})), await warm(request({}))]) {
    assert.equal(state.state, 'error');
    assert.match(state.error, /Settings → Voice → Speech Models/);
  }
  const wav = Buffer.alloc(44);
  wav.write('RIFF'); wav.write('WAVE', 8);
  const req = Object.assign(Readable.from([wav]), { headers });
  let response: any;
  await routes.get('POST /voice/transcribe')!(req, { writeHead(code: number) { assert.equal(code, 503); }, end(body: string) { response = JSON.parse(body); } });
  assert.match(response.error, /Settings/);
  assert.deepEqual([jobs, requests, actions], [[], [], []]);
  present = true;
  await start(request({ prewarm: true }));
  assert.deepEqual([jobs, actions], [[], []]);
  venv = true;
  assert.match((await warm(request({}))).error, /Settings/);
  assert.deepEqual(actions, ['verify']);
  assert.equal(jobs.length, 0);
  valid = true;
  const pending = await Promise.all([warm(request({})), warm(request({}))]);
  assert.ok(pending.every(s => s.state === 'starting' && !s.downloading));
  assert.deepEqual(actions, ['verify', 'verify']);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].env.CUE_SPEECH_MODEL_DIR, cache);
  assert.equal(jobs[0].env.HF_HUB_OFFLINE, '1');
  assert.equal(jobs[0].cwd, '/checkout/voice');
  assert.ok(requests.every(url => url.endsWith('/health')));
});
