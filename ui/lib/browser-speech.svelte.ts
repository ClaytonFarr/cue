import { dictation } from './dictation.svelte.ts';
import { inCall } from './voice.svelte.ts';
import { ensureParakeet, parakeet, transcribe } from './browser-stt.svelte.ts';
import { dbfs, openMic, type Mic } from './mic.ts';
import { store } from './api.ts';

type PackStatus = 'unchecked' | 'checking' | 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'error';
type Options = { langs: string[]; processLocally: true; quality: 'command' };
type Result = { isFinal: boolean; [index: number]: { transcript: string } };
export type Recognition = {
  processLocally: boolean; lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onaudiostart: (() => void) | null; onspeechstart: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<Result> }) => void) | null;
  start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
};
type RecognitionConstructor = {
  new(): Recognition;
  available?: (options: Options) => Promise<string>;
  install?: (options: Options) => Promise<boolean>;
};
const options = (): Options => ({ langs: ['en-US'], processLocally: true, quality: 'command' });
const QUALITY = 'Local English (en-US) · browser default command quality, not guaranteed dictation quality';
function constructor(): RecognitionConstructor | undefined {
  const scope = globalThis as typeof globalThis & {
    SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}
export function localRecognition() {
  const Ctor = constructor();
  if (!Ctor?.available) throw new Error('On-device speech recognition is not supported in this browser');
  const recognition = new Ctor();
  if (!('processLocally' in recognition)) throw new Error('On-device speech recognition is not supported in this browser');
  recognition.processLocally = true;
  if (recognition.processLocally !== true) throw new Error('On-device speech recognition could not be enabled');
  return { Ctor, recognition };
}
export async function availability(Ctor: RecognitionConstructor): Promise<PackStatus> {
  const status = await Ctor.available!(options());
  if (!['available', 'unavailable', 'downloadable', 'downloading'].includes(status)) {
    throw new Error('Unrecognized local language pack status');
  }
  return status as PackStatus;
}

export const browserSpeechPack = $state({
  status: 'unchecked' as PackStatus, error: null as string | null,
  language: 'en-US', quality: 'command', message: QUALITY,
});
let packGeneration = 0;
let installing: Promise<void> | null = null;

/** Checks only: never downloads or starts recognition. */
export async function checkBrowserSpeech(): Promise<void> {
  if (installing) return installing;
  const id = ++packGeneration;
  browserSpeechPack.status = 'checking';
  browserSpeechPack.error = null;
  try {
    const { Ctor } = localRecognition();
    const status = await availability(Ctor);
    if (id === packGeneration) browserSpeechPack.status = status;
  } catch (error) {
    if (id !== packGeneration) return;
    browserSpeechPack.status = 'unsupported';
    browserSpeechPack.error = String(error instanceof Error ? error.message : error);
  }
}

/** Settings button only: explicit consent to download. Completion never starts a mic. */
export function installBrowserSpeech(): Promise<void> {
  if (installing) return installing;
  const id = ++packGeneration;
  browserSpeechPack.status = 'downloading';
  browserSpeechPack.error = null;
  installing = (async () => {
    try {
      const { Ctor } = localRecognition();
      if (!Ctor.install) throw new Error('Local language pack installation is not supported');
      if (!await Ctor.install(options())) throw new Error('Local English language pack installation failed');
      const status = await availability(Ctor);
      if (id === packGeneration) browserSpeechPack.status = status;
    } catch (error) {
      if (id !== packGeneration) return;
      browserSpeechPack.status = 'error';
      browserSpeechPack.error = error instanceof Error ? error.message : String(error);
    }
  })().finally(() => { installing = null; });
  return installing;
}

/** Consumers must also block production dictation/call starts while this is active. */
export const browserDictation = $state({ active: false, busy: false });
let owner: object | null = null;

/** Chrome's on-device recognizer, or Parakeet when the person turned it on and it loads here. */
export async function speechEngine(): Promise<'parakeet' | 'chrome'> {
  return parakeet.enabled && await ensureParakeet() ? 'parakeet' : 'chrome';
}
const join = (frames: Float32Array[]) => {
  const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) { out.set(f, at); at += f.length; }
  return out;
};

