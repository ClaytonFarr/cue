/**
 * Installs the live app on this Mac: clones the live checkout, deploys origin/main into a build folder, writes the
 * job files of the runner and the server, and starts both as launchd jobs. Safe to run again. The Mac app then owns
 * them: it starts the server when it opens, the server starts the runner, and the app stops every job when it quits
 * (shell/mac, docs/intent-and-direction.md, Swift Mac shell). The job files are in ~/.cue/launchd/,
 * which launchd does not load at login.
 *   pnpm install-app
 */
import './env.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installedRunnerId, INSTANCE, LIVE_PORT, newRunnerId, PATHS, REPO_URL } from './config.ts';
import { amp, parseDirs, runner } from './amp/cli.ts';
import { deploy, deployNow } from './deploy.ts';
import { run } from './run.ts';
import { appSettings } from './settings.ts';
import { jobPath, LABEL_PREFIX, loadJob, restartJob, startJob, unloadJob } from './supervisor.ts';

// Renamed from amp-malleable-client on 2026-12-08: scripts/mac.sh stops the old install and moves it first.
// Without that, this would start a second server and runner beside the old ones.
if (!process.env.AMC_HOME && !INSTANCE && fs.existsSync(path.join(os.homedir(), '.amp-malleable-client', 'live', '.git'))) {
  throw new Error('~/.amp-malleable-client holds an install from before the rename to Cue. pnpm mac:install moves it to ~/.cue; when ~/.cue holds an install too, remove one of them first.');
}
for (const [k, p] of Object.entries(PATHS)) if (k !== 'live') fs.mkdirSync(p, { recursive: true });
// An explicit install may start without an app after a force-quit. Retire the dead session under the same
// ownership lock as the app and watcher, before starting any jobs. A live app's identity stays untouched.
const ownership = fs.openSync(path.join(PATHS.state, 'app.lock'), 'a');
try {
  execFileSync('/usr/bin/lockf', ['3'], { stdio: ['ignore', 'pipe', 'pipe', ownership] });
  const identity = path.join(PATHS.state, 'app.pid');
  if (fs.existsSync(identity)) {
    const app = JSON.parse(fs.readFileSync(identity, 'utf8'));
    let start = '';
    try {
      start = execFileSync('/bin/ps', ['-p', String(app.pid), '-o', 'lstart='], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } }).trim();
    } catch (e: any) { if (e.status !== 1) throw e; }
    if (start !== app.start) {
      await unloadJob(`${LABEL_PREFIX}.server`);
      const labels = execFileSync('/bin/launchctl', ['list'], { encoding: 'utf8' }).split('\n')
        .map(l => l.split('\t').at(-1)!).filter(l => {
          if (!l.startsWith(LABEL_PREFIX + '.')) return false;
          const rest = l.slice(LABEL_PREFIX.length + 1);
          return ['runner', 'voice'].includes(rest) || /^preview\.d-[^.]+$/.test(rest);
        });
      for (const label of labels) await unloadJob(label);
      fs.rmSync(identity);
    }
  }
} finally { fs.closeSync(ownership); }
if (!fs.existsSync(path.join(PATHS.live, '.git'))) {
  console.log(`clone ${REPO_URL} -> ${PATHS.live}`);
  const r = await run('git', ['clone', '--quiet', REPO_URL, PATHS.live], PATHS.home);
  if (r.code !== 0) throw new Error(r.out);
}

// The runner ID: amc- plus this Mac's LocalHostName. An older install may run under another ID (such as amc-mac,
// from os.hostname()): the folders it serves move to the new ID, and the runner job restarts under it.
const runnerId = newRunnerId();
const oldId = installedRunnerId();
// Read the old runner's folders strictly: a failed read must stop the install before the runner restarts. The
// old runner must be running to answer, so a failed read restarts its job once and reads again.
async function oldDirs(id: string): Promise<string[]> {
  const read = () => amp(['runner', 'dirs', 'list', '--runner-id', id]).then(parseDirs);
  try {
    return await read();
  } catch {
    console.log(`runner ${id} did not answer; restarting its job`);
    // A job file moved by the rename to Cue (scripts/mac.sh) is not loaded yet.
    await loadJob(`${LABEL_PREFIX}.runner`).catch(() => {});
    await restartJob(`${LABEL_PREFIX}.runner`).catch(() => {});
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        return await read();
      } catch {}
    }
    throw new Error(`Could not read the folders runner ${id} serves, so its ID was not changed. Start it and run this again, or keep the ID with CUE_RUNNER_ID=${id} pnpm install-app.`);
  }
}
const carried = oldId && oldId !== runnerId ? await oldDirs(oldId) : [];
const running = async (id: string) => (await amp(['runner', 'list']).catch(() => '')).split('\n').some((l) => l.split(/\s+/)[0] === id);

