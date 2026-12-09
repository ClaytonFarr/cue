// node --test scripts/test-dictation.mjs — real Svelte rune compilation, fake browser/audio/network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as turn } from 'node:timers/promises';
import { transform, build } from 'esbuild';
import { compileModule } from 'svelte/compiler';

globalThis.__dictationCall = { mic: 'preferred', state: 'idle' };
const source = (await readFile(new URL('../ui/lib/dictation.svelte.ts', import.meta.url), 'utf8'))
  .replace("import { BASE } from './api.ts';", "const BASE = '/preview/test/';")
  .replace("import { demoState } from './demo-states.ts';", "const demoState = () => globalThis.__demoState ?? null;")
  .replace("import { call, inCall } from './voice.svelte.ts';",
    "const call = globalThis.__dictationCall; const inCall = () => call.state !== 'idle';");
const js = await transform(source, { loader: 'ts' });
const compiled = compileModule(js.code, { filename: 'dictation.svelte.js', generate: 'client' });
const bundle = await build({ stdin: { contents: compiled.js.code, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'browser' });
const { createDictation, dictation } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const requests = [], tracks = [], recorders = [], inserted = [], controllers = [];
  let permission;
  let duration = 0.001;
  let transcribe = () => response({ text: ' hello ', ms: 12 });
  let warm = () => response({ state: 'ready' });
  const media = () => {
    const track = { stops: 0, stop() { this.stops++; } };
    tracks.push(track);
    return { getTracks: () => [track] };
  };
  const originals = new Map();
  const replace = (key, value) => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  replace('navigator', { mediaDevices: { getUserMedia: async (constraints) => {
    assert.deepEqual(constraints, { audio: { echoCancellation: false, deviceId: { exact: 'preferred' } } });
    return permission ? permission.promise : media();
  } } });
  replace('MediaRecorder', class {
    static isTypeSupported(type) { return type.startsWith('audio/webm'); }
    state = 'inactive';
    mimeType = 'audio/webm';
    stops = 0;
    constructor() { recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      assert.equal(this.state, 'recording');
      this.stops++;
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['fake encoded audio']) });
        this.onstop?.();
      });
    }
  });
  replace('AudioContext', class {
    state = 'running';
    async close() { this.state = 'closed'; }
    async resume() {}
    async decodeAudioData() { return { duration }; }
    createAnalyser() { return { getFloatTimeDomainData: (array) => array.fill(0.5) }; }
    createMediaStreamSource() { return { connect() {} }; }
  });
  replace('OfflineAudioContext', class {
    constructor(channels, length, rate) {
      assert.equal(channels, 1); assert.equal(rate, 16000);
      this.length = length;
    }
    createBufferSource() { return { connect() {}, start() {} }; }
    async startRendering() {
      return { getChannelData: () => Float32Array.from({ length: this.length }, (_, i) => i % 2 ? 1 : -1) };
    }
  });
  replace('fetch', async (url, options) => {
    requests.push({ url, ...options });
    assert.equal(options.method, 'POST');
    assert.match(url, /^\/preview\/test\/api\/voice\/(warm|transcribe)$/);
    return url.endsWith('/warm') ? warm(options) : transcribe(options);
  });
  globalThis.__dictationCall.state = 'idle';
  const make = () => {
    const controller = createDictation((text) => inserted.push(text));
    controllers.push(controller);
    return controller;
  };
  const d = make();
  t.after(() => {
    controllers.forEach((c) => c.destroy());
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { d, make, requests, tracks, recorders, inserted, media,
    permission: (p) => { permission = p; }, duration: (n) => { duration = n; },
    transcribe: (fn) => { transcribe = fn; }, warm: (fn) => { warm = fn; },
    advance: async (ms) => { t.mock.timers.tick(ms); await turn(); },
  };
}

test('records before warm resolves; double stop inserts once, preview URL and PCM WAV are correct', async (t) => {
  const h = setup(t), pending = deferred();
  h.warm(() => pending.promise);
  await h.d.start();
  assert.equal(h.d.recording, true);
  assert.equal(dictation.busy, true);
  await h.advance(100);
  assert.equal(h.d.level, 0.5);
  await Promise.all([h.d.stop(), h.d.stop()]);
  assert.deepEqual(h.inserted, ['hello']);
  assert.equal(h.recorders[0].stops, 1);
  assert.equal(h.tracks[0].stops, 1);
  const sent = h.requests.find((r) => r.url.endsWith('/transcribe'));
  assert.equal(sent.headers['Content-Type'], 'audio/wav');
  const bytes = await sent.body.arrayBuffer(), v = new DataView(bytes);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getUint32(40, true), 32);
  assert.equal(v.getInt16(44, true), -32768);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(dictation.active, false);
  pending.resolve(response({ state: 'starting' }));
  await turn();
  assert.equal(h.d.readiness, 'ready');
});

