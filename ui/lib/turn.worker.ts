/// <reference lib="webworker" />
// Silero VAD and Smart Turn v3.2 for the browser call, on the CPU (ONNX Runtime Web, WebAssembly).
import * as ort from 'onnxruntime-web/wasm';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import mjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { whisperFeatures, lastEightSeconds } from './whisper-features.ts';
import { TURN_CACHE, TURN_MODELS } from './voice-models.ts';

ort.env.wasm.wasmPaths = { wasm, mjs };
ort.env.wasm.numThreads = 1;

let vad: ort.InferenceSession | null = null, turn: ort.InferenceSession | null = null;
let state = new Float32Array(2 * 128), context = new Float32Array(64);
const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);

async function fetchModel(url: string, name: string) {
  const cache = await caches.open(TURN_CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}: download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await cache?.put(url, new Response(bytes)).catch(() => {});
  postMessage({ type: 'progress', file: name });
  return bytes;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      const opts: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      vad ??= await ort.InferenceSession.create(await fetchModel(TURN_MODELS.vad.url, 'Silero VAD'), opts);
      turn ??= await ort.InferenceSession.create(await fetchModel(TURN_MODELS.turn.url, 'Smart Turn'), opts);
      state = new Float32Array(2 * 128); context = new Float32Array(64);
      postMessage({ type: 'ready', id: data.id });
    } else if (data.type === 'vad') {
      // Silero v5 with 64 samples of context, as Pipecat's SileroOnnxModel feeds it.
      const input = new Float32Array(64 + 512);
      input.set(context); input.set(data.samples, 64);
      const out = await vad!.run({ input: new ort.Tensor('float32', input, [1, 576]),
        state: new ort.Tensor('float32', state, [2, 1, 128]), sr });
      state = Float32Array.from(out.stateN.data as Float32Array);
      context = input.slice(-64);
      postMessage({ type: 'vad', id: data.id, probability: (out.output.data as Float32Array)[0] });
    } else if (data.type === 'turn') {
      const features = whisperFeatures(lastEightSeconds(data.audio));
      const out = await turn!.run({ input_features: new ort.Tensor('float32', features, [1, 80, 800]) });
      postMessage({ type: 'turn', id: data.id, probability: (out.logits.data as Float32Array)[0] });
    } else if (data.type === 'reset') {
      state = new Float32Array(2 * 128); context = new Float32Array(64);
    }
  } catch (error) {
    postMessage({ type: 'error', id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