export function createBrowserDictation(ontext: (text: string) => void) {
  const state = $state({
    recording: false, preparing: false, transcribing: false, showTranscribing: false,
    busy: false, readiness: 'idle' as 'idle' | 'starting' | 'ready' | 'error',
    error: null as string | null, message: '', canRetry: false,
    elapsed: 0, level: 0, metered: false, capped: false, ms: null as number | null,
  });
  const identity = {};
  let generation = 0, destroyed = false;
  let recognition: Recognition | null = null;
  let finals = new Map<number, string>();
  let audioStarted = false, speechStarted = false, finishRequested = false;
  let resultBatches = 0, interimResults = 0;
  let tick: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  let stopped: Promise<void> | null = null;
  let settle: (() => void) | null = null;
  let mic: Mic | null = null;
  let frames: Float32Array[] = [];
  let take: AbortController | null = null;
  const current = (id: number) => !destroyed && generation === id;
  function cleanup(abort: boolean) {
    ++generation;
    clearInterval(tick); clearTimeout(deadline); clearTimeout(cap);
    const rec = recognition;
    recognition = null;
    if (rec) {
      rec.onstart = rec.onend = rec.onerror = rec.onresult = rec.onaudiostart = rec.onspeechstart = null;
      if (abort) { try { rec.abort(); } catch {} }
    }
    finals.clear(); state.level = 0; state.metered = false;
    mic?.stop(); mic = null; frames = []; take?.abort(); take = null;
    state.recording = state.preparing = state.transcribing = state.showTranscribing = state.busy = false;
    settle?.(); settle = null; stopped = null;
    if (owner === identity) {
      owner = null; browserDictation.active = browserDictation.busy = false;
    }
  }
  function cancel() {
    cleanup(true);
    Object.assign(state, { readiness: 'idle', error: null, message: '', elapsed: 0, capped: false, ms: null });
  }
  function fail(error: unknown) {
    cleanup(true);
    state.readiness = 'error'; state.message = '';
    state.error = error instanceof Error ? error.message : String(error);
  }
  async function start() {
    if (destroyed || state.busy) return;
    if (inCall() || dictation.active || owner) {
      state.error = inCall() ? 'The call is using the mic' : 'Another composer is using dictation';
      return;
    }
    cancel();
    stopSpeech();
    audioStarted = speechStarted = finishRequested = false;
    resultBatches = interimResults = 0;
    owner = identity; browserDictation.active = browserDictation.busy = state.busy = true;
    state.preparing = true; state.readiness = 'starting'; state.message = QUALITY;
    const id = generation;
    deadline = setTimeout(() => { if (current(id)) fail('Local speech recognition did not start in 30 seconds'); }, 30_000);
    try {
      const engine = await speechEngine();
      if (!current(id)) return;
      if (engine === 'parakeet') return await startParakeet(id);
      const local = localRecognition();
      recognition = local.recognition;
      const status = await availability(local.Ctor);
      if (!current(id)) return;
      if (status !== 'available') throw new Error(status === 'unavailable' ? 'This browser has no built-in dictation. Choose More Accurate in Settings › Voice › Dictation.'
        : 'Built-In dictation is not turned on. Turn it on in Settings › Voice › Dictation.');
      if (inCall() || dictation.active) throw new Error('The mic is now in use');
      const rec = recognition!;
      rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = false;
      rec.onstart = () => { if (current(id) && state.preparing) started(id); };
      rec.onaudiostart = () => { if (current(id)) audioStarted = true; };
      rec.onspeechstart = () => { if (current(id)) speechStarted = true; };
      rec.onresult = (event) => {
        if (!current(id)) return;
        resultBatches++;
        interimResults = 0;
        for (let i = 0; i < event.results.length; i++) {
          if (event.results[i].isFinal) finals.set(i, event.results[i][0].transcript);
          else interimResults++;
        }
      };
      rec.onerror = (event) => { if (current(id)) fail(`Local speech recognition: ${event.error}`); };
      rec.onend = () => {
        if (!current(id)) return;
        const text = [...finals.entries()].sort(([a], [b]) => a - b).map(([, value]) => value.trim()).filter(Boolean).join(' ');
        cleanup(false);
        state.readiness = 'ready';
        // Missing final text does not establish silence or even microphone capture.
        // These are browser event observations, never audio or transcript logs.
        state.message = !text
          ? `No final transcript returned. Browser events: audio-start ${audioStarted ? 'yes' : 'no'}; speech-start ${speechStarted ? 'yes' : 'no'}; result batches ${resultBatches}; interim results ${interimResults}; end ${state.capped ? 'after time limit' : finishRequested ? 'after Finish' : 'automatic'}.`
          : state.capped ? 'Stopped at 10 minutes' : QUALITY;
        if (text) ontext(text);
      };
      rec.start();
    } catch (error) { if (current(id)) fail(error); }
  }
  function started(id: number) {
    clearTimeout(deadline);
    state.preparing = false; state.recording = true; state.readiness = 'ready';
    const begun = Date.now();
    tick = setInterval(() => { if (current(id)) state.elapsed = Math.min(600, (Date.now() - begun) / 1000); }, 100);
    cap = setTimeout(() => {
      if (current(id)) { state.capped = true; state.elapsed = 600; void stop(); }
    }, 600_000);
  }
  async function startParakeet(id: number) {
    state.message = '';
    const opened = await openMic((frame) => {
      if (!current(id) || !state.recording) return;
      frames.push(frame);
      state.level = Math.sqrt(10 ** (dbfs(frame) / 10)); // RMS, as the Mac dictation's meter
    }, { echoCancellation: false });
    if (!current(id)) return opened.stop();
    mic = opened;
    state.metered = true; // Parakeet's own mic: the wave follows its loudness
    started(id);
  }
  async function finishParakeet() {
    const id = generation;
    state.recording = false; state.transcribing = state.showTranscribing = true;
    state.message = 'Transcribing…';
    clearInterval(tick); clearTimeout(cap);
    mic?.stop(); mic = null;
    const audio = join(frames); frames = [];
    take = new AbortController();
    try {
      const text = await transcribe(audio, take.signal);
      if (!current(id)) return;
      cleanup(false);
      state.readiness = 'ready';
      state.message = text ? (state.capped ? 'Stopped at 10 minutes' : '') : "Didn't hear anything";
      if (text) ontext(text);
    } catch (error) { if (current(id)) fail(error); }
  }
  async function stop() {
    if (state.preparing) { cancel(); return; }
    if (mic) return finishParakeet();
    if (stopped) return stopped;
    if (!recognition || !state.recording) return;
    const id = generation;
    finishRequested = true;
    state.recording = false; state.transcribing = state.showTranscribing = true;
    state.message = 'Finishing local recognition…';
    clearInterval(tick); clearTimeout(cap);
    const waiting = new Promise<void>((resolve) => { settle = resolve; });
    stopped = waiting;
    deadline = setTimeout(() => { if (current(id)) fail('Local speech recognition did not stop in 10 seconds'); }, 10_000);
    try { recognition.stop(); } catch (error) { if (current(id)) fail(error); }
    return waiting;
  }
  return Object.assign(state, {
    start, stop, cancel,
    // Browser recognition retains no audio to retry. Start must be a fresh explicit action.
    async retry() {},
    destroy() { cancel(); destroyed = true; },
  });
}
export type BrowserDictation = ReturnType<typeof createBrowserDictation>;

