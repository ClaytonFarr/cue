// Real Svelte runes; fake local speech APIs only. No microphone or downloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { transform, build } from 'esbuild';
import { compileModule } from 'svelte/compiler';

globalThis.__browserSpeechGuards = { call: false, active: false };
// Parakeet, the mic, storage and Phonon are fakes the tests control.
const fakes = globalThis.__speechFakes = {
  parakeet: { enabled: false, status: 'unsupported' }, ensure: async () => false, transcribed: [], frames: null, micStops: 0,
  stored: new Map(), phonon: null,
};
const source = (await readFile(new URL('../ui/lib/browser-speech.svelte.ts', import.meta.url), 'utf8'))
  .replace("import { dictation } from './dictation.svelte.ts';", 'const dictation = globalThis.__browserSpeechGuards;')
  .replace("import { inCall } from './voice.svelte.ts';", 'const inCall = () => globalThis.__browserSpeechGuards.call;')
  .replace("import { ensureParakeet, parakeet, transcribe } from './browser-stt.svelte.ts';", `const F = globalThis.__speechFakes;
const parakeet = F.parakeet, ensureParakeet = () => F.ensure();
const transcribe = async (samples) => { F.transcribed.push(samples.length); return 'parakeet words'; };`)
  .replace("import { dbfs, openMic, type Mic } from './mic.ts';", `type Mic = any;
const dbfs = (f: Float32Array) => 10 * Math.log10(f.reduce((a, x) => a + x * x, 0) / Math.max(1, f.length) + 1e-12);
const openMic = async (onframe: (f: Float32Array) => void) => { F.frames = onframe; return { stop() { F.micStops++; }, enabled: true }; };`)
  .replace("import { store } from './api.ts';", `const store = { get: (k: string) => F.stored.get(k) ?? null, set: (k: string, v: string | null) => v === null ? F.stored.delete(k) : F.stored.set(k, v) };`)
  .replaceAll("await import('phonon-tts')", 'await F.phonon').replace("import('phonon-tts').then", 'Promise.resolve(F.phonon).then');
