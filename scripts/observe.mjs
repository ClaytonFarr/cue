// One headless sample. No portal, listener, browser state or inherited CLI login.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { helperEnvironment } from './account-helper.mjs';

const ref = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(ref)) throw Error('Expected candidate SHA');
process.umask(0o077);
const dir = path.join(os.homedir(), '.local/state/cue-m3');
fs.mkdirSync(path.dirname(dir), { recursive: true });
if (!fs.existsSync(dir)) {
  fs.mkdirSync(dir);
  fs.writeFileSync(`${dir}/day`, JSON.stringify({ ref, start: Date.now() }), { flag: 'wx' });
}
const day = JSON.parse(fs.readFileSync(`${dir}/day`, 'utf8'));
if (fs.existsSync(`${dir}/STOP`)) throw Error('Stopped for review');
const samples = fs.readdirSync(dir).filter(f => /^sample-[1-6]\.json$/.test(f)).sort();
const last = samples.length && JSON.parse(fs.readFileSync(`${dir}/${samples.at(-1)}`, 'utf8')).at;
const remaining = day.start + 86400000 - Date.now();
if (ref !== day.ref || !Number.isFinite(remaining) || remaining <= 0 || remaining > 86400000 || samples.length >= 6 ||
    (samples.length && !(Date.now() - last >= 3600000))) throw Error('Outside the candidate sampling window');
const home = fs.mkdtempSync(`${dir}/home-`);
const env = helperEnvironment(process.env, home, `${dir}/app`);
fs.mkdirSync(`${dir}/running`);
try {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/observe.ts', '--observe', ref, String(samples.length + 1)], {
    env: { ...env, CUE_PORTAL_OWNER_ID: process.env.AMP_USER_ID, CUE_SENDING: '0' },
    timeout: Math.min(remaining, 600000), killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', fs.openSync(`${dir}/errors`, 'a')],
  });
  if (run.status !== 0) throw Error('Observation incomplete; check private diagnostics');
  console.log(`Saved sample ${samples.length + 1}`);
} finally {
  fs.rmdirSync(`${dir}/running`);
  fs.rmSync(home, { recursive: true });
}
