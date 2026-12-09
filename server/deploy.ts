import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { APP_ROOT, FALLBACK_FROM, LAST_GOOD, MODE, PATHS, UI_DIR } from './config.ts';
import { appSettings } from './settings.ts';
import { EventEmitter } from 'node:events';
import { git, gitOk, run, withLock } from './run.ts';

const fetchOrigin = () => withLock('fetch', () => gitOk(PATHS.live, 'fetch', '--quiet', 'origin'));

/**
 * Deploy (build plan, "Deploy"): when origin/main moves, reset the live checkout to it, install, run the checks
 * (type check, read-only smoke test), build into a new folder, start the new build once on a spare port, and only
 * then switch builds/current to it. A failed step leaves the current build running and records why.
 */

type DeployState = {
  /** The commit builds/current came from. */
  sha: string | null;
  buildId: string | null;
  at: string | null;
  error: string | null;
  /** The commit the last failed deploy tried; it is not tried again until origin/main moves, or retryAt passes. */
  failedSha?: string | null;
  retryAt?: string | null;
  step: string | null;
  /** When the helper last fetched origin. */
  checkedAt?: string | null;
  /** Install: Manually: a newer commit on origin/main, found by a check and not prepared until the person asks (Update). */
  available?: { sha: string; subject: string } | null;
  /** A commit that passed every check and is built, waiting to go live (`apply`). */
  ready?: { sha: string; buildId: string; at: string; subject: string } | null;
  /** Automatic updates: when the ready build goes live. */
  applyAt?: string | null;
};
const file = () => path.join(PATHS.state, 'deploy.json');

function load(): DeployState {
  try {
    return { ...JSON.parse(fs.readFileSync(file(), 'utf8')), step: null };
  } catch {
    return { sha: null, buildId: null, at: null, error: null, step: null };
  }
}
/** 'change': the update state changed; 'deploy': a new build went live (GET /api/events passes both on). */
export const events = new EventEmitter();
export const deploy: DeployState = load();
function save() {
  fs.mkdirSync(PATHS.state, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(deploy, null, 2));
  events.emit('change');
}

const target = (name: string) => {
  try {
    return path.basename(fs.realpathSync(path.join(PATHS.builds, name)));
  } catch {
    return null;
  }
};

/**
 * The build whose UI this process serves: builds/current, or in the last-good launcher and during a fallback the
 * build it runs from.
 */
const ownUi = () => MODE !== 'live' || LAST_GOOD || Boolean(FALLBACK_FROM);
export function buildId(): string {
  if (MODE !== 'live') return 'dev';
  if (ownUi()) return path.basename(APP_ROOT);
  return target('current') ?? path.basename(APP_ROOT);
}

/** A hash of the served UI's files (build.json, scripts/build.mjs). Pages reload only when it changes. */
export function uiHash(): string {
  if (MODE !== 'live' && !UI_DIR) return 'dev';
  try {
    return JSON.parse(fs.readFileSync(path.join(uiRoot(), '..', 'build.json'), 'utf8')).uiHash ?? buildId();
  } catch {
    return buildId();
  }
}

/** Live mode serves the current build's UI, so a UI-only deploy needs no server restart. */
export function uiRoot() {
  if (UI_DIR) return UI_DIR;
  return ownUi() ? path.join(APP_ROOT, 'ui') : path.join(PATHS.builds, 'current', 'ui');
}

/** Set by the launcher when the build that is running fell back (server/launcher.mjs). */
export function launcherState(): { running: string; fallbackFrom: string | null; reason: string | null } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(PATHS.state, 'launcher.json'), 'utf8'));
  } catch {
    return null;
  }
}

function link(name: string, to: string) {
  const p = path.join(PATHS.builds, name);
  fs.rmSync(p + '.tmp', { force: true });
  fs.symlinkSync(to, p + '.tmp');
  fs.renameSync(p + '.tmp', p);
}

