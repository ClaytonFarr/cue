import { dictation } from './dictation.svelte.ts';
import { inCall } from './voice.svelte.ts';

type PackStatus = 'unchecked' | 'checking' | 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'error';
type Options = { langs: string[]; processLocally: true; quality: 'command' };
type Result = { isFinal: boolean; [index: number]: { transcript: string } };
type Recognition = {
  processLocally: boolean; lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onaudiostart: (() => void) | null; onspeechstart: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<Result> }) => void) | null;
  start(): void; stop(): void; abort(): void;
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
function localRecognition() {
  const Ctor = constructor();
  if (!Ctor?.available) throw new Error('On-device speech recognition is not supported in this browser');
  const recognition = new Ctor();
  if (!('processLocally' in recognition)) throw new Error('On-device speech recognition is not supported in this browser');
  recognition.processLocally = true;
  if (recognition.processLocally !== true) throw new Error('On-device speech recognition could not be enabled');
  return { Ctor, recognition };
}
async function availability(Ctor: RecognitionConstructor): Promise<PackStatus> {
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

export function createBrowserDictation(ontext: (text: string) => void) {
  const state = $state({
    recording: false, preparing: false, transcribing: false, showTranscribing: false,
    busy: false, readiness: 'idle' as 'idle' | 'starting' | 'ready' | 'error',
    error: null as string | null, message: '', canRetry: false,
    elapsed: 0, level: 0, capped: false, ms: null as number | null,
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
    finals.clear();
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
      const local = localRecognition();
      recognition = local.recognition;
      const status = await availability(local.Ctor);
      if (!current(id)) return;
      if (status !== 'available') throw new Error(`Local English language pack: ${status}. Check or install it explicitly in Settings.`);
      if (inCall() || dictation.active) throw new Error('The mic is now in use');
      const rec = recognition!;
      rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = false;
      rec.onstart = () => {
        if (!current(id) || !state.preparing) return;
        clearTimeout(deadline);
        state.preparing = false; state.recording = true; state.readiness = 'ready';
        const started = Date.now();
        tick = setInterval(() => { if (current(id)) state.elapsed = Math.min(600, (Date.now() - started) / 1000); }, 100);
        cap = setTimeout(() => {
          if (current(id)) { state.capped = true; state.elapsed = 600; void stop(); }
        }, 600_000);
      };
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
  async function stop() {
    if (state.preparing) { cancel(); return; }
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
export const speechChoice = $state({ systemVoice: '', neuralVoice: 'af_heart', engine: 'system' as 'system' | 'webgpu' });
export const neuralSpeech = $state({ status: 'off' as 'off' | 'loading' | 'ready' | 'generating' | 'error', progress: '', error: '',
  backend: null as 'webgpu' | null,
  voices: [] as { id: string; name: string; language: string }[] });
export const VOICE_SAMPLE = 'Your draft is ready. You can keep these words, change them, or discard this take. Nothing is sent until you choose Send.';
let worker: Worker | null = null;
let rejectWork: ((reason: Error) => void) | null = null;
let context: AudioContext | null = null;
let source: AudioBufferSourceNode | null = null;
let finishPlayback: (() => void) | null = null;

function releaseWorker() {
  worker?.terminate(); worker = null;
  rejectWork?.(new Error('Local speech stopped')); rejectWork = null;
  neuralSpeech.status = 'off'; neuralSpeech.progress = ''; neuralSpeech.backend = null; neuralSpeech.voices = [];
}
function work(message: object, timeout: number): Promise<any> {
  const target = worker!;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Local speech timed out')), timeout);
    const finish = (error: Error | null, result?: unknown) => {
      clearTimeout(timer); rejectWork = null;
      target.onmessage = target.onerror = null;
      error ? reject(error) : resolve(result);
    };
    rejectWork = error => finish(error);
    target.onerror = () => { if (target === worker) finish(new Error('Local speech worker failed')); };
    target.onmessage = event => {
      if (target !== worker) return;
      const data = event.data;
      if (data.type === 'progress') { neuralSpeech.progress = `${data.file}: ${data.percent}%`; return; }
      finish(data.type === 'error' ? new Error(data.error) : null, data);
    };
    try { target.postMessage(message); } catch (error) { finish(error as Error); }
  });
}
/** Explicit download button only; never called by a reply or page mount. */
export async function loadNeuralSpeech() {
  stopSpeech(); releaseWorker();
  speechChoice.engine = 'webgpu'; neuralSpeech.status = 'loading'; neuralSpeech.error = '';
  let target: Worker | null = null;
  try {
    target = worker = new Worker(new URL('./neural-tts.worker.ts', import.meta.url), { type: 'module' });
    const result = await work({ type: 'load', device: 'webgpu' }, 180_000);
    if (target !== worker) return;
    if (result.type !== 'ready' || result.backend !== 'webgpu') throw new Error('Local GPU model initialization was not confirmed');
    neuralSpeech.voices = result.voices;
    neuralSpeech.backend = result.backend;
    neuralSpeech.status = 'ready'; neuralSpeech.progress = '';
  } catch (error) {
    if (target !== worker) return;
    releaseWorker(); neuralSpeech.status = 'error'; neuralSpeech.error = String(error);
  }
}
export function useSystemSpeech() {
  stopSpeech(); releaseWorker(); speechChoice.engine = 'system'; neuralSpeech.error = '';
}
export function unloadNeuralSpeech() { stopSpeech(); releaseWorker(); neuralSpeech.error = ''; }

export function stopSpeech() {
  ++speechGeneration;
  if (utterance) utterance.onend = utterance.onerror = null;
  utterance = null;
  if (neuralSpeech.status === 'generating') releaseWorker();
  if (source) { source.onended = null; source.stop(); source = null; }
  finishPlayback?.(); finishPlayback = null;
  if (context) { void context.close(); context = null; }
  browserSpeech.speaking = false; browserSpeech.key = null; browserSpeech.error = null;
  globalThis.speechSynthesis?.cancel();
}

async function speakNeural(text: string, id: number) {
  if (neuralSpeech.status !== 'ready' || neuralSpeech.backend !== 'webgpu' || !worker) throw new Error('Natural voice is not loaded. Turn it on again in Settings > Voice, or turn it off to use the read-aloud voice.');
  const audioContext = context = new AudioContext();
  await audioContext.resume();
  // Bounded chunks keep inference cancellable between phrases, without dropping text.
  const chunks = text.match(/.{1,179}(?:\s|$)|\S{1,180}/gs) ?? [];
  for (const chunk of chunks) {
    if (id !== speechGeneration) return;
    neuralSpeech.status = 'generating';
    const result = await work({ type: 'generate', text: chunk.trim(), voice: speechChoice.neuralVoice }, 90_000);
    if (id !== speechGeneration) return;
    neuralSpeech.status = 'ready';
    const buffer = audioContext.createBuffer(1, result.samples.length, result.rate);
    buffer.copyToChannel(result.samples, 0);
    await new Promise<void>(resolve => {
      const node = source = audioContext.createBufferSource();
      node.buffer = buffer; node.connect(audioContext.destination);
      finishPlayback = resolve;
      node.onended = () => {
        if (source === node) { source = null; finishPlayback = null; }
        resolve();
      };
      node.start();
    });
  }
  if (id === speechGeneration) stopSpeech();
}
/** Reads supplied text only; callers stopSpeech() on navigation/unmount. */
export function speak(text: string, key: string) {
  stopSpeech();
  if (!text.trim()) return;
  const id = speechGeneration;
  if (browserDictation.active) { browserSpeech.key = key; browserSpeech.error = 'Finish or discard dictation before playback'; return; }
  if (speechChoice.engine !== 'system') {
    browserSpeech.speaking = true; browserSpeech.key = key;
    void speakNeural(text, id).catch(error => {
      if (id !== speechGeneration) return;
      stopSpeech(); browserSpeech.key = key; browserSpeech.error = String(error);
    });
    return;
  }
  try {
    const synth = globalThis.speechSynthesis;
    const voices = synth?.getVoices().filter((voice) => voice.localService);
    const voice = speechChoice.systemVoice ? voices?.find(voice => voice.voiceURI === speechChoice.systemVoice && /^en(?:[-_]|$)/i.test(voice.lang))
      : voices?.find((voice) => /^en[-_]US$/i.test(voice.lang)) ?? voices?.find((voice) => /^en(?:[-_]|$)/i.test(voice.lang));
    if (!voice) throw new Error('No local English read-aloud voice is available. Try again after browser voices load.');
    const item = new SpeechSynthesisUtterance(text);
    utterance = item; item.voice = voice; item.lang = voice.lang;
    item.onend = () => { if (id === speechGeneration) stopSpeech(); };
    item.onerror = (event) => {
      if (id !== speechGeneration) return;
      stopSpeech(); browserSpeech.key = key; browserSpeech.error = `Local read-aloud: ${event.error}`;
    };
    browserSpeech.speaking = true; browserSpeech.key = key;
    synth.speak(item);
  } catch (error) {
    stopSpeech(); browserSpeech.key = key; browserSpeech.error = error instanceof Error ? error.message : String(error);
  }
}