export const browserSpeech = $state({ speaking: false, key: null as string | null, error: null as string | null });
let speechGeneration = 0;
let utterance: SpeechSynthesisUtterance | null = null;
/** engine: what plays replies. 'neural' is Phonon 31M, loaded only on an explicit request. */
export const speechChoice = $state({ systemVoice: '', neuralVoice: store.get('voice:natural-voice') ?? 'default',
  engine: (store.get('voice:natural') === 'on' ? 'neural' : 'system') as 'system' | 'neural' });
export const neuralSpeech = $state({ status: 'off' as 'off' | 'loading' | 'ready' | 'generating' | 'error', progress: '', error: '',
  backend: null as 'webgpu' | 'cpu' | null });
/** English voices from gradium/phonon-voices, pinned; selected in Settings, never fetched while speaking. */
const VOICE_BASE = 'https://huggingface.co/gradium/phonon-voices/resolve/0ee17205f254b5abc43b266c8a0f215565c352f7/voices/';
export const NEURAL_VOICES = [
  ['default', 'Reuben'], ['Zoey', 'NbpkqMVS3CJeq2j8'], ['Harper', '4SZHfMpw-p46Ywgs'], ['Everly', 'vjFyp2BcCyTlUmYb'],
  ['Easton', 'LMDIYE0Oa377Qh6Z'], ['Trevor', '0zLApsZfVLLNaEGl'], ['Russell', '_6Aslh2DxfmnRLmP'],
].map(([id, file]) => ({ id, name: id === 'default' ? file : id, url: id === 'default' ? null : `${VOICE_BASE}${file}.safetensors` }));
export const VOICE_SAMPLE = 'Your draft is ready. You can keep these words, change them, or discard this take. Nothing is sent until you choose Send.';
type Phonon = import('phonon-tts').PhononTTS;
let tts: Phonon | null = null;
let loadGeneration = 0;
let context: AudioContext | null = null;
let meter: AnalyserNode | null = null;
/** The lifelike voice's output while it reads, for Talk mode's motion; null for system voices, which can't be measured. */
export const speechMeter = () => (context && meter ? meter : null);
let stopStream: AbortController | null = null;
let finishPlayback: (() => void) | null = null;