const env: Record<string, string> = { PATH: jobPath(), HOME: process.env.HOME ?? '', AMC_HOME: PATHS.home, ...(INSTANCE && { AMC_INSTANCE: INSTANCE }) };
const ampBin = execFileSync('/bin/sh', ['-lc', 'command -v amp'], { encoding: 'utf8' }).trim();
await startJob({
  label: `${LABEL_PREFIX}.runner`,
  program: ampBin,
  args: ['--no-tui', '--no-serve-cwd', '--runner-id', runnerId],
  cwd: PATHS.home,
  env,
  keepAlive: 'always',
});
console.log(`runner ${runnerId} started`);
// Amp's app runner chosen in Settings: the job file stays, the job does not run (server/runner.ts). Folders move first.
if (oldId && oldId !== runnerId) {
  for (let i = 0; i < 40 && !(await running(runnerId)); i++) await new Promise((r) => setTimeout(r, 500));
  for (const d of carried) {
    await runner.add(d, runnerId).then(
      () => console.log(`  folder moved from ${oldId}: ${d}`),
      (e) => console.log(`  could not move ${d}: ${e.message}`),
    );
  }
  fs.writeFileSync(path.join(PATHS.state, 'runner.json'), JSON.stringify({ id: runnerId, previous: oldId, movedAt: new Date().toISOString(), folders: carried }, null, 2));
  console.log(`runner ID changed: ${oldId} -> ${runnerId} (${carried.length} folder${carried.length === 1 ? '' : 's'} moved). Chats started on ${oldId} stay readable; a new message to one waits for ${oldId}, which no longer runs.`);
}
if (appSettings().runner === 'amp-app') {
  await unloadJob(`${LABEL_PREFIX}.runner`);
  console.log(`runner ${runnerId} stopped: New Chat on the Mac uses Amp's app runner (Settings > This Mac)`);
}

console.log('deploy origin/main');
// A live checkout whose better-sqlite3 did not build (an install with an older Node) is rebuilt too, so running
// mac:install again repairs it, as Home's "Cue Isn't Fully Installed" says.
const sqliteBroken = fs.existsSync(path.join(PATHS.live, 'node_modules')) &&
  spawnSync(process.execPath, ['-e', 'new (require("better-sqlite3"))(":memory:").close()'], { cwd: PATHS.live, stdio: 'ignore' }).status !== 0;
const d = await deployNow({ force: sqliteBroken || !fs.existsSync(path.join(PATHS.builds, 'current')), retry: true });
if (d.error) throw new Error(d.error);

// The server job runs the launcher, kept outside the build folders so a bad push cannot change it. It runs
// builds/current, and falls back to the build that last started cleanly when current fails to start.
const launcher = path.join(PATHS.home, 'launcher.mjs');
// A rerun gives the current build a fresh start: a slow start may have set it aside (launcher.mjs).
fs.rmSync(path.join(PATHS.builds, 'current', '.start-failed'), { force: true });
fs.copyFileSync(path.join(PATHS.live, 'server', 'launcher.mjs'), launcher);
await startJob({
  label: `${LABEL_PREFIX}.server`,
  program: process.execPath,
  args: [launcher],
  cwd: PATHS.home,
  // Verified-account mode: the helper checks the Amp key once at start, so Cue opens the person's own saved work.
  env: { ...env, AMC_MODE: 'live', AMC_LOCAL_AUTH: '1', PORT: String(LIVE_PORT) },
  keepAlive: 'always',
});
for (let i = 0; i < 60; i++) {
  // Only the build just deployed counts: a fallback to an older build answers too.
  const ok = await fetch(`http://127.0.0.1:${LIVE_PORT}/api/health`).then((r) => (r.ok ? r.json() : null)).then((h) => h?.build === deploy.buildId).catch(() => false);
  if (ok) {
    console.log(`live app: http://127.0.0.1:${LIVE_PORT}/  (build ${deploy.buildId})`);
    console.log(`last-good launcher: ${path.join(PATHS.builds, 'last-good', 'launch-last-good.command')} (after the second deploy)`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 500));
}
throw new Error(`The new build (${deploy.buildId}) did not answer; see ${path.join(PATHS.logs, 'server.log')}`);