const builds = () =>
  fs
    .readdirSync(PATHS.builds, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
const marked = (id: string, m: string) => fs.existsSync(path.join(PATHS.builds, id, m));
/** Builds the launcher saw start cleanly and not fail since, the most recent clean start first. */
export function cleanBuilds(): string[] {
  return builds()
    .filter((id) => marked(id, '.start-ok') && !marked(id, '.start-failed'))
    .sort((a, b) => fs.statSync(path.join(PATHS.builds, b, '.start-ok')).mtimeMs - fs.statSync(path.join(PATHS.builds, a, '.start-ok')).mtimeMs);
}

/** last-good is the build that most recently started cleanly, other than current; else the build before current. */
function pointLastGood(prev: string | null) {
  const cur = target('current');
  const lg = cleanBuilds().find((id) => id !== cur) ?? (prev && prev !== cur ? prev : null);
  if (lg && lg !== target('last-good')) link('last-good', lg);
}

/**
 * Keeps current, last-good, the build this process runs from, the 3 builds that most recently started cleanly
 * (the launcher's fallbacks), and the 3 newest builds; removes the rest.
 */
export function prune() {
  const keep = new Set([target('current'), target('last-good'), path.basename(APP_ROOT), deploy.ready?.buildId, ...cleanBuilds().slice(0, 3)]);
  const dirs = builds().sort((a, b) => fs.statSync(path.join(PATHS.builds, b)).mtimeMs - fs.statSync(path.join(PATHS.builds, a)).mtimeMs);
  for (const d of dirs.slice(3)) if (!keep.has(d)) fs.rmSync(path.join(PATHS.builds, d), { recursive: true, force: true });
}

const tail = (s: string, n = 3000) => (s.length > n ? '…' + s.slice(-n) : s);

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Starts the new build's server once on a spare port, alone (as the last-good launcher runs it: no
 * deploys), and checks that it answers /api/health, /api/status and the page. Resolves with null, or why it failed.
 */
export async function startCheck(dir: string, timeoutMs = 20_000): Promise<string | null> {
  const port = await freePort();
  const p = spawn(process.execPath, [path.join(dir, 'server.mjs')], {
    cwd: PATHS.home,
    env: { ...process.env, CUE_MODE: 'live', CUE_LAST_GOOD: '1', PORT: String(port), CUE_FALLBACK_FROM: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (out += d));
  let exited: number | string | null = null;
  p.on('exit', (code, sig) => (exited = sig ?? code ?? -1));
  const base = `http://127.0.0.1:${port}`;
  const get = (u: string) => fetch(base + u, { signal: AbortSignal.timeout(3000) });
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < timeoutMs) {
      if (exited !== null) return `The new server exited (${exited}) at start:\n${tail(out)}`;
      const h = await get('/api/health').catch(() => null);
      if (h?.ok && (await h.json()).pid === p.pid) {
        const st = await get('/api/status');
        if (!st.ok) return `The new server's /api/status answered ${st.status}:\n${tail(out)}`;
        const page = await get('/');
        const html = await page.text();
        if (!page.ok || !/<script[^>]+src=/.test(html)) return `The new server did not serve the page (${page.status}).`;
        return null;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    return `The new server did not answer within ${Math.round(timeoutMs / 1000)} s:\n${tail(out)}`;
  } finally {
    if (exited === null) {
      p.kill('SIGTERM');
      const gone = new Promise((r) => p.once('exit', r));
      if (!(await Promise.race([gone.then(() => true), new Promise((r) => setTimeout(r, 3000, false))]))) p.kill('SIGKILL');
    }
  }
}

/** Retry a failed commit after this long only when the failure may pass on its own (smoke test, start check). */
const RETRY_MS = 5 * 60_000;

/**
 * Updates (docs/build-plan.md, "Updates"): one model. `check` looks for a new commit on origin/main. With Install:
 * Automatically (auto) it prepares it (install, checks, build, start check) into a build folder, the update is then
 * ready, and the watcher applies it after `applyAfterSecs`. With Manually (ask) it only marks the commit available, and
 * Update (the sidebar's foot, Settings) prepares and applies it. `apply` makes the ready build current. Ship and
 * `pnpm install-app` apply at once (`deployNow`).
 */
// `retry`: an explicit update (pnpm mac:update, Check Now) tries a commit that failed before, rather than skipping it
// quietly and keeping the old build (2026-12-09: a test copy kept showing old screens after mac:update).
// `prepare: false` (Install: Manually) only looks: a new commit becomes `available`, and Update prepares and applies it
// (2026-12-09: Check Now ran the install and build, so it read as doing the update).
export function check(opts: { force?: boolean; retry?: boolean; prepare?: boolean } = {}): Promise<DeployResult> {
  return withLock('live', async (): Promise<DeployResult> => {
    await fetchOrigin();
    deploy.checkedAt = new Date().toISOString();
    const sha = await gitOk(PATHS.live, 'rev-parse', 'origin/main');
    if (!opts.force && sha === deploy.sha && target('current')) {
      dropReady();
      deploy.available = null;
      save();
      return { changed: false };
    }
    if (!opts.force && deploy.ready?.sha === sha && fs.existsSync(path.join(PATHS.builds, deploy.ready.buildId))) return save(), { changed: false, ready: true };
    if (opts.prepare === false) {
      if (deploy.ready) dropReady();
      const subject = (await git(PATHS.live, 'log', '-1', '--format=%s', sha)).out.trim().slice(0, 200);
      deploy.available = { sha, subject };
      save();
      return { changed: false, available: true };
    }
    // A skipped failed commit says so, so no caller reads the skip as up to date.
    if (!opts.force && !opts.retry && sha === deploy.failedSha && !(deploy.retryAt && Date.now() >= Date.parse(deploy.retryAt))) return save(), { changed: false, error: deploy.error ?? 'The last update failed' };
    const step = (s: string | null) => ((deploy.step = s), save());
    let out = '';
    let retry = false;
    try {
      step('Reset the live checkout');
      await gitOk(PATHS.live, 'checkout', '--quiet', 'main');
      await gitOk(PATHS.live, 'reset', '--hard', 'origin/main');
      step('Install');
      const i = await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], PATHS.live);
      if (i.code !== 0) {
        retry = true;
        throw new Error(`Install failed:\n${tail(i.out)}`);
      }
      step('Type check');
      const c = await run('pnpm', ['run', 'check'], PATHS.live, {}, 5 * 60_000);
      if (c.code !== 0) throw new Error(`Type check failed (pnpm check):\n${tail(c.out)}`);
      step('Smoke test');
      const sm = await run('pnpm', ['run', 'smoke'], PATHS.live, {}, 2 * 60_000);
      if (sm.code !== 0) {
        retry = true;
        throw new Error(`Smoke test failed (pnpm smoke):\n${tail(sm.out)}`);
      }
      step('Build');
      const id = `${sha.slice(0, 8)}-${Date.now().toString(36)}`;
      out = path.join(PATHS.builds, id);
      fs.mkdirSync(PATHS.builds, { recursive: true });
      const b = await run('pnpm', ['run', 'build'], PATHS.live, { CUE_BUILD_OUT: out });
      if (b.code !== 0) throw new Error(`Build failed:\n${tail(b.out)}`);
      step('Start check');
      const bad = await startCheck(out);
      if (bad) {
        retry = true;
        throw new Error(`Start check failed: ${bad}`);
      }
      dropReady();
      const subject = (await git(PATHS.live, 'log', '-1', '--format=%s', sha)).out.trim().slice(0, 200);
      Object.assign(deploy, { ready: { sha, buildId: id, at: new Date().toISOString(), subject }, available: null, error: null, failedSha: null, retryAt: null, step: null });
      save();
      console.log(`update ready: ${id}`);
      return { changed: false, ready: true };
    } catch (e: any) {
      if (out) fs.rmSync(out, { recursive: true, force: true });
      const at = new Date();
      Object.assign(deploy, { failedSha: sha, error: e.message, step: null, at: at.toISOString(), retryAt: retry ? new Date(at.getTime() + RETRY_MS).toISOString() : null });
      save();
      console.error(`deploy ${sha.slice(0, 8)} failed: ${e.message.split('\n')[0]}`);
      return { changed: false, error: e.message };
    }
  });
}