test('first use: a download drops the early take, says so, and records by itself once ready', async (t) => {
  const h = setup(t);
  let ready = false;
  h.warm(() => response(ready ? { state: 'ready' } : { state: 'starting', downloading: true }));
  await h.d.start(); await turn(); await turn();
  assert.equal(h.d.downloading, true);
  assert.equal(h.d.recording, false);
  assert.equal(h.d.busy, true); // Cancel stays available and the mic button stays out of the way
  assert.equal(h.tracks[0].stops, 1); // the mic is released while it downloads
  assert.equal(h.requests.filter((r) => r.url.endsWith('/transcribe')).length, 0); // nothing waits behind 1.5 GB
  await h.advance(2000); await turn();
  assert.equal(h.d.downloading, true);
  assert.equal(h.d.elapsed, 2);
  ready = true;
  await h.advance(2000); await turn(); await turn();
  assert.equal(h.d.downloading, false);
  assert.equal(h.d.recording, true);
  assert.equal(h.tracks.length, 2);
  await h.d.stop();
  assert.deepEqual(h.inserted, ['hello']);
});

test('first use: Cancel during the download stops it and records nothing', async (t) => {
  const h = setup(t);
  h.warm(() => response({ state: 'starting', downloading: true }));
  await h.d.start(); await turn(); await turn();
  assert.equal(h.d.downloading, true);
  h.d.cancel();
  await h.advance(6000); await turn();
  assert.equal(h.d.downloading, false);
  assert.equal(h.d.recording, false);
  assert.equal(h.tracks.length, 1);
  assert.equal(dictation.active, false);
});

test('first use: Talk during the download ends it cleanly; a denied mic stops the wait', async (t) => {
  const h = setup(t);
  h.warm(() => response({ state: 'starting', downloading: true }));
  await h.d.start(); await turn(); await turn();
  assert.equal(h.d.downloading, true);
  await h.d.stop(); // what Talk does before it starts a call
  assert.equal(h.d.downloading, false);
  assert.equal(dictation.active, false);
  const pending = deferred();
  h.permission(pending);
  const d = h.make();
  void d.start(); await turn(); await turn();
  assert.equal(d.downloading, true);
  pending.resolve(Promise.reject(new Error('Permission denied')));
  await turn(); await turn();
  assert.equal(d.downloading, false);
  assert.match(d.error, /Permission denied/);
  h.warm(() => response({ state: 'ready' }));
  await h.advance(6000); await turn(); await turn();
  assert.equal(d.recording, false);
  assert.equal(h.tracks.length, 1); // only the first composer's mic was ever opened
});

test('first use: a take stopped before the download is known keeps waiting through Talk', async (t) => {
  const h = setup(t), first = deferred();
  let ready = false, warms = 0;
  // The first warm reply is late, so the take stops before the page knows a download runs.
  h.warm(() => ++warms === 1 ? first.promise : response(ready ? { state: 'ready' } : { state: 'starting', downloading: true }));
  h.transcribe(() => ready ? response({ text: 'kept' }) : response({ state: 'starting', downloading: true }, 503));
  await h.d.start();
  const stopping = h.d.stop(); await turn(); await turn(); await turn();
  assert.equal(h.d.downloading, true);
  const talk = h.d.stop(); // what Talk does first
  ready = true;
  await h.advance(2000); await turn();
  await Promise.all([stopping, talk]);
  assert.deepEqual(h.inserted, ['kept']);
});

test('First Download demo state shows the download without asking the helper, and Stop ends it', async (t) => {
  const h = setup(t);
  globalThis.__demoState = { answer: (p) => p === 'voice/warm' ? { status: 200, body: { state: 'starting', downloading: true } } : undefined };
  t.after(() => { delete globalThis.__demoState; });
  await h.d.start(); await turn(); await turn();
  assert.equal(h.d.downloading, true);
  await h.advance(6000); await turn();
  assert.equal(h.d.downloading, true);
  assert.equal(h.requests.length, 0); // no helper call: nothing downloads or loads
  await h.d.stop();
  assert.equal(h.d.downloading, false);
  assert.equal(dictation.active, false);
});

