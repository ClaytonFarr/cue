/** Local browser voice models: pinned sources and the one-time download each needs (bytes, measured 2026-12-08). */
export const TURN_MODELS = {
  vad: { url: 'https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx', bytes: 2_243_022 },
  turn: { url: 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx', bytes: 8_679_182 },
};
export const TURN_BYTES = TURN_MODELS.vad.bytes + TURN_MODELS.turn.bytes;
/** parakeet.wgsl 1.1.0 manifests: only the precision the GPU selects is downloaded. */
export const PARAKEET_BYTES = { fp16: 405_363_502, fp32: 440_817_198 };
/** phonon-tts 0.8.2 default model (q8 weights, tokenizer, config, default voice). */
export const PHONON_BYTES = 64_512_352 + 277_967 + 4_634 + 256_136;
export const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** The Cache API store the turn worker reads its models from. */
export const TURN_CACHE = 'cue-turn-models';
export async function cachedTurnModel({ url, bytes }: { url: string; bytes: number }) {
  const cache = await caches.open(TURN_CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (!hit?.ok) return null;
  const data = await hit.blob();
  return data.size === bytes ? data : null;
}
export async function turnModelsCached() {
  const hits = await Promise.all(Object.values(TURN_MODELS).map(cachedTurnModel));
  return hits.every(Boolean);
}
/** Downloads the turn-taking models into the worker's cache ahead of a call, with byte progress. */
export async function downloadTurnModels(onprogress: (done: number, total: number) => void) {
  const cache = await caches.open(TURN_CACHE);
  let done = 0;
  for (const { url, bytes } of [TURN_MODELS.vad, TURN_MODELS.turn]) {
    if (await cachedTurnModel({ url, bytes })) { done += bytes; onprogress(done, TURN_BYTES); continue; }
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`The turn-taking models did not download (${response.status})`);
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) { chunks.push(r.value); done += r.value.length; onprogress(done, TURN_BYTES); }
    const model = new Blob(chunks as BlobPart[]);
    if (model.size !== bytes) throw new Error('Incomplete turn-taking model. Try again.');
    await cache.put(url, new Response(model));
  }
}