/** Forgets a ready build that will not go live (a newer one replaces it, or origin moved back to current). */
function dropReady() {
  const r = deploy.ready;
  deploy.ready = null;
  deploy.applyAt = null;
  if (r && r.buildId !== target('current')) fs.rmSync(path.join(PATHS.builds, r.buildId), { recursive: true, force: true });
}

/**
 * Makes the ready build current. A server change restarts the server (the launcher runs the new build). With `sha`,
 * only that commit: a newer one that became ready while this waited for the lock waits for its own Apply or time.
 */
export function apply(sha?: string): Promise<DeployResult> {
  return withLock('live', async (): Promise<DeployResult> => {
    const r = deploy.ready;
    if (!r || (sha && r.sha !== sha) || !fs.existsSync(path.join(PATHS.builds, r.buildId))) return { changed: false };
    const out = path.join(PATHS.builds, r.buildId);
    const prevSha = deploy.sha;
    const prev = target('current');
    link('current', r.buildId);
    pointLastGood(prev);
    const changed = prevSha ? (await git(PATHS.live, 'diff', '--name-only', prevSha, r.sha)).out : '';
    // Restart when the bundled server differs from the running one, or dependencies
    // changed, or this process is a fallback: the launcher then runs the new current build.
    const running = path.join(APP_ROOT, 'server.mjs');
    const sameServer = fs.existsSync(running) && fs.readFileSync(running).equals(fs.readFileSync(path.join(out, 'server.mjs')));
    const serverChange = !prevSha || !sameServer || Boolean(FALLBACK_FROM) || /^(package\.json|pnpm-lock\.yaml)$/m.test(changed);
    // A UI-only deploy runs the same server bundle as this build, so it started cleanly when this one did: the
    // launcher may then fall back to it, with its newer UI.
    if (!serverChange && marked(path.basename(APP_ROOT), '.start-ok')) fs.writeFileSync(path.join(out, '.start-ok'), new Date().toISOString() + '\n');
    Object.assign(deploy, { sha: r.sha, buildId: r.buildId, at: new Date().toISOString(), ready: null, applyAt: null });
    save();
    prune();
    events.emit('deploy', { buildId: r.buildId, serverChange, uiHash: serverChange ? null : uiHash() });
    console.log(`deployed ${r.buildId}${serverChange ? ' (server change: restarting)' : ''}`);
    // The launcher starts the server again from builds/current.
    if (serverChange && MODE === 'live' && !LAST_GOOD) setTimeout(() => process.exit(0), 500);
    return { changed: true, serverChange };
  });
}

