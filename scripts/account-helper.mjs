// Dedicated Engine service. Never use the daily profile or its checkout.
import { execFileSync, spawn } from 'node:child_process';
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
  // An older checkout's updater can invoke this file without forwarding --trial.
  const action = process.argv[2];
  const trial = process.argv.length === 3 && ['--trial', '--init', '--prior', '--create', '--space', '--start', '--collect', '--dialog', '--history', '--archive'].includes(action);
  const credential = process.env.CUE_ACCOUNT_ACCESS_TOKEN ?? process.env.AMC_ACCOUNT_ACCESS_TOKEN;
  if (!trial && (credential !== undefined || process.argv.length !== 2)) throw new Error('This helper requires --trial');
  const build = process.env.CUE_TRIAL_BUILD;
  const git = (...args) => execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
  if (trial && (!build || git('rev-parse', 'HEAD') !== build || git('rev-parse', 'origin/stage-2-routing') !== build || git('status', '--porcelain'))) throw Error('Wrong Routing build');
  const state = path.join(os.homedir(), '.local/state/cue-engine', build ?? 'probe');
  // Keep the credential-free startup probe's temporary CLI home separate from all trial state.
  const parent = trial ? state : path.join(os.homedir(), '.local/state/cue');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  // Each start gets a clean CLI HOME; no retained login is needed for recreation.
  const home = fs.mkdtempSync(path.join(parent, 'account-home-'));
  const target = action === '--trial' || !trial ? ['server/main.ts', '--trial'] : ['scripts/engine-worker.ts', action];
  const child = spawn(process.execPath, ['--import', 'tsx', ...target], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...helperEnvironment(process.env, home, path.join(state, 'app')), CUE_TRIAL_BUILD: build, CUE_TRIAL_DIR: state },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  child.once('error', () => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = 1; });
  child.once('close', code => { fs.rmSync(home, { recursive: true, force: true }); process.exitCode = code ?? 1; });
}
