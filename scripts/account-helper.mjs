// The orb's live Cue (service account-portal, scripts/update-live-cue.sh): the owner's real account behind the portal.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function helperEnvironment(parent, home, state) {
  const env = {
    HOME: home, CUE_ACCOUNT_HOME: home, CUE_HOME: state,
    PATH: parent.PATH ?? '', NODE_ENV: 'development', CUE_MODE: 'dev', CUE_ACCOUNT_AUTH: '1', CUE_EXIT_ON_STOP: '1',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache'),
  };
  for (const key of ['PORT', 'PUBLIC_URL', 'CUE_PORTAL_ORIGIN', 'CUE_PORTAL_OWNER_ID', 'CUE_ACCOUNT_ACCESS_TOKEN', 'CUE_SENDING', 'CUE_UI_DIR']) {
    // An orb secret saved before the rename to Cue keeps its AMC_ name (AMC_ACCOUNT_ACCESS_TOKEN): it counts when the
    // CUE_ name is unset, as in server/env.ts.
    const old = key === 'CUE_SENDING' ? 'AMC_CUE_SENDING' : key.replace(/^CUE_/, 'AMC_');
    const value = parent[key] ?? (old !== key ? parent[old] : undefined);
    if (value !== undefined) env[key] = value;
  }
  return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const trial = process.argv[2] === '--trial';
  if (process.argv[2] && !trial) throw new Error('Unknown account helper option');
  const state = path.join(os.homedir(), '.local/state', trial ? 'cue-trial' : 'cue');
  // Renamed from amp-malleable-client on 2026-12-08: an existing helper's records move once, before anything opens
  // them. Stop the old helper first; a running one would keep writing to the old folder.
  const legacy = path.join(os.homedir(), '.local/state/amp-malleable-client');
  if (!trial && !fs.existsSync(state) && fs.existsSync(legacy)) {
    try { fs.renameSync(legacy, state); } catch (e) { if (!['ENOENT', 'EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e; }
  }
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  // Each start gets a clean CLI HOME; no retained login is needed for recreation.
  const home = fs.mkdtempSync(path.join(state, 'account-home-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...helperEnvironment(process.env, home, path.join(state, 'app')), ...(trial && { CUE_TRIAL_DIR: state }) },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  child.once('error', () => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = 1; });
  child.once('close', code => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = code ?? 1; });
}
