import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { readJSON } from './http.ts';

// Checked against voice/speech_models.py by the offline test. GET never needs to start Python.
export const speechModels = [
  { model: 'mlx-community/parakeet-tdt-0.6b-v3', revision: 'ed2b7e8c15f9aaa0b5772e2efb986255eaef7e15', bytes: 2_508_532_829 },
  { model: 'mlx-community/Kokoro-82M-bf16', revision: 'a71e4d38b236d968966a2002c4c895dbd12b1c3c', bytes: 328_162_143 },
];
const total = speechModels.reduce((sum, m) => sum + m.bytes, 0);
// Only these files gate startup, including on older single-voice installs.
export const speechFiles = [
  { ...speechModels[0], file: 'config.json', size: 244093 },
  { ...speechModels[0], file: 'model.safetensors', size: 2508288736 },
  { ...speechModels[1], file: 'config.json', size: 2351 },
  { ...speechModels[1], file: 'kokoro-v1_0.safetensors', size: 327115152 },
  { ...speechModels[1], file: 'voices/af_heart.safetensors', size: 522320 },
];
export const michael = { ...speechModels[1], file: 'voices/am_michael.safetensors', size: 522320,
  sha256: '3940147ded35deba0bb52e8132f89b719298e0520258c34584358aa5a24da2ea' };

// Share verified revisions across builds, not inside an updatable checkout.
export const speechCache = process.env.CUE_SPEECH_MODEL_DIR ?? path.join(os.homedir(), '.cache', 'cue', 'speech');

// Settings checks just the small optional file. Python verifies again before synthesis.
function hasMichael() {
  try {
    let dir = speechCache;
    for (const part of ['', michael.revision, path.basename(michael.model), 'voices']) {
      dir = path.join(dir, part);
      if (!fs.lstatSync(dir).isDirectory()) return false;
    }
    const file = path.join(dir, path.basename(michael.file));
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size === michael.size && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === michael.sha256;
  } catch { return false; }
}

type Action = 'install' | 'update' | 'verify' | 'repair';
type Progress = {
  state: 'unchecked' | 'running' | 'cancelling' | 'cancelled' | 'ready' | 'error';
  bytes: number;
  action?: Action;
  phase?: 'checking' | 'downloading' | 'verified';
  model?: string;
  file?: string;
  error?: string;
};

export function launchInstaller(root: string, cache: string, searchPath: string, action: Action) {
  const python = path.join(root, 'voice/.venv/bin/python');
  return spawn(fs.existsSync(python) ? python : 'python3', ['-I', '-B', path.join(root, 'scripts/speech-models.py'), action], {
    env: { HOME: os.homedir(), PATH: searchPath, CUE_SPEECH_MODEL_DIR: cache }, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function refuse(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/** One explicitly requested installer per helper. It never starts or stops a voice job. */
export function speechInstall(port: number, authenticate: () => void, launch: (action: Action) => ChildProcess) {
  let progress: Progress = { state: 'unchecked', bytes: 0 };
  let child: ChildProcess | undefined;
  const status = () => ({ ...progress, total: progress.action === 'verify' ? total - michael.size : total,
    models: speechModels, michaelAvailable: hasMichael() });
  function cancel() {
    if (child && progress.state === 'running') {
      progress.state = 'cancelling';
      child.kill('SIGTERM');
    }
  }
  function start(action: Action) {
    if (child) refuse(409, 'Speech model setup is already running');
    const proc = launch(action);
    child = proc;
    progress = { state: 'running', action, bytes: 0 };
    const files = action === 'verify' ? speechFiles : [...speechFiles, michael];
    const expected = files.reduce((sum, file) => sum + file.size, 0);
    let ready = false, failed = false, integrityError = false, index = 0, verified = 0;
    // Treat helper output as a protocol, not a log to forward (errors can contain local paths).
    const lines = createInterface({ input: proc.stdout! });
    lines.on('error', () => { failed = true; proc.kill('SIGTERM'); });
    lines.on('line', line => {
      if (failed || progress.state === 'cancelling') return;
      try {
        const e = JSON.parse(line);
        // A reported failure exits on its own after cleaning up its staging directory.
        if (e.event === 'error') { failed = true; integrityError = e.code === 'integrity'; return; }
        const file = files[index];
        const checking = !progress.phase || progress.phase === 'verified';
        if (ready || e.total !== expected || !Number.isSafeInteger(e.bytes) || e.bytes < progress.bytes || e.bytes > expected) failed = true;
        else if (e.event === 'ready' && e.bytes === expected && verified === expected && !file) ready = true;
        else if (file && file.model === e.model && file.revision === e.revision && file.file === e.file &&
          (checking ? e.event === 'checking' && e.bytes === verified :
            e.event === 'verified' && e.bytes === verified + file.size ||
            e.event === 'downloading' && action !== 'verify' && e.bytes <= verified + file.size)) {
          if (e.event === 'verified') { verified = e.bytes; index++; }
          Object.assign(progress, { phase: e.event, model: e.model, file: e.file, bytes: e.bytes });
        } else failed = true;
      } catch { failed = true; }
      if (failed) proc.kill('SIGTERM');
    });
    proc.on('error', () => { failed = true; });
    proc.once('close', code => {
      child = undefined;
      if (progress.state === 'cancelling') progress.state = 'cancelled';
      else if (code === 0 && ready && !failed) progress = { state: 'ready', action, bytes: expected };
      else {
        progress.state = 'error';
        progress.error = integrityError ? 'Download rejected: file size or checksum did not match. Try Repair.'
          : action === 'verify' ? 'Could not verify speech models. Install or repair them.'
          : 'Speech model setup failed. Check Python, storage and network, then retry.';
      }
    });
  }
  async function handle(req: http.IncomingMessage) {
    const { host, origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
        ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host ?? '') || (site && site !== 'same-origin') ||
        ((origin !== undefined || req.method === 'POST') && origin !== `http://${host}`)) refuse(403, 'Only for the local client page');
    authenticate();
    if (req.url?.includes('?')) refuse(400, 'Unexpected query');
    if (req.method === 'GET') return status();
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') refuse(400, 'Expected JSON');
    const body = await readJSON(req, 256).catch(e => { if (e.status === 413) throw e; refuse(400, 'Invalid JSON'); });
    if (!body || Object.keys(body).length !== 1 || !['install', 'update', 'verify', 'repair', 'cancel'].includes(body.action)) refuse(400, 'Expected a speech model action');
    authenticate(); // Access may have stopped while reading the request.
    if (body.action === 'cancel') cancel();
    else start(body.action);
    return status();
  }
  return { status, handle, cancel, start };
}

export type SpeechStatus = ReturnType<ReturnType<typeof speechInstall>['status']>;
