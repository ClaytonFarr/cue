import type { ParakeetTranscriber } from 'parakeet.wgsl';
import { store } from './api.ts';
import { PARAKEET_BYTES } from './voice-models.ts';

/**
 * Parakeet TDT 0.6B v2 on WebGPU (parakeet.wgsl): an opt-in, more accurate speech recognizer than Chrome's own
 * on-device one, which is the default. It downloads only when the person turns it on in Settings, where its size
 * shows; afterwards it loads from the browser's cache. Turning it off removes the download.
 */
export type ParakeetStatus = 'unchecked' | 'checking' | 'unsupported' | 'downloadable' | 'downloaded' | 'loading' | 'ready' | 'error';
export const parakeet = $state({
  status: 'unchecked' as ParakeetStatus,
  precision: null as 'fp16' | 'fp32' | null,
  bytes: PARAKEET_BYTES.fp16,
  progress: '',
  error: '',
  /** The person turned it on (Settings › Voice). Dictation and calls use it only then. */
  enabled: store.get('voice:parakeet') === 'on',
});
let transcriber: ParakeetTranscriber | null = null;
let loading: Promise<boolean> | null = null;
let checking: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();

const lib = () => import('parakeet.wgsl');
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Network-free: GPU preflight and cache lookup. Never downloads or loads the model. */
export function checkParakeet(): Promise<void> {
  if (parakeet.status === 'loading' || parakeet.status === 'ready') return Promise.resolve();
  return checking ??= (async () => {
    parakeet.status = 'checking'; parakeet.error = '';
    try {
      const { checkSupport, getModelCacheInfo } = await lib();
      const support = await checkSupport();
      if (!support.supported || !support.executionProfile) {
        parakeet.status = 'unsupported';
        parakeet.error = support.errors[0] ?? 'WebGPU is not available';
        return;
      }
      parakeet.precision = support.executionProfile.precision;
      parakeet.bytes = PARAKEET_BYTES[parakeet.precision];
      const cache = await getModelCacheInfo();
      const cached = cache.crossOriginStorage.precisions.includes(parakeet.precision) || cache.sizeBytes >= parakeet.bytes;
      if (parakeet.status === 'checking') parakeet.status = cached ? 'downloaded' : 'downloadable';
    } catch (error) {
      parakeet.status = 'unsupported'; parakeet.error = message(error);
    }
  })().finally(() => { checking = null; });
}

async function controller() {
  if (transcriber) return transcriber;
  const { createTranscriber } = await lib();
  return transcriber = createTranscriber({
    onLoadProgress: (p) => {
      if (p.phase === 'weights' && p.totalBytes) parakeet.progress = `${Math.round(100 * (p.loadedBytes ?? 0) / p.totalBytes)}%`;
      else if (p.phase === 'pipelines') parakeet.progress = 'Preparing';
    },
  });
}

/** Explicit: may download the model (Settings, after showing its size). */
export function loadParakeet(download = true): Promise<boolean> {
  if (parakeet.status === 'ready') return Promise.resolve(true);
  return loading ??= (async () => {
    const before = parakeet.status;
    parakeet.status = 'loading'; parakeet.error = ''; parakeet.progress = '';
    try {
      const t = await controller();
      if (!(await t.loadCachedModel())) {
        if (!download) { parakeet.status = before === 'downloaded' ? 'downloadable' : before; return false; }
        // There is no download-only call: transcribing half a second of silence initializes the model.
        await t.transcribe(wav(new Float32Array(8000)), { sourceName: 'warmup.wav' });
      }
      parakeet.status = 'ready'; parakeet.progress = '';
      return true;
    } catch (error) {
      transcriber?.dispose(); transcriber = null;
      parakeet.status = 'error'; parakeet.error = message(error); parakeet.progress = '';
      return false;
    }
  })().finally(() => { loading = null; });
}

/** For a dictation or call start: loads a downloaded model, never downloads. */
export async function ensureParakeet(): Promise<boolean> {
  if (parakeet.status === 'ready') return true;
  if (parakeet.status === 'unchecked' || parakeet.status === 'checking') await checkParakeet();
  if (parakeet.status === 'downloaded' || parakeet.status === 'loading') return loadParakeet(false);
  return false;
}

export function unloadParakeet() {
  transcriber?.dispose(); transcriber = null;
  if (parakeet.status === 'ready' || parakeet.status === 'loading') parakeet.status = 'downloaded';
}

/** Settings › Voice: More Accurate's Download (on) downloads and loads it; choosing Built-In (off) unloads it and deletes the download. */
export async function setParakeet(on: boolean) {
  parakeet.enabled = on;
  store.set('voice:parakeet', on ? 'on' : null);
  if (on) return void (await loadParakeet(true));
  await loading?.catch(() => {});
  unloadParakeet();
  let failed = '';
  try { await (await lib()).deleteCachedModels(); } catch (error) { failed = `Could not delete the download: ${message(error)}`; }
  parakeet.status = 'unchecked';
  await checkParakeet();
  if (failed) parakeet.error = failed;
}

/** 16 kHz mono samples in, text out. One transcription at a time; later ones wait their turn. */
export function transcribe(samples: Float32Array, signal?: AbortSignal): Promise<string> {
  const run = queue.then(async () => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (parakeet.status !== 'ready' || !transcriber) throw new Error('The speech model is not loaded');
    const result = await transcriber.transcribe(wav(samples), { sourceName: 'take.wav', signal });
    return result.text.trim();
  });
  queue = run.catch(() => {});
  return run;
}

/** Canonical 16 kHz mono PCM16 WAV, which parakeet.wgsl reads without decoding. */
export function wav(samples: Float32Array, rate = 16000) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}