type DeployResult = { changed: boolean; serverChange?: boolean; ready?: boolean; available?: boolean; error?: string };

/** Check and apply at once: `pnpm install-app` and Ship. */
export async function deployNow(opts: { force?: boolean; retry?: boolean } = {}): Promise<DeployResult> {
  const c = await check(opts);
  if (c.error) return c;
  return c.ready ? apply() : c;
}

let checkTimer: NodeJS.Timeout | undefined;
let applyTimer: NodeJS.Timeout | undefined;

/** Automatic updates: apply the ready build `applyAfterSecs` after it became ready. Ask: wait for Apply. */
function scheduleApply() {
  clearTimeout(applyTimer);
  const s = appSettings();
  const r = deploy.ready;
  const at = r && s.updates === 'auto' ? Date.parse(r.at) + s.applyAfterSecs * 1000 : null;
  const applyAt = at ? new Date(at).toISOString() : null;
  if (deploy.applyAt !== applyAt) ((deploy.applyAt = applyAt), save());
  if (at) applyTimer = setTimeout(() => apply(r!.sha).catch((e) => console.error('update:', e.message)), Math.max(0, at - Date.now()));
}

async function tick(opts: { retry?: boolean } = {}) {
  clearTimeout(checkTimer);
  try {
    await check({ ...opts, prepare: appSettings().updates === 'auto' });
  } catch (e: any) {
    console.error('update check:', e.message);
  }
  scheduleApply();
  schedule();
}
/** The next automatic check; none when Check Every is Never (0): only Check Now and `pnpm mac:update` check then. */
function schedule() {
  clearTimeout(checkTimer);
  const every = appSettings().checkEverySecs;
  checkTimer = every > 0 ? setTimeout(tick, every * 1000) : undefined;
}

/** Checks now (Check Now), then on the usual schedule. */
export async function checkNow() {
  await tick({ retry: true });
  return updateState();
}

/** After a settings change: the new interval and mode apply now. */
export function updateSettingsChanged() {
  if (!watching) return;
  schedule();
  scheduleApply();
}

/** What the page shows: the setting, the last check, a ready update and when it applies. */
export function updateState() {
  const s = appSettings();
  return {
    mode: s.updates,
    checkEverySecs: s.checkEverySecs,
    applyAfterSecs: s.applyAfterSecs,
    checkedAt: deploy.checkedAt ?? null,
    step: deploy.step,
    ready: deploy.ready ? { sha: deploy.ready.sha, subject: deploy.ready.subject, at: deploy.ready.at, applyAt: deploy.applyAt ?? null } : null,
    available: deploy.available ?? null,
    current: deploy.sha,
    launcherChanged: launcherChanged(),
  };
}

/**
 * The launcher `pnpm install-app` copied is not the one in the running build's commit: deploys never update it, so
 * the page offers `pnpm mac:update`. (The page itself compares the Mac app's contract version.)
 */
let launcherSeen: { sha: string | null; changed: boolean } | null = null;
function launcherChanged(): boolean {
  if (MODE !== 'live' || LAST_GOOD) return false;
  if (launcherSeen?.sha === deploy.sha) return launcherSeen.changed;
  // Installs from before verified-account mode (2026-12-08) need new job files: `pnpm mac:update` writes them.
  let changed = Boolean(process.env.CUE_HOME) && !process.env.CUE_LOCAL_AUTH;
  try {
    const installed = fs.readFileSync(path.join(PATHS.home, 'launcher.mjs'), 'utf8');
    const want = execFileSync('git', ['-C', PATHS.live, 'show', `${deploy.sha}:server/launcher.mjs`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    changed ||= installed !== want;
  } catch {}
  launcherSeen = { sha: deploy.sha, changed };
  return changed;
}

let watching = false;
export function startDeployWatcher() {
  watching = true;
  // Never: no check at start either, so Cue doesn't reach GitHub until asked.
  if (appSettings().checkEverySecs > 0) void tick();
  else scheduleApply();
}