const js = await transform(source, { loader: 'ts' });
const compiled = compileModule(js.code, { filename: 'browser-speech.svelte.js', generate: 'client' });
const bundle = await build({ stdin: { contents: compiled.js.code, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'browser',
  define: { 'import.meta.url': JSON.stringify(new URL('../ui/lib/browser-speech.svelte.ts', import.meta.url).href) } });
const { createBrowserDictation, browserDictation, browserSpeechPack, checkBrowserSpeech,
  installBrowserSpeech, browserSpeech, speak, stopSpeech, speechChoice, neuralSpeech,
  loadNeuralSpeech, useSystemSpeech, chooseNeuralVoice } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const result = (...items) => ({ results: items.map(([text, isFinal]) => ({ 0: { transcript: text }, isFinal })) });

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const instances = [], inserted = [], controllers = [], requests = [], spoken = [];
  let available = async () => 'available', install = async () => true;
  let voices = [{ name: 'remote', lang: 'en-US', localService: false }, { name: 'local', lang: 'en-US', localService: true }];
  class Recognition {
    processLocally = false;
    starts = 0; stops = 0; aborts = 0;
    constructor() { instances.push(this); }
    static async available(options) { requests.push(['available', options]); return available(); }
    static async install(options) { requests.push(['install', options]); return install(); }
    start() {
      assert.equal(this.processLocally, true); assert.equal(this.lang, 'en-US');
      assert.equal(this.continuous, true); assert.equal(this.interimResults, false);
      this.starts++; this.onstart?.();
    }
    stop() { this.stops++; }
    abort() { this.aborts++; }
  }
  const originals = new Map();
  function replace(key, value) {
    if (!originals.has(key)) originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  replace('SpeechRecognition', Recognition);
  replace('webkitSpeechRecognition', undefined);
  replace('fetch', () => { assert.fail('No network requests permitted'); });
  replace('speechSynthesis', { cancel() {}, getVoices: () => voices, speak: item => spoken.push(item) });
  replace('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  globalThis.__browserSpeechGuards.call = globalThis.__browserSpeechGuards.active = false;
  const make = () => { const d = createBrowserDictation(text => inserted.push(text)); controllers.push(d); return d; };
  const d = make();
  t.after(() => {
    controllers.forEach(d => d.destroy()); useSystemSpeech(); speechChoice.systemVoice = '';
    for (const [, options] of requests) assert.deepEqual(options, { langs: ['en-US'], processLocally: true, quality: 'command' });
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  return { d, make, instances, inserted, requests, spoken, replace, Recognition,
    availability: fn => { available = fn; }, install: fn => { install = fn; }, voices: v => { voices = v; } };
}

test('rejects absent processLocally or available API without remote fallback', async t => {
  const h = setup(t);
  h.replace('SpeechRecognition', class extends h.Recognition { constructor() { super(); delete this.processLocally; } });
  await h.d.start();
  assert.match(h.d.error, /not supported/); assert.equal(browserDictation.active, false);
  assert.equal(h.instances[0].starts, 0); assert.equal(h.requests.length, 0);
  h.replace('SpeechRecognition', class { start() { assert.fail('remote start'); } });
  await h.d.start(); assert.match(h.d.error, /not supported/);
});

test('final results insert once on end, double stop shares completion, never restarts', async t => {
  const h = setup(t); await h.d.start();
  const rec = h.instances[0], end = rec.onend;
  rec.onresult(result(['hello', true], ['partial', false]));
  rec.onresult(result(['hello', true], ['world', true], ['ignored', false]));
  assert.deepEqual(h.inserted, []);
  const one = h.d.stop(), two = h.d.stop();
  assert.equal(rec.stops, 1); assert.equal(h.d.transcribing, true);
  end(); end(); await Promise.all([one, two]);
  assert.deepEqual(h.inserted, ['hello world']); assert.equal(rec.starts, 1);
  assert.equal(browserDictation.active, false); assert.equal(h.d.canRetry, false);
  await h.d.retry(); assert.equal(rec.starts, 1);
});

test('empty recognition reports browser events, not an unsupported silence diagnosis', async t => {
  const h = setup(t); await h.d.start();
  let rec = h.instances.at(-1);
  const staleAudio = rec.onaudiostart, staleSpeech = rec.onspeechstart;
  rec.onend();
  assert.match(h.d.message, /No final transcript returned/);
  assert.match(h.d.message, /audio-start no; speech-start no; result batches 0; interim results 0; end automatic/);
  await h.d.start(); rec = h.instances.at(-1);
  rec.onaudiostart(); rec.onspeechstart();
  rec.onresult(result(['unfinished words', false]));
  const stopping = h.d.stop(); rec.onend(); await stopping;
  assert.match(h.d.message, /audio-start yes; speech-start yes; result batches 1; interim results 1; end after Finish/);
  assert.deepEqual(h.inserted, []);
  await h.d.start(); rec = h.instances.at(-1);
  staleAudio(); staleSpeech(); rec.onend();
  assert.match(h.d.message, /audio-start no; speech-start no/);
  await h.d.start(); rec = h.instances.at(-1);
  rec.onerror({ error: 'no-speech' });
  assert.equal(h.d.error, 'Local speech recognition: no-speech');
});

test('Finish accepts a final result before end without sending or losing existing draft text', async t => {
  const h = setup(t); let draft = 'Keep this';
  const d = createBrowserDictation(text => { draft += ' ' + text; });
  t.after(() => d.destroy());
  await d.start(); const rec = h.instances.at(-1);
  const stopping = d.stop();
  rec.onresult(result(['new words', true]));
  assert.equal(draft, 'Keep this');
  rec.onend(); await stopping;
  assert.equal(draft, 'Keep this new words');
});

test('cancel, destroy and errors discard finals and reject captured stale callbacks', async t => {
  const h = setup(t);
  for (const action of ['cancel', 'destroy', 'error']) {
    const d = h.make(); await d.start(); const rec = h.instances.at(-1);
    const end = rec.onend, onresult = rec.onresult, start = rec.onstart;
    rec.onresult(result(['discard', true]));
    const waiting = d.stop();
    if (action === 'error') rec.onerror({ error: 'network' }); else d[action]();
    await waiting;
    onresult(result(['stale', true])); start(); end();
    assert.equal(browserDictation.active, false); assert.equal(rec.aborts, 1);
    if (action === 'destroy') { await d.start(); assert.equal(rec.starts, 1); }
    if (action === 'error') assert.match(d.error, /network/);
  }
  assert.deepEqual(h.inserted, []);
});

test('delayed availability cannot resurrect stopped, cancelled, destroyed or timed-out starts', async t => {
  const h = setup(t);
  for (const action of ['stop', 'cancel', 'destroy', 'timeout']) {
    const pending = deferred(); h.availability(() => pending.promise);
    const d = h.make(), starting = d.start();
    await flush(); const rec = h.instances.at(-1);
    if (action === 'timeout') t.mock.timers.tick(30_000); else await d[action]();
    pending.resolve('available'); await starting;
    assert.equal(rec.starts, 0); assert.equal(d.busy, false);
  }
  assert.deepEqual(h.inserted, []);
});

test('single owner, calls and production dictation block starts, including availability races', async t => {
  const h = setup(t); await h.d.start(); const other = h.make();
  await other.start(); assert.match(other.error, /Another composer/);
  h.d.cancel();
  for (const guard of ['call', 'active']) {
    globalThis.__browserSpeechGuards[guard] = true;
    await other.start(); assert.equal(h.instances.length, 1);
    globalThis.__browserSpeechGuards[guard] = false;
  }
  const pending = deferred(); h.availability(() => pending.promise);
  const starting = other.start(); globalThis.__browserSpeechGuards.call = true;
  pending.resolve('available'); await starting;
  assert.equal(h.instances[1].starts, 0); assert.equal(browserDictation.active, false);
});

test('cap at ten minutes; missing end times out without inserting partial final text', async t => {
  const h = setup(t); await h.d.start(); const rec = h.instances[0], end = rec.onend;
  rec.onresult(result(['not committed', true]));
  t.mock.timers.tick(600_000);
  assert.equal(h.d.capped, true); assert.equal(h.d.elapsed, 600); assert.equal(rec.stops, 1);
  const waiting = h.d.stop(); t.mock.timers.tick(10_000); await waiting; end();
  assert.match(h.d.error, /did not stop/); assert.equal(browserDictation.active, false);
  assert.deepEqual(h.inserted, []);
});

test('missing pack never installs implicitly; explicit install never starts recognition', async t => {
  const h = setup(t); h.availability(async () => 'downloadable');
  await checkBrowserSpeech(); await h.d.start();
  assert.equal(browserSpeechPack.status, 'downloadable'); assert.match(h.d.error, /not turned on/);
  assert.equal(h.requests.filter(([kind]) => kind === 'install').length, 0);
  const pending = deferred(); h.install(() => pending.promise);
  const installing = installBrowserSpeech(); assert.equal(installBrowserSpeech(), installing);
  h.d.destroy(); h.availability(async () => 'available'); pending.resolve(true); await installing;
  assert.equal(browserSpeechPack.status, 'available');
  assert.equal(h.instances.reduce((n, r) => n + r.starts, 0), 0);
  assert.equal(h.requests.filter(([kind]) => kind === 'install').length, 1);
});

test('stale pack checks cannot overwrite explicit installation status', async t => {
  const h = setup(t), pending = deferred(); h.availability(() => pending.promise);
  const checking = checkBrowserSpeech();
  h.availability(async () => 'available'); await installBrowserSpeech();
  pending.resolve('downloadable'); await checking;
  assert.equal(browserSpeechPack.status, 'available');
});

test('read aloud selects only a local English voice; stale events cannot cancel new speech', async t => {
  const h = setup(t);
  speak('first', 'a'); const first = h.spoken[0], oldEnd = first.onend, oldError = first.onerror;
  assert.equal(first.voice.localService, true); assert.equal(first.text, 'first');
  speak('second', 'b'); oldEnd(); oldError({ error: 'stale' });
  assert.equal(browserSpeech.key, 'b'); assert.equal(browserSpeech.speaking, true);
  stopSpeech(); assert.equal(browserSpeech.speaking, false); assert.equal(browserSpeech.key, null);
  h.voices([{ lang: 'en-US', localService: false }]); speak('no remote', 'c');
  assert.equal(h.spoken.length, 2); assert.match(browserSpeech.error, /No local English/);
  assert.equal(browserSpeech.key, 'c', 'the failed reply owns its visible error');
  h.voices([]); speak('not loaded', 'd'); assert.equal(h.spoken.length, 2);
  assert.equal(browserSpeech.key, 'd');
  h.voices([{ lang: 'en-US', localService: true }]); speak('stop before listening', 'e');
  await h.d.start();
  assert.equal(browserSpeech.speaking, false, 'dictation must not transcribe read-aloud output');
});

test('dictation uses Chrome unless Accurate Dictation is on; Parakeet then records and transcribes the take', async t => {
  const h = setup(t);
  fakes.parakeet.enabled = false; fakes.ensure = async () => assert.fail('Parakeet must not load while it is off');
  await h.d.start();
  assert.equal(h.instances.length, 1, 'off: Chrome recognizes'); await h.d.cancel?.();
  h.d.cancel();
  fakes.parakeet.enabled = true; fakes.ensure = async () => false;
  await h.d.start();
  assert.equal(h.instances.length, 2, 'on but not loadable here: Chrome recognizes');
  assert.equal(h.d.metered, false, 'the fallback has no meter, so the wave must ripple'); h.d.cancel();
  fakes.ensure = async () => true; fakes.transcribed = [];
  await h.d.start();
  assert.equal(h.instances.length, 2, 'on and loaded: no Chrome recognition');
  assert.equal(h.d.recording, true);
  assert.equal(h.d.metered, true);
  fakes.frames(new Float32Array(512)); fakes.frames(new Float32Array(512).fill(0.1));
  assert.ok(Math.abs(h.d.level - 0.1) < 1e-3, `level is the frame's RMS: ${h.d.level}`);
  const stops = fakes.micStops;
  await h.d.stop();
  assert.deepEqual(fakes.transcribed, [1024]); assert.equal(fakes.micStops, stops + 1);
  assert.deepEqual(h.inserted, ['parakeet words']); assert.equal(browserDictation.active, false);
  assert.equal(h.d.level, 0); assert.equal(h.d.metered, false);
  fakes.parakeet.enabled = false;
});

function phononHarness(h) {
  const nodes = [], loads = [], streams = [];
  let cleared = 0;
  class Model {
    sampleRate = 24000; device = 'webgpu'; voices = ['default']; disposed = false;
    async addVoice(id) { this.voices.push(id); }
    dispose() { this.disposed = true; }
    stream(text, { voice, signal }) {
      const chunks = []; let wake = null; const s = { text, voice, signal, push(n) { chunks.push(new Float32Array(n)); wake?.(); }, end() { this.done = true; wake?.(); } };
      streams.push(s);
      return (async function* () {
        while (true) {
          if (signal.aborted) return;
          if (chunks.length) { yield chunks.shift(); continue; }
          if (s.done) return;
          await new Promise(r => { wake = r; signal.addEventListener('abort', r, { once: true }); });
        }
      })();
    }
  }
  fakes.phonon = {
    DEFAULT_MODEL: 'hf://example/tts@pinned',
    PhononTTS: { async load(options) { const d = deferred(); loads.push({ options, d }); const m = await d.promise; if (m instanceof Error) throw m; return m; } },
    clearCache: async () => { cleared++; return true; },
  };
  h.replace('AudioContext', class {
    currentTime = 0;
    async resume() {}
    async close() {}
    createAnalyser() { return { connect() {} }; }
    createBuffer(_c, length, rate) { const data = new Float32Array(length); return { duration: length / rate, getChannelData: () => data }; }
    createBufferSource() { const node = { connect() {}, start(at) { this.at = at; } }; nodes.push(node); return node; }
  });
  return { nodes, loads, streams, Model, cleared: () => cleared };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('natural voice downloads only from the switch, remembers it, and turning it off deletes the download', async t => {
  const h = setup(t), n = phononHarness(h);
  speak('system first', 'a');
  assert.equal(n.loads.length, 0); assert.equal(h.spoken.length, 1);
  const loading = loadNeuralSpeech();
  await flush(); assert.equal(n.loads.length, 1); assert.equal(n.loads[0].options.device, 'auto');
  assert.equal(speechChoice.engine, 'neural'); assert.equal(fakes.stored.get('voice:natural'), 'on');
  const late = n.loads[0];
  useSystemSpeech(); late.d.resolve(new n.Model()); await loading;
  assert.equal(neuralSpeech.status, 'off', 'a load that was cancelled cannot come back');
  assert.equal(fakes.stored.has('voice:natural'), false); await flush(); assert.equal(n.cleared(), 1);
  const failing = loadNeuralSpeech(); await flush();
  n.loads[1].d.resolve(new Error('no GPU and no WASM')); await failing;
  assert.equal(neuralSpeech.status, 'error'); assert.match(neuralSpeech.error, /no GPU/);
  speak('no silent fallback', 'x'); await flush();
  assert.equal(h.spoken.length, 1, 'a failed natural voice never switches to the system voice by itself');
  useSystemSpeech();
});

test('natural voice plays its stream without gaps, resolves when playback ends, and Stop drops stale audio', async t => {
  const h = setup(t), n = phononHarness(h);
  h.replace('caches', { open: async () => ({ match: async () => ({ ok: true, blob: async () => new Blob(['voice']) }) }) });
  const loading = loadNeuralSpeech(); await flush();
  const model = new n.Model(); n.loads[0].d.resolve(model); await loading;
  assert.equal(neuralSpeech.status, 'ready');
  chooseNeuralVoice('Harper');
  let ended = false;
  const playing = speak('Hello there.', 'one').then(() => { ended = true; }); await flush();
  const s = n.streams[0];
  assert.equal(s.voice, 'Harper'); assert.ok(model.voices.includes('Harper'));
  s.push(2400); await flush(); s.push(4800); await flush(); s.end(); await flush();
  assert.deepEqual(n.nodes.map(x => +x.at.toFixed(3)), [0.05, 0.15], 'the second chunk starts where the first ends');
  assert.equal(ended, false, 'speak() resolves only when the audio finishes');
  n.nodes.at(-1).onended(); await playing;
  assert.equal(browserSpeech.speaking, false);
  speak('old', 'old'); await flush();
  const old = n.streams[1];
  speak('new', 'new'); await flush();
  assert.equal(old.signal.aborted, true);
  old.push(2400); await flush();
  assert.equal(n.nodes.length, 2, 'audio from a stopped reply never plays');
  assert.equal(browserSpeech.key, 'new');
  stopSpeech(); useSystemSpeech();
});

test('selecting another voice after reload caches it before the first reply', async t => {
  const h = setup(t), n = phononHarness(h);
  const added = [];
  h.replace('caches', { open: async () => ({ match: async () => undefined, add: async url => added.push(url) }) });
  speechChoice.engine = 'neural';
  chooseNeuralVoice('Zoey'); await flush();
  assert.equal(added.length, 1);
  assert.match(added[0], /\/voices\/NbpkqMVS3CJeq2j8\.safetensors$/);
  assert.equal(n.loads.length, 0);
  assert.equal(neuralSpeech.status, 'off');
});

test('a remembered natural voice loads from the cache on the first reply', async t => {
  const h = setup(t), n = phononHarness(h);
  h.replace('caches', { open: async () => ({ match: async () => ({ ok: true, blob: async () => new Blob(['cached']) }) }) });
  speechChoice.engine = 'neural';
  const playing = speak('Later page load.', 'reply'); await flush();
  assert.match(n.loads[0].options.model.weights.q8, /^blob:/);
  assert.equal(n.loads[0].options.cache, false);
  assert.equal(n.loads.length, 1); n.loads[0].d.resolve(new n.Model()); await flush();
  n.streams[0].push(2400); n.streams[0].end(); await flush();
  n.nodes.at(-1).onended(); await playing;
  assert.equal(browserSpeech.error, null); assert.equal(h.spoken.length, 0);
  useSystemSpeech();
});

test('an evicted lifelike model cannot trigger a download while speaking', async t => {
  const h = setup(t), n = phononHarness(h);
  h.replace('caches', { open: async () => ({ match: async () => undefined }) });
  speechChoice.engine = 'neural';
  await speak('Do not download.', 'reply');
  assert.match(browserSpeech.error, /missing/);
  assert.equal(n.loads.length, 0);
});
