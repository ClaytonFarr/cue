// The live server's launcher, run by the launchd server job. `pnpm install-app` copies it to
// ~/.cue/launcher.mjs, outside the build folders, so a bad push cannot change it.
//
// It runs builds/current/server.mjs. A build "started cleanly" when its server answered /api/health and was still
// running STABLE_MS after the start; the launcher then marks the build folder with .start-ok. When the current build
// fails to start twice (it exits first, or does not answer within START_TIMEOUT_MS), the launcher marks it
// .start-failed and runs the build that most recently started cleanly instead, as a full live server with deploys on,
// so a pushed fix can still deploy. It writes what it runs to state/launcher.json. Node built-ins only.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HOME = process.env.CUE_HOME ?? path.join(os.homedir(), '.cue');
const BUILDS = path.join(HOME, 'builds');
const STATE = path.join(HOME, 'state', 'launcher.json');
const PORT = Number(process.env.PORT ?? 4317);
const START_TIMEOUT_MS = Number(process.env.CUE_START_TIMEOUT_MS ?? 30_000);
const STABLE_MS = Number(process.env.CUE_STABLE_MS ?? 10_000);
const TRIES = 2;
/** While a fallback runs, current gets another try after this long, then 4 times longer each time (a slow start can be transient). */
const RETRY_CURRENT_MS = Number(process.env.CUE_RETRY_CURRENT_MS ?? 15 * 60_000);

const log = (s) => console.log(`${new Date().toISOString()} launcher: ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = (id, name) => path.join(BUILDS, id, name);
const has = (id, name) => fs.existsSync(mark(id, name));

// Check before the watcher or fallback selection, and again after any wait.
// A partial publish must not even launch a build predating this check.
function requireReadyProfile() {
  if (fs.lstatSync(path.join(HOME, 'state', '.cue-upgrade'), { throwIfNoEntry: false })) {
    throw new Error('Interrupted Cue upgrade. Keep both copies offline and reconcile before starting Cue.');
  }
}
requireReadyProfile();

function currentId() {
  try {
    return path.basename(fs.realpathSync(path.join(BUILDS, 'current')));
  } catch {
    return null;
  }
}

/** Builds that started cleanly and have not failed since, the most recent clean start first. */
function cleanBuilds() {
  let names = [];
  try {
    names = fs.readdirSync(BUILDS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {}
  return names
    .filter((id) => has(id, '.start-ok') && !has(id, '.start-failed') && has(id, 'server.mjs'))
    .sort((a, b) => fs.statSync(mark(b, '.start-ok')).mtimeMs - fs.statSync(mark(a, '.start-ok')).mtimeMs);
}

function pick() {
  const cur = currentId();
  if (cur && !has(cur, '.start-failed')) return { id: cur, fallbackFrom: null };
  const clean = cleanBuilds().filter((id) => id !== cur);
  if (clean.length) return { id: clean[0], fallbackFrom: cur };
  // Nothing better to run: forget the failures and try the current build again.
  if (cur) {
    log(`no build that started cleanly is left; trying ${cur} again`);
    for (const id of fs.readdirSync(BUILDS)) fs.rmSync(mark(id, '.start-failed'), { force: true });
    return { id: cur, fallbackFrom: null, again: true };
  }
  return null;
}

function writeState(s) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify({ ...s, at: new Date().toISOString(), pid: process.pid }, null, 2));
}

async function healthy(pid) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok && (await r.json()).pid === pid;
  } catch {
    return false;
  }
}

/** Something already listens on the port, such as a server from a launcher that has not exited yet. */
function portBusy() {
  return new Promise((resolve) => {
    const s = net.connect({ port: PORT, host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
}

let child = null;
let stopping = false;
const APP_PID = path.join(HOME, 'state', 'app.pid');
const instance = process.env.CUE_INSTANCE ?? '';
if (!/^[a-z0-9-]*$/.test(instance)) throw new Error('invalid CUE_INSTANCE');
const prefix = `com.cue${instance ? `.${instance}` : ''}`;
const domain = `gui/${os.userInfo().uid}`;
const launchctl = (args) => execFileSync('/bin/launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Read afresh each tick: install-app can start without an app, and an app update replaces its identity.
// A missing file keeps older shells and app-less installs working. The app writes the file atomically.
let watching = false;
async function watchApp() {
  if (watching || !fs.existsSync(APP_PID)) return;
  watching = true;
  const fd = fs.openSync(path.join(HOME, 'state', 'app.lock'), 'a');
  try {
    // lockf's descriptor mode uses BSD flock, shared with the app. The inherited open-file description keeps
    // the lock in this process until fd closes, even after lockf exits. A crash releases it automatically.
    try { execFileSync('/usr/bin/lockf', ['-t', '0', '3'], { stdio: ['ignore', 'pipe', 'pipe', fd] }); } catch { return; }
    let app;
    try { app = JSON.parse(fs.readFileSync(APP_PID, 'utf8')); } catch { return; }
    if (!Number.isInteger(app.pid) || app.pid <= 0 || typeof app.start !== 'string' || !app.start) return;
    let start = '';
    try {
      start = execFileSync('/bin/ps', ['-p', String(app.pid), '-o', 'lstart='], {
        encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (e) {
      if (e.status !== 1) return; // A failed check is not evidence that the app died.
    }
    if (start === app.start) return;
    log(`app ${app.pid} is gone; stopping this copy's jobs`);
    stopping = true;
    // Freeze the producer, cancel its pending launchctl children, then kill it. Keep the server in this job's
    // process group so launchd also kills it when the launcher crashes (not just when the app dies).
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGSTOP');
      let children = '';
      try { children = execFileSync('/usr/bin/pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }); } catch (e) { if (e.status !== 1) throw e; }
      for (const pid of children.trim().split(/\s+/).filter(Boolean)) {
        try { process.kill(Number(pid), 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
      }
      child.kill('SIGKILL');
      await exited;
    }
    let quiet = 0;
    while (quiet < 2) {
      const labels = launchctl(['list']).split('\n').map(l => l.split('\t').at(-1)).filter(l => {
        if (!l.startsWith(prefix + '.')) return false;
        const rest = l.slice(prefix.length + 1);
        return ['runner', 'voice'].includes(rest) || /^preview\.d-[^.]+$/.test(rest);
      });
      quiet = labels.length ? 0 : quiet + 1;
      for (const label of labels) {
        try { launchctl(['bootout', `${domain}/${label}`]); } catch {}
      }
      await sleep(50);
    }
    // Keep the dead identity as recovery evidence until the next app replaces it (or normal quit removes it).
    // If shutdown crashes or bootout fails, the next launcher finishes it before spawning a server.
    launchctl(['bootout', `${domain}/${prefix}.server`]);
  } finally {
    fs.closeSync(fd);
    watching = false;
  }
}
setInterval(() => watchApp().catch(e => log(`app watch: ${e.message}`)), 1000);

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) process.exit(0);
    child.once('exit', () => process.exit(0));
    child.kill('SIGTERM');
    setTimeout(() => (child.kill('SIGKILL'), process.exit(0)), 5000).unref();
  });
}

