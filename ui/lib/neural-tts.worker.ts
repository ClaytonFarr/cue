import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';

// Download artifacts only. The worker never posts text/audio to a remote service.
// Pin the model AND the release's independently fetched voice files.
const model = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const revision = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
env.allowLocalModels = false;
env.remotePathTemplate = `{model}/resolve/${revision}/`;
env.backends.onnx.wasm!.numThreads = 1;
// Kokoro's voice cache uses main URLs independently of Transformers' model cache.
const openCache = globalThis.caches.open.bind(globalThis.caches);
globalThis.caches.open = name => openCache(name === 'kokoro-voices' ? `kokoro-voices-${revision}` : name);
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.search || url.username || url.password) throw new Error('Only model asset downloads are allowed');
  const modelAsset = url.origin === 'https://huggingface.co' &&
    new RegExp(`^/${model}/resolve/(main|${revision})/(config\\.json|tokenizer(_config)?\\.json|onnx/model\\.onnx|voices/[ab][fm]_[a-z]+\\.bin)$`).test(url.pathname);
  const runtimeAsset = url.origin === 'https://cdn.jsdelivr.net' &&
    /^\/npm\/@huggingface\/transformers@3\.8\.1\/dist\/ort-wasm-simd-threaded\.jsep\.(wasm|mjs)$/.test(url.pathname);
  if (!modelAsset && !runtimeAsset) throw new Error('Unexpected speech asset URL');
  if (modelAsset) url.pathname = url.pathname.replace('/resolve/main/', `/resolve/${revision}/`);
  const response = await originalFetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Speech asset download failed (${response.status})`);
  return response;
};

let tts: KokoroTTS | undefined;
let busy = false;
globalThis.onmessage = async (event: MessageEvent) => {
  if (busy) return;
  busy = true;
  try {
    if (event.data.type === 'load') {
      if (event.data.device !== 'webgpu') throw new Error('Only local WebGPU speech is supported; choose System Voices explicitly');
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
      if (!gpu || !await gpu.requestAdapter()) throw new Error('This device cannot run the natural voice. Turn it off in Settings > Voice to use the read-aloud voice.');
      // API/adapter presence is not readiness. A failed ONNX model/session load
      // reaches the error response, never ready and never a CPU fallback.
      tts = await KokoroTTS.from_pretrained(model, { device: 'webgpu', dtype: 'fp32',
        progress_callback: (p: any) => {
          if (p.status === 'progress') globalThis.postMessage({ type: 'progress', percent: Math.round(p.progress), file: p.file });
        },
      });
      // Character limits alone cannot bound expanded numbers/phonemes. Reject dense
      // chunks instead of allowing Kokoro's default tokenizer to silently truncate.
      tts.tokenizer = new Proxy(tts.tokenizer, {
        apply(tokenizer, receiver, args) {
          const tokens = Reflect.apply(tokenizer, receiver, [args[0], { ...args[1], truncation: false }]);
          if (tokens.input_ids.dims.at(-1) > 512) throw new Error('Speech phrase is too dense; shorten it before playback');
          return tokens;
        },
      });
      globalThis.postMessage({ type: 'ready', backend: 'webgpu', voices: Object.entries(tts.voices).map(([id, v]) => ({ id, name: v.name, language: v.language })) });
    } else if (event.data.type === 'generate') {
      if (!tts) throw new Error('Load the local speech model first');
      const { text, voice } = event.data;
      if (typeof text !== 'string' || text.length > 180 || !(voice in tts.voices)) throw new Error('Invalid speech chunk');
      const result = await tts.generate(text, { voice });
      const samples = Float32Array.from(result.audio);
      globalThis.postMessage({ type: 'audio', samples, rate: result.sampling_rate }, { transfer: [samples.buffer] });
    }
  } catch (error) {
    globalThis.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  } finally { busy = false; }
};