function release() {
  ++loadGeneration;
  tts?.dispose(); tts = null;
  neuralSpeech.status = 'off'; neuralSpeech.progress = ''; neuralSpeech.backend = null;
}
/** Settings › Voice: Lifelike's Download (which shows the size), or a later speak() once it is on: then it loads from the browser's cache. */
export async function loadNeuralSpeech() {
  stopSpeech();
  await loadModel(true);
}
let modelLoad: Promise<void> | null = null;
function loadModel(download = false) {
  const run = modelLoad = loadModelNow(download).finally(() => { if (modelLoad === run) modelLoad = null; });
  return run;
}
// phonon-tts 0.8.2 resolves its model with an online lookup even on a cache hit, and
// silently downloads on eviction. On reload give its worker only local blob URLs.
async function cachedPhonon(source: string, urls: string[]) {
  const cache = await caches.open('phonon-tts-v1');
  const root = source.replace('hf://', 'https://huggingface.co/').replace('@', '/resolve/') + '/';
  async function local(...names: string[]) {
    for (const name of names) {
      const hit = await cache.match(root + name);
      if (!hit?.ok) continue;
      const url = URL.createObjectURL(await hit.blob());
      urls.push(url);
      return url;
    }
    throw new Error('Lifelike voice files are missing. Download them again in Settings › Voice.');
  }
  return { weights: { q8: await local('model.q8.gguf', 'model.safetensors') }, tokenizer: await local('tokenizer.json'),
    config: await local('config.json'), voices: { default: await local('voices/default.safetensors', 'embeddings/default.safetensors', 'default-voice.safetensors') } };
}
async function loadModelNow(download: boolean) {
  release();
  const id = loadGeneration;
  speechChoice.engine = 'neural'; store.set('voice:natural', 'on');
  neuralSpeech.status = 'loading'; neuralSpeech.error = '';
  const urls: string[] = [];
  try {
    const { PhononTTS, DEFAULT_MODEL } = await import('phonon-tts');
    const loaded: Record<string, [number, number]> = {};
    const model = await PhononTTS.load({ lang: 'en', quant: 'q8', device: 'auto',
      ...(!download && { model: await cachedPhonon(DEFAULT_MODEL, urls), cache: false }), onProgress: ({ file, loaded: done, total }) => {
      if (id !== loadGeneration) return;
      loaded[file] = [done, total ?? done];
      const [a, b] = Object.values(loaded).reduce(([x, y], [p, q]) => [x + p, y + q], [0, 0]);
      neuralSpeech.progress = b ? `${Math.round((100 * a) / b)}%` : '';
    } });
    if (id !== loadGeneration) return model.dispose();
    tts = model;
    const voice = NEURAL_VOICES.find(v => v.id === speechChoice.neuralVoice);
    if (voice?.url) {
      const hit = !download && await (await caches.open('phonon-tts-v1')).match(voice.url);
      if (!download && !hit) throw new Error('Download this voice again in Settings › Voice.');
      await model.addVoice(voice.id, hit ? await hit.blob() : voice.url);
    }
    if (id !== loadGeneration) return;
    neuralSpeech.backend = model.device;
    neuralSpeech.status = 'ready'; neuralSpeech.progress = '';
  } catch (error) {
    if (id !== loadGeneration) return;
    release(); neuralSpeech.status = 'error'; neuralSpeech.error = error instanceof Error ? error.message : String(error);
  } finally { urls.forEach(url => URL.revokeObjectURL(url)); }
}
/** Settings › Voice: choosing Built-In unloads the natural voice and deletes its download. */
export function useSystemSpeech() {
  stopSpeech(); release(); speechChoice.engine = 'system'; neuralSpeech.error = '';
  store.set('voice:natural', null);
  void import('phonon-tts').then((m) => m.clearCache()).catch(() => {});
}
export function chooseNeuralVoice(id: string) {
  stopSpeech(); speechChoice.neuralVoice = id; store.set('voice:natural-voice', id);
  const url = NEURAL_VOICES.find(v => v.id === id)?.url;
  if (speechChoice.engine !== 'neural' || !url || tts?.voices.includes(id)) return;
  // After a reload the model may be absent or using cache:false. Save the selection in Settings either way.
  const model = tts;
  const generation = loadGeneration;
  neuralSpeech.status = 'loading';
  const run = modelLoad = caches.open('phonon-tts-v1').then(async cache => {
    if (!(await cache.match(url))?.ok) await cache.add(url);
    if (generation !== loadGeneration) return;
    if (model) await model.addVoice(id, await (await cache.match(url))!.blob());
    if (generation === loadGeneration) neuralSpeech.status = model ? 'ready' : 'off';
  }).catch(error => {
    if (generation === loadGeneration) { neuralSpeech.status = 'error'; neuralSpeech.error = String(error); }
  }).finally(() => { if (modelLoad === run) modelLoad = null; });
}
export function unloadNeuralSpeech() { stopSpeech(); release(); neuralSpeech.error = ''; }

