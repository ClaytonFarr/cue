/** Offline T1 experiment only. From the repo root (Python 3.13, uv, curl):
 *   d=.amp/in/orb-backup/gliclass
 *   mkdir -p "$d"
 *   uv venv --python 3.13 .amp/in/orb-backup/t1-env
 *   uv pip install --python .amp/in/orb-backup/t1-env/bin/python numpy==2.5.5 tokenizers==0.23.3 onnxruntime==1.32.0
 *   for f in model_q8.onnx tokenizer.json; do
 *     curl -fsSL "https://huggingface.co/knowledgator/gliclass-v4-edge/resolve/885af1af8a07edf4ed34df83ca0d995ed8201283/onnx/$f" -o "$d/$f"
 *   done
 *   pnpm exec tsx scripts/evaluate-cue-router.ts ./scripts/local-router.ts > "$d/results.json"
 *
 * For GLiNER2.5-Decide (same t1-env, separate FP32 ONNX export):
 *   d=.amp/in/orb-backup/gliner
 *   mkdir -p "$d"
 *   for f in onnx/model.onnx onnx/model.onnx_data tokenizer.json; do
 *     curl -fsSL "https://huggingface.co/onnx-community/GLiNER2.5-Decide-ONNX/resolve/18271032588167fe9a3fbb8c5a4900b1231f8119/$f" -o "$d/$(basename "$f")"
 *   done
 *   T1_MODEL=gliner pnpm exec tsx scripts/evaluate-cue-router.ts ./scripts/local-router.ts > "$d/results.json"
 *
 * For Laya (renamed Artha Mini; same t1-env, CPU, full menu without shortlisting):
 *   d=.amp/in/orb-backup/laya
 *   mkdir -p "$d"
 *   for f in laya.onnx tokenizer.json rl_agent_config.json; do
 *     curl -fsSL "https://huggingface.co/vrajnotviraj/laya-intent-router-150m-onnx/resolve/3d79d0c7c09a8175dde9e640a185ccb2dba0dc59/$f" -o "$d/$f"
 *   done
 *   T1_MODEL=laya pnpm exec tsx scripts/evaluate-cue-router.ts ./scripts/local-router.ts > "$d/results.json"
 *
 * To compare GLiClass Q8 to the original checkpoint with the publisher's CPU pipeline:
 *   d=.amp/in/orb-backup/gliclass/ref
 *   mkdir -p "$d"
 *   uv venv --python 3.13 .amp/in/orb-backup/t1-ref
 *   uv pip install --python .amp/in/orb-backup/t1-ref/bin/python --torch-backend=cpu gliclass==0.1.22 transformers==5.20.0 torch==2.10.0
 *   for f in config.json tokenizer_config.json tokenizer.json model.safetensors; do
 *     curl -fsSL "https://huggingface.co/knowledgator/gliclass-v4-edge/resolve/885af1af8a07edf4ed34df83ca0d995ed8201283/$f" -o "$d/$f"
 *   done
 *   T1_MODEL=reference pnpm exec tsx scripts/evaluate-cue-router.ts ./scripts/local-router.ts > "$d/results.json"
 * The evaluator exits 1 on any mismatch or any turn >=100 ms. No network needed after setup.
 */
import { spawn } from 'node:child_process';
import type { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import type { Candidate, TurnContext } from '../server/cue-router.ts';
import { decisionMenu } from './cue-decision-menu.ts';

// Load once, before timed turns. EOF on the parent's pipe shuts down the worker.
const model = process.env.T1_MODEL ?? 'gliclass';
if (!['gliclass', 'gliner', 'laya', 'reference'].includes(model)) throw new Error('Unknown T1_MODEL');
const venv = model === 'reference' ? 't1-ref' : 't1-env';
const worker = spawn(`.amp/in/orb-backup/${venv}/bin/python`, ['scripts/local-router.py', model], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, HF_HUB_OFFLINE: '1', OMP_NUM_THREADS: '2' },
});
const output = worker.stdout as Socket;
const replies = createInterface({ input: output })[Symbol.asyncIterator]();
worker.on('error', error => output.destroy(error));
if ((await replies.next()).value !== 'ready') throw new Error('Local router failed to load');
worker.unref();
output.unref();

// One joint, single-label decision. Keep all competitors, even when the engine
// will veto the winning choice (e.g. a stale or human-only dialog).
export async function predict(ctx: TurnContext): Promise<Candidate[]> {
  const { labels, candidates, unique } = decisionMenu(ctx);
  if (!unique) return [];
  const prompt = 'What is the user asking the coordinator to do?';
  const text = [
    ctx.previousQuestion && `Previous question: ${ctx.previousQuestion}`,
    ctx.question && `Current question: ${ctx.question}`,
    `User: ${ctx.text}`,
  ].filter(Boolean).join('\n');

  output.ref();
  try {
    const request = model === 'laya' ? {
      message: ctx.text,
      history: [ctx.previousQuestion, ctx.question].filter(Boolean),
      paths: candidates.map(({ kind }, i) => [`${kind}_${i}`, labels[i]]),
    } : { labels, prompt, text };
    worker.stdin.write(JSON.stringify(request) + '\n');
    const reply = await replies.next();
    if (reply.done) throw new Error('Local router stopped');
    const scores: number[] = JSON.parse(reply.value);
    // Laya's last path is out-of-scope. Preserve it as additional abstention mass.
    if (model === 'laya') scores[candidates.findIndex(c => c.kind === 'unsure')] += scores.pop()!;
    if (scores.length !== candidates.length || !scores.every(Number.isFinite)) throw new Error('Invalid local scores');
    return candidates.map((candidate, i) => ({ ...candidate, confidence: scores[i] }));
  } finally {
    output.unref();
  }
}
