import { BASE } from './api.ts';
import { demoState } from './demo-states.ts';
import { call, inCall } from './voice.svelte.ts';

const CAP = 600;
const START_TIMEOUT = 15 * 60_000;
export type DictationReadiness = 'idle' | 'starting' | 'ready' | 'error';

/** active includes a retained failed take; busy means permission, recording or transcription. */
export const dictation = $state({ active: false, busy: false });
let owner: object | null = null;

/** Browser-only dictation. ontext inserts into the owning composer; it must never send a message. */
export function createDictation(ontext: (text: string) => void) {
  const state = $state({
    recording: false,
    preparing: false,
    transcribing: false,
    showTranscribing: false,
    busy: false,
    /** First use: the speech models are downloading (about 2.8 GB, once); recording starts when they are ready. */
    downloading: false,
    error: null as string | null,
    elapsed: 0, // seconds
    level: 0, // RMS, normalized to 0..1
    readiness: 'idle' as DictationReadiness,
    message: '',
    canRetry: false,
    capped: false,
    ms: null as number | null,
  });
  const identity = {};
  let generation = 0;
  let destroyed = false;
  let abort = new AbortController();
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let context: AudioContext | null = null;
  let take: Blob | null = null;
  let wav: Blob | null = null;
  let finish: Promise<void> | null = null;
  let stopped: Promise<void> | null = null;
  let settleStop: (() => void) | null = null;
  let tick: ReturnType<typeof setInterval> | undefined;
  let warmTimer: ReturnType<typeof setTimeout> | undefined;
  let labelTimer: ReturnType<typeof setTimeout> | undefined;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  const current = (id: number) => !destroyed && id === generation;

  function busy(value: boolean) {
    state.busy = value;
    if (owner === identity) dictation.busy = value;
  }
  function release() {
    if (owner === identity) {
      owner = null;
      dictation.active = dictation.busy = false;
    }
  }
  function stopMedia() {
    clearInterval(tick);
    clearTimeout(capTimer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    if (context) void context.close().catch(() => {});
    context = null;
    state.level = 0;
  }
  function stopWarm() {
    clearTimeout(warmTimer);
  }
  function reset() {
    ++generation;
    abort.abort();
    abort = new AbortController();
    stopWarm();
    clearTimeout(labelTimer);
    clearTimeout(messageTimer);
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    recorder = null;
    stopMedia();
    take = wav = null;
    finish = null;
    settleStop?.();
    settleStop = stopped = null;
    Object.assign(state, { recording: false, preparing: false, downloading: false, transcribing: false,
      showTranscribing: false, busy: false, error: null, elapsed: 0, level: 0,
      readiness: 'idle', message: '', canRetry: false, capped: false, ms: null });
    release();
  }

  // Unlike api(), these requests need cancellation, status inspection and a raw binary body.
  async function request(path: string, signal: AbortSignal, body?: Blob) {
    // A demo state (developer only) can answer, such as First Download; nothing else here is faked.
    const demo = demoState()?.answer?.(`voice/${path}`, 'POST');
    if (demo && demo !== 'hang') return { response: { ok: demo.status < 400, status: demo.status }, data: (await demo.body) as any };
    const timeout = new AbortController();
    const cancel = () => timeout.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timer = setTimeout(cancel, 60_000);
    try {
      const response = await fetch(`${BASE}api/voice/${path}`, {
        method: 'POST', signal: timeout.signal,
        headers: { 'Content-Type': body ? 'audio/wav' : 'application/json' },
        body: body ?? '{}',
      });
      const data = await response.json().catch(() => ({}));
      return { response, data };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  async function warm(id: number) {
    try {
      const { response, data } = await request('warm', abort.signal);
      if (!current(id) || (!state.recording && !state.preparing)) return;
      if (data.state === 'starting' && data.downloading) return void download(id);
      state.readiness = response.ok && data.state === 'ready' ? 'ready'
        : data.state === 'error' ? 'error' : 'starting';
      if (state.recording || state.preparing) {
        state.message = state.readiness === 'ready' ? ''
          : typeof data.message === 'string' ? data.message : 'Getting ready';
      }
    } catch {
      if (current(id) && (state.recording || state.preparing)) state.readiness = 'error';
    }
    if (current(id) && (state.recording || state.preparing)) {
      warmTimer = setTimeout(() => void warm(id), 2000);
    }
  }

  /**
   * First use: the speech models are downloading (about 2.8 GB, once). The few words recorded so far are dropped, the
   * composer says so with a clock, and recording starts by itself once the models are ready. Cancel stops it all.
   */
  async function download(id: number) {
    if (recorder) {
      recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
      if (recorder.state !== 'inactive') recorder.stop();
      recorder = null;
    }
    stopMedia();
    stopWarm();
    Object.assign(state, { recording: false, preparing: false, downloading: true, elapsed: 0, message: '' });
    const since = Date.now();
    tick = setInterval(() => { if (current(id)) state.elapsed = (Date.now() - since) / 1000; }, 1000);
    try {
      for (;;) {
        await wait(abort.signal);
        const { data } = await request('warm', abort.signal);
        if (!current(id) || !state.downloading) return; // cancelled, or failed (such as a denied mic)
        if (data.state === 'ready') break;
        if (data.state === 'error') throw new Error(data.error ?? 'The voice process failed to start');
        if (Date.now() - since > 2 * START_TIMEOUT) throw new Error('The speech models did not download in 30 minutes');
      }
    } catch (error) {
      if (current(id)) failed(error);
      return;
    }
    // Ready: record now, as the click asked. start() resets this take and takes the mic again.
    if (inCall()) return failed(new Error('The call is using the mic'));
    busy(false);
    void start();
  }

  function wait(signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(new DOMException('Cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        resolve();
      }, 2000);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }

  async function encode(blob: Blob, id: number) {
    const decoder = new AudioContext();
    context = decoder;
    try {
      const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
      if (!current(id)) return null;
      const length = Math.min(CAP * 16000, Math.ceil(decoded.duration * 16000));
      if (!length) throw new Error('The recording is empty');
      const offline = new OfflineAudioContext(1, length, 16000);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      const rendered = await offline.startRendering();
      if (!current(id)) return null;
      const samples = rendered.getChannelData(0);
      const bytes = new ArrayBuffer(44 + length * 2);
      const view = new DataView(bytes);
      const text = (offset: number, value: string) => {
        for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
      };
      text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true);
      text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
      view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      text(36, 'data'); view.setUint32(40, length * 2, true);
      for (let i = 0; i < length; i++) {
        const sample = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
      }
      return new Blob([bytes], { type: 'audio/wav' });
    } finally {
      if (context === decoder) context = null;
      if (decoder.state !== 'closed') await decoder.close().catch(() => {});
    }
  }

  function failed(error: unknown) {
    stopWarm();
    clearTimeout(labelTimer);
    settleStop?.();
    settleStop = null;
    clearInterval(tick);
    state.transcribing = state.showTranscribing = state.preparing = state.recording = state.downloading = false;
    state.canRetry = !!take;
    state.error = `${error instanceof Error ? error.message : String(error)}${take ? '. The recording is kept.' : ''}`;
    state.message = '';
    busy(false);
    if (!take) release();
  }

  async function transcribe(id: number) {
    busy(true);
    state.transcribing = true;
    state.error = null;
    state.canRetry = false;
    state.message = state.readiness === 'ready' ? '' : 'Getting ready · about 5 s';
    labelTimer = setTimeout(() => {
      if (current(id) && state.transcribing) {
        state.showTranscribing = true;
        if (state.readiness === 'ready') state.message = 'Transcribing…';
      }
    }, 300);
    const signal = abort.signal;
    try {
      const encoded = wav ?? await encode(take!, id);
      if (!current(id) || !encoded) return;
      wav = encoded;
      const deadline = Date.now() + START_TIMEOUT;
      while (current(id)) {
        const { response, data } = await request('transcribe', signal, wav);
        if (!current(id)) return;
        if (response.status === 503 && (data.state === 'starting' || data.error === 'starting')) {
          if (Date.now() >= deadline) throw new Error('The voice process did not start in 15 minutes');
          state.readiness = 'starting';
          state.downloading = Boolean(data.downloading);
          state.message = '';
          const warmed = await request('warm', signal);
          if (!current(id)) return;
          if (warmed.response.ok && warmed.data.state === 'ready') {
            state.readiness = 'ready';
            state.downloading = false;
            state.message = state.showTranscribing ? 'Transcribing…' : '';
          }
          await wait(signal);
          continue;
        }
        if (!response.ok) throw new Error(data.error ?? `${response.status}`);
        if (typeof data.text !== 'string') throw new Error('Invalid transcription response');
        state.readiness = 'ready';
        state.ms = typeof data.ms === 'number' ? data.ms : null;
        const text = data.text.trim();
        clearTimeout(labelTimer);
        state.transcribing = state.showTranscribing = false;
        take = wav = null;
        busy(false);
        release();
        state.message = text ? (state.capped ? 'Stopped at 10 minutes' : '') : "Didn't hear anything";
        if (!text) messageTimer = setTimeout(() => {
          if (current(id)) state.message = '';
        }, 3000);
        if (text) ontext(text);
        return;
      }
    } catch (error) {
      if (current(id)) failed(error);
    }
  }

  async function start() {
    if (destroyed || state.busy || take) return;
    if (inCall() || (owner && owner !== identity)) {
      state.error = inCall() ? 'The call is using the mic' : 'Another composer is using dictation';
      return;
    }
    reset();
    owner = identity;
    dictation.active = true;
    busy(true);
    const id = generation;
    state.preparing = true;
    state.readiness = 'starting';
    state.message = 'Getting ready';
    void warm(id);
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: false,
        ...(call.mic ? { deviceId: { exact: call.mic } } : {}),
      } });
      if (!current(id) || inCall() || state.downloading) {
        acquired.getTracks().forEach((track) => track.stop());
        if (state.downloading) return; // the download records again once the models are ready
        if (current(id)) failed(new Error('The call is using the mic'));
        return;
      }
      stream = acquired;
      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
        .find((type) => MediaRecorder.isTypeSupported(type));
      const rec = new MediaRecorder(acquired, mimeType ? { mimeType } : undefined);
      recorder = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = (event) => {
        if (current(id) && event.data.size) chunks.push(event.data);
      };
      rec.onerror = () => {
        if (!current(id)) return;
        // Keep any chunks already delivered, but never insert a partial take automatically.
        rec.onstop = null;
        if (rec.state !== 'inactive') rec.stop();
        take = chunks.length ? new Blob(chunks, { type: rec.mimeType }) : null;
        stopMedia();
        failed(new Error('Microphone recording failed'));
      };
      rec.onstop = () => {
        if (!current(id)) return;
        state.recording = false;
        stopMedia();
        stopWarm();
        take = new Blob(chunks, { type: rec.mimeType });
        // Release the encoded chunks/stream once the take owns their bytes.
        rec.ondataavailable = rec.onstop = rec.onerror = null;
        recorder = null;
        const settle = settleStop;
        finish = transcribe(id);
        void finish.finally(() => settle?.());
      };
      rec.start(1000);
      state.preparing = false;
      state.recording = true;
      const started = Date.now();
      capTimer = setTimeout(() => {
        if (current(id)) { state.capped = true; state.elapsed = CAP; void stop(); }
      }, CAP * 1000);
      // Meter failure must not throw away a working recording.
      let analyser: AnalyserNode | null = null;
      try {
        context = new AudioContext();
        analyser = context.createAnalyser();
        analyser.fftSize = 256;
        context.createMediaStreamSource(acquired).connect(analyser);
        void context.resume().catch(() => {});
      } catch {}
      const samples = new Float32Array(256);
      tick = setInterval(() => {
        if (!current(id)) return;
        state.elapsed = Math.min(CAP, (Date.now() - started) / 1000);
        if (analyser) {
          analyser.getFloatTimeDomainData(samples);
          state.level = Math.min(1, Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length));
        }
      }, 100);
    } catch (error) {
      if (current(id)) {
        stopMedia();
        failed(error instanceof DOMException && error.name === 'NotAllowedError'
          ? new Error('amcShell' in window ? "Cue can't use the mic. Allow it in System Settings › Privacy & Security › Microphone." : 'Allow the mic for this site.')
          : error);
      }
    }
  }

  async function stop() {
    // A download the mic started ends here; a stopped take waiting for it keeps waiting, and Talk waits with it.
    if (state.preparing || (state.downloading && !state.transcribing)) { reset(); return; }
    const rec = recorder;
    if (rec && state.recording && rec.state !== 'inactive') {
      // Await the final dataavailable/stop pair; concurrent stops share this wait.
      stopped = new Promise<void>((resolve) => { settleStop = resolve; });
      rec.stop();
      stopMedia();
      stopWarm();
    }
    await (stopped ?? finish);
  }

  async function retry() {
    if (destroyed || state.busy || !take || inCall()) return;
    stopped = null;
    finish = transcribe(generation);
    await finish;
  }

  return Object.assign(state, {
    start, stop, retry,
    cancel: reset,
    destroy() { reset(); destroyed = true; },
  });
}

export type Dictation = ReturnType<typeof createDictation>;
