// Real Svelte runes; fake local speech APIs only. No microphone or downloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { transform, build } from 'esbuild';
import { compileModule } from 'svelte/compiler';

globalThis.__browserSpeechGuards = { call: false, active: false };
const source = (await readFile(new URL('../ui/lib/browser-speech.svelte.ts', import.meta.url), 'utf8'))
  .replace("import { dictation } from './dictation.svelte.ts';", 'const dictation = globalThis.__browserSpeechGuards;')
  .replace("import { inCall } from './voice.svelte.ts';", 'const inCall = () => globalThis.__browserSpeechGuards.call;');
const js = await transform(source, { loader: 'ts' });
const compiled = compileModule(js.code, { filename: 'browser-speech.svelte.js', generate: 'client' });
const bundle = await build({ stdin: { contents: compiled.js.code, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'esm', platform: 'browser',
  define: { 'import.meta.url': JSON.stringify(new URL('../ui/lib/browser-speech.svelte.ts', import.meta.url).href) } });
const { createBrowserDictation, browserDictation, browserSpeechPack, checkBrowserSpeech,
  installBrowserSpeech, browserSpeech, speak, stopSpeech, speechChoice, neuralSpeech,
  loadNeuralSpeech, unloadNeuralSpeech, useSystemSpeech } = await import(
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
    const d = h.make(), starting = d.start(), rec = h.instances.at(-1);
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
  assert.equal(browserSpeechPack.status, 'downloadable'); assert.match(h.d.error, /explicitly/);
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

function neuralHarness(h) {
  const workers = [], nodes = [], messages = [];
  h.replace('Worker', class {
    constructor() { workers.push(this); }
    postMessage(data) { messages.push(data); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage?.({ data }); }
  });
  h.replace('AudioContext', class {
    async resume() {}
    async close() {}
    createBuffer() { return { copyToChannel() {} }; }
    createBufferSource() {
      const node = { connect() {}, start() {}, stop() { this.stopped = true; } };
      nodes.push(node); return node;
    }
  });
  return { workers, nodes, messages };
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('neural loading is explicit, cancellation cannot revive it, errors never choose a fallback', async t => {
  const h = setup(t), n = neuralHarness(h);
  assert.equal(n.workers.length, 0);
  const loading = loadNeuralSpeech(), first = n.workers[0], late = first.onmessage;
  assert.equal(speechChoice.engine, 'webgpu'); assert.equal(neuralSpeech.backend, null);
  assert.deepEqual(n.messages, [{ type: 'load', device: 'webgpu' }]);
  unloadNeuralSpeech(); late({ data: { type: 'ready', backend: 'webgpu', voices: [] } }); await loading;
  assert.equal(neuralSpeech.status, 'off'); assert.equal(first.terminated, true);
  assert.equal(neuralSpeech.backend, null);
  const failed = loadNeuralSpeech();
  n.workers[1].reply({ type: 'error', error: 'WebGPU unavailable' }); await failed;
  assert.equal(neuralSpeech.status, 'error'); assert.match(neuralSpeech.error, /WebGPU unavailable/);
  speak('no fallback', 'x'); await flush();
  assert.match(browserSpeech.error, /Natural voice is not loaded/); assert.equal(h.spoken.length, 0);
  const timed = loadNeuralSpeech(); t.mock.timers.tick(180_000); await timed;
  assert.equal(neuralSpeech.status, 'error'); assert.match(neuralSpeech.error, /timed out/);
  assert.equal(n.workers.at(-1).terminated, true);
  h.replace('Worker', class { constructor() { throw new Error('worker blocked'); } });
  await loadNeuralSpeech(); assert.match(neuralSpeech.error, /worker blocked/);
});

test('neural chunks retain words, selected voice, and Stop rejects stale playback and inference', async t => {
  const h = setup(t), n = neuralHarness(h);
  const loading = loadNeuralSpeech();
  n.workers[0].reply({ type: 'ready', backend: 'webgpu', voices: [{ id: 'af_heart' }] }); await loading;
  assert.equal(neuralSpeech.backend, 'webgpu');
  speechChoice.neuralVoice = 'af_heart';
  const text = 'An asymmetric opening. ' + 'boundary '.repeat(43) + 'End.';
  speak(text, 'long'); await flush();
  while (browserSpeech.speaking) {
    const message = n.messages.at(-1);
    assert.equal(message.type, 'generate'); assert.ok(message.text.length <= 180);
    assert.equal(message.voice, 'af_heart');
    n.workers[0].reply({ type: 'audio', samples: new Float32Array(240), rate: 24000 }); await flush();
    n.nodes.at(-1).onended(); await flush();
  }
  assert.equal(n.messages.filter(m => m.type === 'generate').map(m => m.text).join(' '), text.trim());
  speak('old playback', 'old'); await flush();
  n.workers[0].reply({ type: 'audio', samples: new Float32Array(240), rate: 24000 }); await flush();
  const old = n.nodes.at(-1), ended = old.onended;
  stopSpeech(); assert.equal(old.stopped, true);
  speak('new playback', 'new'); await flush();
  n.workers[0].reply({ type: 'audio', samples: new Float32Array(240), rate: 24000 }); await flush();
  const current = n.nodes.at(-1); ended(); await flush();
  assert.equal(browserSpeech.key, 'new'); stopSpeech(); assert.equal(current.stopped, true);
  speak('cancel inference', 'cancel'); await flush();
  stopSpeech(); await flush(); assert.equal(n.workers[0].terminated, true);
  assert.equal(browserSpeech.error, null); assert.equal(neuralSpeech.status, 'off');
  assert.equal(neuralSpeech.backend, null);
  useSystemSpeech();
  h.voices([{ voiceURI: 'a', lang: 'en-US', localService: true }, { voiceURI: 'b', lang: 'en-GB', localService: true }]);
  speechChoice.systemVoice = 'b'; speak('chosen voice', 'system');
  assert.equal(h.spoken.at(-1).voice.voiceURI, 'b');
});

test('backend readiness, explicit system switch and reload reject stale initialization', async t => {
  const h = setup(t), n = neuralHarness(h);
  const first = loadNeuralSpeech(), late = n.workers[0].onmessage, lateError = n.workers[0].onerror;
  useSystemSpeech(); await first;
  const second = loadNeuralSpeech();
  late({ data: { type: 'ready', backend: 'webgpu', voices: [] } });
  lateError();
  assert.equal(neuralSpeech.status, 'loading'); assert.equal(neuralSpeech.backend, null);
  useSystemSpeech(); await second;
  assert.equal(neuralSpeech.status, 'off');
  const incompatible = loadNeuralSpeech();
  n.workers[2].reply({ type: 'ready', backend: 'wasm', voices: [] }); await incompatible;
  assert.equal(neuralSpeech.status, 'error'); assert.equal(neuralSpeech.backend, null);
  assert.match(neuralSpeech.error, /initialization was not confirmed/);
  const third = loadNeuralSpeech();
  n.workers[3].reply({ type: 'ready', backend: 'webgpu', voices: [] }); await third;
  assert.equal(neuralSpeech.backend, 'webgpu'); assert.equal(h.spoken.length, 0);
  useSystemSpeech();
  assert.equal(speechChoice.engine, 'system'); assert.equal(neuralSpeech.backend, null);
  assert.equal(n.workers[3].terminated, true); assert.equal(browserSpeech.speaking, false);
});

test('worker requires actual GPU model initialization, not just an adapter; CPU is rejected', async () => {
  const workerSource = (await readFile(new URL('../ui/lib/neural-tts.worker.ts', import.meta.url), 'utf8'))
    .replace("import { KokoroTTS } from 'kokoro-js';", '')
    .replace("import { env } from '@huggingface/transformers';", '');
  const { code } = await transform(workerSource, { loader: 'ts' });
  const replies = [], pending = deferred();
  let initializes = 0, fail = true;
  const sandbox = {
    env: { backends: { onnx: { wasm: {} } } },
    caches: { open() {} }, fetch() { assert.fail('No network permitted in worker protocol test'); },
    navigator: { gpu: { async requestAdapter() { return {}; } } },
    postMessage: message => replies.push(message),
    KokoroTTS: { async from_pretrained(model, options) {
      initializes++; assert.equal(options.device, 'webgpu'); assert.equal(options.dtype, 'fp32');
      await pending.promise;
      if (fail) throw new Error('GPU model allocation failed');
      return { tokenizer: () => ({}), voices: {} };
    } },
  };
  runInNewContext(code, sandbox);
  await sandbox.onmessage({ data: { type: 'load', device: 'wasm' } });
  assert.equal(initializes, 0); assert.equal(replies.at(-1).type, 'error'); replies.length = 0;
  const initializing = sandbox.onmessage({ data: { type: 'load', device: 'webgpu' } });
  await flush(); assert.equal(initializes, 1); assert.equal(replies.length, 0);
  pending.resolve(); await initializing;
  assert.equal(replies.at(-1).type, 'error'); assert.match(replies.at(-1).error, /allocation failed/);
  assert.equal(replies.some(r => r.type === 'ready'), false);
  fail = false; await sandbox.onmessage({ data: { type: 'load', device: 'webgpu' } });
  assert.equal(replies.at(-1).type, 'ready'); assert.equal(replies.at(-1).backend, 'webgpu');
});
