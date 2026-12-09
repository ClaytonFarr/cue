// The orb's live Cue (service account-portal, scripts/update-live-cue.sh): the owner's real account behind the portal.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function helperEnvironment(parent, home, state) {
  const env = {
    HOME: home, AMC_ACCOUNT_HOME: home, AMC_HOME: state,
    PATH: parent.PATH ?? '', NODE_ENV: 'development', AMC_MODE: 'dev', AMC_ACCOUNT_AUTH: '1', AMC_EXIT_ON_STOP: '1',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache'),
  };
  for (const key of ['PORT', 'PUBLIC_URL', 'AMC_PORTAL_ORIGIN', 'AMC_PORTAL_OWNER_ID', 'AMC_ACCOUNT_ACCESS_TOKEN', 'AMC_CUE_SENDING', 'AMC_UI_DIR']) {
    if (parent[key] !== undefined) env[key] = parent[key];
  }
  return env;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const state = path.join(os.homedir(), '.local/state/cue');
  // Renamed from amp-malleable-client on 2026-12-08: an existing helper's records move once, before anything opens
  // them. Stop the old helper first; a running one would keep writing to the old folder.
  const legacy = path.join(os.homedir(), '.local/state/amp-malleable-client');
  if (!fs.existsSync(state) && fs.existsSync(legacy)) {
    try { fs.renameSync(legacy, state); } catch (e) { if (!['ENOENT', 'EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e; }
  }
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  // Each start gets a clean CLI HOME; no retained login is needed for recreation.
  const home = fs.mkdtempSync(path.join(state, 'account-home-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: helperEnvironment(process.env, home, path.join(state, 'app')),
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  child.once('error', () => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = 1; });
  child.once('close', code => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = code ?? 1; });
}