const fails = new Map();
const retried = new Map();
let last = null;
await watchApp();
while (!stopping) {
  const p = pick();
  if (!p) {
    log('no build to run yet');
    await sleep(10_000);
    continue;
  }
  const { id, fallbackFrom, again } = p;
  if (again) await sleep(10_000);
  // A busy port says nothing about the build: wait for it, and never count it as a failed start.
  if (await portBusy()) {
    log(`port ${PORT} is busy; waiting`);
    while (await portBusy()) await sleep(2000);
  }
  if (stopping) break;
  requireReadyProfile();
  const reason = fallbackFrom ? fs.readFileSync(mark(fallbackFrom, '.start-failed'), 'utf8').trim() : null;
  writeState({ running: id, fallbackFrom, reason, previous: last });
  log(`start ${id}${fallbackFrom ? ` (fallback: ${fallbackFrom} failed to start)` : ''}`);
  const env = { ...process.env, CUE_MODE: 'live', PORT: String(PORT) };
  delete env.CUE_FALLBACK_FROM;
  if (fallbackFrom) env.CUE_FALLBACK_FROM = fallbackFrom;
  const startedAt = Date.now();
  child = spawn(process.execPath, [path.join(BUILDS, id, 'server.mjs')], { cwd: HOME, env, stdio: ['ignore', 'pipe', 'pipe'] });
  // Pass the server's output through to this job's log, and keep its end for the failure reason.
  let out = '';
  const keep = (d) => (out = (out + d).slice(-1500));
  child.stdout.on('data', (d) => (process.stdout.write(d), keep(d)));
  child.stderr.on('data', (d) => (process.stderr.write(d), keep(d)));
  let exit = null;
  const exited = new Promise((r) => child.once('exit', (code, signal) => r((exit = { code, signal }))));

  let ok = false;
  let answered = false;
  while (!exit && Date.now() - startedAt < Math.max(START_TIMEOUT_MS, STABLE_MS)) {
    if (!answered) answered = await healthy(child.pid);
    if (answered && Date.now() - startedAt >= STABLE_MS) {
      ok = true;
      break;
    }
    await Promise.race([sleep(500), exited]);
  }

  if (ok) {
    fs.writeFileSync(mark(id, '.start-ok'), new Date().toISOString() + '\n');
    fails.delete(id);
    last = id;
    log(`${id} started cleanly`);
    let retry = null;
    if (fallbackFrom) {
      const k = retried.get(fallbackFrom) ?? 0;
      retry = setTimeout(() => {
        if (currentId() !== fallbackFrom) return;
        retried.set(fallbackFrom, k + 1);
        fs.rmSync(mark(fallbackFrom, '.start-failed'), { force: true });
        log(`trying ${fallbackFrom} again after ${Math.round((RETRY_CURRENT_MS * 4 ** k) / 60_000)} min on the fallback`);
        child.kill('SIGTERM');
      }, RETRY_CURRENT_MS * 4 ** k);
    }
    await exited;
    clearTimeout(retry);
    log(`${id} exited (${exit.signal ?? exit.code})`);
    // A deploy exits the server with 0 to restart it from the new build; anything else waits a moment.
    if (exit.code !== 0) await sleep(1000);
    continue;
  }

  const why = exit
    ? `exited (${exit.signal ?? exit.code}) ${Math.round((Date.now() - startedAt) / 1000)} s after the start${answered ? ', after it answered' : ', before it answered'}`
    : `did not answer /api/health within ${Math.round(START_TIMEOUT_MS / 1000)} s`;
  if (!exit) {
    child.kill('SIGTERM');
    await Promise.race([exited, sleep(3000)]);
    if (!exit) child.kill('SIGKILL');
    await exited;
  }
  if (exit?.code === 0 && answered) {
    log(`${id} exited (0) to restart, such as after a deploy; not counted as a failed start`);
    continue;
  }
  if (/EADDRINUSE/.test(out)) {
    log(`${id} could not listen: port ${PORT} is busy; not counted as a failed start`);
    await sleep(2000);
    continue;
  }
  const n = (fails.get(id) ?? 0) + 1;
  fails.set(id, n);
  log(`${id} failed to start (${n} of ${TRIES}): ${why}`);
  if (n >= TRIES) {
    fs.writeFileSync(mark(id, '.start-failed'), `${id} ${why}\n${out.trim()}\n`);
    fails.delete(id);
  }
  await sleep(1000);
}