test('late mic permission is stopped after cancel/destroy, without acquiring another composer', async (t) => {
  const h = setup(t), pending = deferred();
  h.permission(pending);
  const starting = h.d.start();
  h.d.destroy();
  const other = h.make();
  h.permission(null);
  await other.start();
  pending.resolve(h.media());
  await starting;
  assert.equal(h.tracks[1].stops, 1);
  assert.equal(other.recording, true);
  assert.equal(h.recorders.length, 1);
  assert.equal(dictation.busy, true);
});

test('single global owner and active calls prevent mic acquisition', async (t) => {
  const h = setup(t), other = h.make();
  await h.d.start();
  await other.start();
  assert.match(other.error, /Another composer/);
  assert.equal(h.recorders.length, 1);
  h.d.cancel();
  globalThis.__dictationCall.state = 'listening';
  await other.start();
  assert.match(other.error, /call is using/);
  assert.equal(h.recorders.length, 1);
});

test('failed take stays owned and retries the exact same WAV without recording again', async (t) => {
  const h = setup(t);
  h.transcribe(() => response({ error: 'offline' }, 500));
  await h.d.start(); await h.d.stop();
  assert.equal(h.d.canRetry, true);
  assert.match(h.d.error, /recording is kept/);
  assert.equal(dictation.active, true);
  assert.equal(dictation.busy, false);
  h.transcribe(() => response({ text: 'retried', ms: 3 }));
  await h.d.retry();
  const posts = h.requests.filter((r) => r.url.endsWith('/transcribe'));
  assert.equal(posts[0].body, posts[1].body);
  assert.equal(h.recorders.length, 1);
  assert.deepEqual(h.inserted, ['retried']);
});

test('503 starting waits and retries, transcribing label waits 300ms', async (t) => {
  const h = setup(t), pending = deferred();
  let attempts = 0;
  h.transcribe(() => ++attempts === 1 ? response({ state: 'starting' }, 503) : pending.promise);
  await h.d.start(); await turn();
  const stopping = h.d.stop(); await turn();
  assert.equal(h.d.showTranscribing, false);
  await h.advance(299); assert.equal(h.d.showTranscribing, false);
  await h.advance(1); assert.equal(h.d.showTranscribing, true);
  await h.advance(1700); assert.equal(attempts, 2);
  pending.resolve(response({ text: 'ready now' }));
  await stopping;
  assert.deepEqual(h.inserted, ['ready now']);
});

test('cancel aborts fetch; even a fetch ignoring abort cannot insert into a new take', async (t) => {
  const h = setup(t), pending = deferred();
  h.transcribe(() => pending.promise);
  await h.d.start();
  const stopping = h.d.stop(); await turn();
  const request = h.requests.find((r) => r.url.endsWith('/transcribe'));
  h.d.cancel();
  await stopping;
  assert.equal(request.signal.aborted, true);
  await h.d.start();
  pending.resolve(response({ text: 'stale' })); await turn();
  assert.deepEqual(h.inserted, []);
  assert.equal(h.d.recording, true);
});

test('empty transcription clears its notice at exactly 3 seconds', async (t) => {
  const h = setup(t);
  h.transcribe(() => response({ text: '  ' }));
  await h.d.start(); await h.d.stop();
  assert.equal(h.d.message, "Didn't hear anything");
  await h.advance(2999); assert.equal(h.d.message, "Didn't hear anything");
  await h.advance(1); assert.equal(h.d.message, '');
  assert.deepEqual(h.inserted, []);
});

test('warm repeats during recording and the ten minute cap stops and truncates WAV', async (t) => {
  const h = setup(t);
  h.duration(601);
  await h.d.start(); await turn();
  await h.advance(2000);
  assert.equal(h.requests.filter((r) => r.url.endsWith('/warm')).length, 2);
  await h.advance(598000);
  await h.d.stop();
  assert.equal(h.d.elapsed, 600);
  assert.equal(h.d.capped, true);
  assert.equal(h.d.message, 'Stopped at 10 minutes');
  const sent = h.requests.find((r) => r.url.endsWith('/transcribe'));
  assert.equal(sent.body.size, 44 + 600 * 16000 * 2);
  assert.deepEqual(h.inserted, ['hello']);
});

test('model startup wait is bounded and retains retryable audio', async (t) => {
  const h = setup(t);
  h.transcribe(() => response({ state: 'starting' }, 503));
  await h.d.start();
  const stopping = h.d.stop(); await turn();
  await h.advance(15 * 60000 + 1);
  await stopping;
  assert.match(h.d.error, /15 minutes/);
  assert.equal(h.d.canRetry, true);
  assert.deepEqual(h.inserted, []);
});