export function stopSpeech() {
  ++speechGeneration;
  if (utterance) utterance.onend = utterance.onerror = null;
  utterance = null;
  stopStream?.abort(); stopStream = null;
  if (neuralSpeech.status === 'generating') neuralSpeech.status = 'ready';
  finishPlayback?.(); finishPlayback = null;
  if (context) { void context.close().catch(() => {}); context = null; }
  browserSpeech.speaking = false; browserSpeech.key = null; browserSpeech.error = null;
  globalThis.speechSynthesis?.cancel();
}

async function speakNeural(text: string, id: number) {
  if (neuralSpeech.status === 'off' || neuralSpeech.status === 'loading') {
    if (modelLoad) await modelLoad;
    if (id === speechGeneration && neuralSpeech.status === 'off') await loadModel();
    if (id !== speechGeneration) return;
    if ((neuralSpeech.status as string) !== 'ready') throw new Error(neuralSpeech.error || 'The natural voice did not load');
  }
  const model = tts;
  if (neuralSpeech.status !== 'ready' || !model) throw new Error('The lifelike voice is not loaded. Download it in Settings › Voice, or choose Built-In.');
  const voice = NEURAL_VOICES.find(v => v.id === speechChoice.neuralVoice) ?? NEURAL_VOICES[0];
  if (voice.url && !model.voices.includes(voice.id)) throw new Error('Download this voice in Settings › Voice.');
  if (id !== speechGeneration) return;
  const audio = context = new AudioContext({ sampleRate: model.sampleRate });
  const out = meter = audio.createAnalyser();
  out.fftSize = 1024; // the mouth reads vowels from it (ui/lib/mouth.ts)
  out.smoothingTimeConstant = 0.3;
  out.connect(audio.destination);
  await audio.resume();
  if (id !== speechGeneration) return;
  const abort = stopStream = new AbortController();
  neuralSpeech.status = 'generating';
  // Phonon streams 80 ms frames; each is scheduled right after the previous one, so long replies have no gaps.
  let at = audio.currentTime + 0.05;
  let last: AudioBufferSourceNode | null = null;
  for await (const pcm of model.stream(text, { voice: voice.id, signal: abort.signal })) {
    if (id !== speechGeneration) return;
    const buffer = audio.createBuffer(1, pcm.length, model.sampleRate);
    buffer.getChannelData(0).set(pcm);
    const node = last = audio.createBufferSource();
    node.buffer = buffer; node.connect(out);
    at = Math.max(at, audio.currentTime); node.start(at); at += buffer.duration;
  }
  if (id !== speechGeneration) return;
  neuralSpeech.status = 'ready';
  if (last) await new Promise<void>((resolve) => { finishPlayback = resolve; last!.onended = () => resolve(); });
  if (id === speechGeneration) stopSpeech();
}
/** Reads supplied text only; callers stopSpeech() on navigation/unmount. Resolves when playback ends or stops. */
export function speak(text: string, key: string, localVoice?: string): Promise<void> {
  stopSpeech();
  if (!text.trim()) return Promise.resolve();
  const id = speechGeneration;
  if (browserDictation.active) { browserSpeech.key = key; browserSpeech.error = 'Finish or discard dictation before playback'; return Promise.resolve(); }
  if (!localVoice && speechChoice.engine !== 'system') {
    browserSpeech.speaking = true; browserSpeech.key = key;
    return speakNeural(text, id).catch(error => {
      if (id !== speechGeneration) return;
      stopSpeech(); browserSpeech.key = key; browserSpeech.error = error instanceof Error ? error.message : String(error);
    });
  }
  try {
    const synth = globalThis.speechSynthesis;
    const voices = synth?.getVoices().filter((voice) => voice.localService);
    const selected = localVoice || speechChoice.systemVoice;
    const voice = selected ? voices?.find(voice => voice.voiceURI === selected && /^en(?:[-_]|$)/i.test(voice.lang))
      : voices?.find((voice) => /^en[-_]US$/i.test(voice.lang)) ?? voices?.find((voice) => /^en(?:[-_]|$)/i.test(voice.lang));
    if (!voice) throw new Error('No local English read-aloud voice is available. Try again after browser voices load.');
    const item = new SpeechSynthesisUtterance(text);
    utterance = item; item.voice = voice; item.lang = voice.lang;
    browserSpeech.speaking = true; browserSpeech.key = key;
    return new Promise<void>((resolve) => {
      finishPlayback = resolve;
      item.onend = () => { if (id === speechGeneration) stopSpeech(); resolve(); };
      item.onerror = (event) => {
        if (id === speechGeneration) { stopSpeech(); browserSpeech.key = key; browserSpeech.error = `Local read-aloud: ${event.error}`; }
        resolve();
      };
      synth.speak(item);
    });
  } catch (error) {
    stopSpeech(); browserSpeech.key = key; browserSpeech.error = error instanceof Error ? error.message : String(error);
    return Promise.resolve();
  }
}

/** What a reply sounds like: prose only. Code becomes one short line; tables, images and inline code are skipped. */
export function spokenText(markdownText: string, render: (text: string) => string) {
  const content = document.createElement('div');
  content.innerHTML = render(markdownText);
  content.querySelectorAll('pre').forEach(node => node.replaceWith('Code in the chat.\n'));
  content.querySelectorAll('code, table, img').forEach(node => node.remove());
  content.querySelectorAll('p, li, h1, h2, h3, h4, blockquote, br').forEach(node => node.append('\n'));
  return content.textContent?.replace(/\n{2,}/g, '\n').trim() ?? '';
}
