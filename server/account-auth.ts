import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.ts';

/** Opt-in transport lifecycle. This does not open the portal's account routes. */
export const ACCOUNT_AUTH = process.env.CUE_ACCOUNT_AUTH !== undefined;
export const LOCAL_AUTH = process.env.CUE_LOCAL_AUTH !== undefined;
export const VERIFIED_AUTH = ACCOUNT_AUTH || LOCAL_AUTH;
let credential: string | undefined;
let userID: string | undefined;
let localHome: string | undefined;
/**
 * Whose login the Amp CLI uses (decided 2026-12-09). When Cue's key is the one `amp login` saved, every CLI call runs
 * with the person's own login, as the CLI does in Terminal: `amp login` now saves a short-lived session token, which
 * the CLI renews itself and refuses in AMP_API_KEY (O, 2026-12-09). The CLI's saved login is then the one source of
 * the key: before each CLI call or Amp request, Cue takes a changed saved login only after Amp confirms it names the
 * verified person, and ends the session for anyone else; a call that finished after the saved login changed is
 * checked the same way before its output is used. Before, Cue passed its pinned key to the CLI in AMP_API_KEY from an
 * empty home, so a later `amp login` as someone else could not change whom the CLI acted for. A key from the
 * environment or only the Keychain still runs that way, and must be an access token (sgamp_). What remains: a CLI
 * call that starts in the moment someone runs `amp login` as another person can act for them once before the session
 * ends; its output is not used.
 */
let ownLogin = false;
/** Only for the key `amp login` saved, never an environment or Keychain-only key (server/token.ts). */
let ownLoginAllowed: false | 'renew' | 'pinned' = false;
export function allowOwnCliLogin(policy: 'renew' | 'pinned' = 'renew') { if (LOCAL_AUTH) ownLoginAllowed = policy; }
/** Re-reads the key the CLI saved (server/token.ts); set by the local helper. */
let reloadSaved: (() => string | null) | undefined;
export function setSavedKeyReader(read: () => string | null) { reloadSaved = read; }
/** Only what the CLI needs to find the person's own login: no environment key, no other secrets or settings. */
const OWN_ENV = ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
function ownCliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of OWN_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}
/**
 * A read-only call that must reach Amp, so the CLI renews an expired session. (`amp runner list` reads a local socket
 * and may never touch Amp.) I: that this renews is inferred, not documented.
 */
export const RENEW_ARGS = ['threads', 'search', 'archived:false', '--json', '--limit', '1'];
/** Runs the CLI with the person's own login, output discarded. Any call lets the CLI renew a short-lived session. */
export function runOwnCli(args: string[], timeoutMs = 20_000): Promise<number | null> {
  return new Promise(resolve => {
    const p = spawn(process.env.CUE_AMP_BIN ?? 'amp', args, { env: ownCliEnv(), stdio: 'ignore' });
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', code => { clearTimeout(t); resolve(code); });
  });
}
/** The account a key names, or null; the status tells a refused key (401/403) from other failures. */
async function identityOf(key: string): Promise<{ status: number; id: string | null }> {
  const r = await fetch('https://ampcode.com/api/internal?getUserInfo', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    headers: new Headers({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }),
    body: JSON.stringify({ method: 'getUserInfo', params: {} }),
  });
  const id = r.ok ? (await r.json().catch(() => null))?.result?.id : (await r.body?.cancel(), null);
  return { status: r.status, id: typeof id === 'string' ? id : null };
}
/** null: couldn't tell (Amp unreachable, or the CLI's file mid-write), which is not a refusal. */
let renewing: Promise<boolean | null> | undefined;
/**
 * A short-lived session token was refused: let the CLI renew its saved login, then take the renewed token if Amp
 * confirms it names the same person. Never another account, and never an access token's pinned session.
 */
export function renewLocalSession(): Promise<boolean | null> {
  if (!LOCAL_AUTH || !ownLogin || ownLoginAllowed !== 'renew' || stopped || !reloadSaved || !userID || /^sgamp_/.test(credential ?? '')) return Promise.resolve(false);
  renewing ??= (async () => {
    try {
      await runOwnCli(RENEW_ARGS);
      const next = reloadSaved!();
      if (!next || next === credential || stopped) { if (!stopped) console.error(`account: renewal ${next ? 'saved no new sign-in' : 'left the CLI signed out'}`); return false; }
      const { id, status } = await identityOf(next);
      if (id !== userID || stopped) { if (!stopped) console.error(`account: renewed sign-in not taken (${id ? 'another person' : `HTTP ${status}`})`); return false; }
      credential = next;
      console.error('account: took the renewed Amp sign-in');
      return true;
    } catch { console.error('account: renewal could not finish (Amp unreachable, or the sign-in file mid-write); session kept'); return null; }
    finally { renewing = undefined; }
  })();
  return renewing;
}
/**
 * Before each CLI call with the person's own login: the CLI acts as whoever its saved login names now. Take a changed
 * saved login only when Amp confirms it is the verified person; another person, or none, ends the session.
 */
export async function ownLoginCurrent() {
  if (!ownLogin) return;
  accountToken();
  const saved = reloadSaved?.() ?? null;
  if (saved === credential) return;
  if (ownLoginAllowed === 'pinned') { stopAccountAuth(); throw unavailable(); }
  if (!saved) { stopAccountAuth('the Amp CLI is now signed out'); throw unavailable(); }
  // One check per saved token: a check of an older token never vouches for a newer one.
  if (checkingSaved?.saved !== saved) {
    const p = identityOf(saved).catch(() => null);
    const entry = { saved, p };
    checkingSaved = entry;
    void p.finally(() => { if (checkingSaved === entry) checkingSaved = undefined; });
  }
  const r = await checkingSaved!.p;
  if (stopped) throw unavailable();
  // Amp refused the saved login: it may have expired between the CLI's renewals, so let the CLI renew it once and take
  // the new one if it names the same person (O 2026-12-09: a refused saved token ended a working session).
  // Another call may have renewed it meanwhile: then the CLI's saved login is the verified credential again.
  // (To confirm an expired login the CLI has to renew it once; it acts for no one else before the check below.)
  if (r && (r.status === 401 || r.status === 403)) {
    const renewed = await renewLocalSession();
    if (renewed || (!stopped && reloadSaved?.() === credential)) return;
    if (renewed === null && !stopped) throw Object.assign(new Error('Account CLI failed'), { status: 502 });
  }
  // Amp answered with another person, or refused the saved login: the CLI would act for someone else, or no one.
  if (r && ((r.status === 200 && r.id && r.id !== userID) || r.status === 401 || r.status === 403)) {
    stopAccountAuth('the Amp CLI is now signed in as someone else, or signed out');
    throw unavailable();
  }
  // Amp couldn't answer (offline, or a server error): not a refusal. Hold this one call and keep the session.
  if (!r || r.status !== 200 || r.id !== userID) throw Object.assign(new Error('Account CLI failed'), { status: 502 });
  // Take it only if it is still what the CLI saved (a renewal may have taken a newer one meanwhile).
  if (reloadSaved?.() === saved) credential = saved;
}
let checkingSaved: { saved: string; p: Promise<{ status: number; id: string | null } | null> } | undefined;
let ready = false;
let stopped = false;
let starting: Promise<void> | undefined;
const controller = new AbortController();
const children = new Set<ChildProcess>();
const listeners = new Set<() => void>();
const unavailable = () => Object.assign(new Error('Account authentication unavailable; replace the configured secret and restart the helper'), { status: 503 });

/** A refusal is terminal for this process. Never substitute a different identity. */
export function stopAccountAuth(reason?: string) {
  if (stopped) return;
  // Only a refusal mid-session says why. Quitting (Ctrl-C) and a start that could not sign in stop quietly: the helper
  // already says it is waiting for a sign-in, or retrying.
  if (reason) console.error(`Amp account session stopped: ${reason}`);
  const wasReady = ready;
  stopped = true;
  ready = false;
  credential = undefined;
  userID = undefined;
  controller.abort();
  for (const child of children) child.kill('SIGKILL');
  for (const listener of listeners) listener();
  listeners.clear();
  // The orb portal helper is supervised: exiting lets the supervisor start a fresh process, which verifies the same
  // configured credential and owner again before it serves anything (replacement stays restart-only). Without this,
  // a stopped helper refused every request until someone restarted it by hand.
  if (ACCOUNT_AUTH && process.env.CUE_EXIT_ON_STOP === '1') setTimeout(() => process.exit(75), 500).unref();
  // The Mac app's helper (LOCAL_AUTH, run by the launcher, or by scripts/dev.mjs for pnpm dev): after a refusal mid-session (a revoked key, or `amp login`
  // as someone else) it restarts, so the next start verifies whatever key this computer now has. Exit 0 is a restart
  // to the launcher, and never within its 10-second start check, which would count against the build.
  if (LOCAL_AUTH && wasReady) {
    const restart = () => process.exit(0);
    setTimeout(restart, Math.max(500, (15 - process.uptime()) * 1000)).unref();
  }
}

/**
 * A refused item, a failed CLI command or a failed socket renewal does not by itself show that the account is gone:
 * one thread or attachment can be refused, and the network can drop. Re-read the identity with the same credential
 * and stop only when Amp refuses it or it names a different owner. A network failure of this check is not a refusal.
 */
let confirming: Promise<boolean> | undefined;
export function confirmAccount(reason: string): Promise<boolean> {
  if (stopped || !credential) return Promise.resolve(false);
  const used = credential;
  confirming ??= (async () => {
    try {
      const r = await fetch('https://ampcode.com/api/internal?getUserInfo', {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        headers: new Headers({ Authorization: `Bearer ${used}`, 'Content-Type': 'application/json' }),
        body: JSON.stringify({ method: 'getUserInfo', params: {} }),
      });
      if (r.status === 401 || r.status === 403) {
        await r.body?.cancel();
        // Another request may already have renewed the sign-in this check used.
        if (credential !== used) return !stopped;
        const renewed = await renewLocalSession();
        if (renewed || renewed === null) return !stopped;
        stopAccountAuth(`${reason}; identity check refused (${r.status})`); return false;
      }
      if (!r.ok) { await r.body?.cancel(); console.error(`account check after ${reason}: identity read failed (${r.status}); session kept`); return !stopped; }
      const id = (await r.json().catch(() => null))?.result?.id;
      if (id !== userID) { stopAccountAuth(`${reason}; identity ${typeof id === 'string' ? 'changed' : 'unreadable'}`); return false; }
      console.error(`account check after ${reason}: identity confirmed; session kept`);
      return !stopped;
    } catch { console.error(`account check after ${reason}: identity read unreachable; session kept`); return !stopped; }
    finally { confirming = undefined; }
  })();
  return confirming;
}

export function onAccountAuthStop(listener: () => void) {
  if (stopped) listener();
  else listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function trackAccountChild(child: ChildProcess) {
  if (stopped) child.kill('SIGKILL');
  else children.add(child);
  child.once('close', () => children.delete(child));
}

function isolatedEnv(token: string): NodeJS.ProcessEnv {
  const home = LOCAL_AUTH ? localHome : process.env.HOME;
  if (!home || !path.isAbsolute(home) || (!LOCAL_AUTH && process.env.CUE_ACCOUNT_HOME !== home)) throw unavailable();
  return {
    HOME: home, PATH: process.env.PATH ?? '',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CACHE_HOME: path.join(home, '.cache'),
    AMP_API_KEY: token,
  };
}

/** Worker writes never use the mutable CLI login, even in renewal mode. */
export function workerEnv() {
  const env = isolatedEnv(accountToken());
  if (LOCAL_AUTH && ownLogin) delete env.AMP_API_KEY;
  return env;
}

/** Only the explicitly supplied account key enters helper CLI children. */
export function accountEnv() {
  const t = accountToken();
  if (LOCAL_AUTH && ownLogin && ownLoginAllowed === 'pinned') {
    const env = isolatedEnv(t);
    delete env.AMP_API_KEY;
    return env;
  }
  return LOCAL_AUTH && ownLogin ? ownCliEnv() : isolatedEnv(t);
}
export function accountUserId() { accountToken(); return userID!; }
export function accountToken() {
  if (!ready || stopped || !credential) throw unavailable();
  return credential;
}

/**
 * Why the start-up identity read failed, so the page can say what helps: Amp refused the key (sign in again), Amp
 * couldn't be reached (the network), or the answer couldn't be confirmed.
 */
export type AccountFailure = 'refused' | 'unreachable' | 'unconfirmed' | 'renewed';
/** One exact-credential identity read before listening, with no inherited session or fallback. */
export function initializeAccountAuth(localCredential?: string): Promise<void> {
  if (stopped) return Promise.reject(unavailable());
  starting ??= (async () => {
    let why: AccountFailure = 'unconfirmed';
    try {
      if (ACCOUNT_AUTH === LOCAL_AUTH) throw unavailable();
      const owner = ACCOUNT_AUTH ? process.env.CUE_PORTAL_OWNER_ID : undefined;
      const supplied = ACCOUNT_AUTH ? process.env.CUE_ACCOUNT_ACCESS_TOKEN : localCredential;
      if (!supplied?.trim() || (ACCOUNT_AUTH ? process.env.CUE_ACCOUNT_AUTH !== '1' || !owner || !/^user_[A-Za-z0-9]+$/.test(owner) : process.env.CUE_LOCAL_AUTH !== '1')) throw unavailable();
      if (ACCOUNT_AUTH) isolatedEnv(supplied);
      // `amp account list` names the environment override, not its authenticated user.
      why = 'unreachable';
      const response = await fetch('https://ampcode.com/api/internal?getUserInfo', {
        method: 'POST', redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        headers: { Authorization: `Bearer ${supplied}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'getUserInfo', params: {} }),
      });
      why = response.status === 401 || response.status === 403 ? 'refused' : 'unconfirmed';
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw unavailable();
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 65536) throw unavailable();
          chunks.push(value);
        }
      } finally { await reader.cancel(); }
      const identity = JSON.parse(Buffer.concat(chunks).toString());
      const actual = identity?.result?.id;
      if (stopped || identity?.ok !== true || typeof actual !== 'string' || !/^user_[A-Za-z0-9]+$/.test(actual) || (ACCOUNT_AUTH && actual !== owner)) throw unavailable();
      if (LOCAL_AUTH) {
        fs.mkdirSync(PATHS.state, { recursive: true, mode: 0o700 });
        localHome = fs.mkdtempSync(path.join(PATHS.state, 'verified-cli-'));
        const home = localHome;
        process.once('exit', () => fs.rmSync(home, { recursive: true, force: true }));
      }
      credential = supplied;
      userID = actual;
      ownLogin = LOCAL_AUTH && !!ownLoginAllowed;
      ready = true;
    } catch {
      stopAccountAuth();
      throw Object.assign(unavailable(), { why });
    }
  })();
  return starting;
}

/** Original HTTP payloads, without redirect credential forwarding or mutation retries. */
export async function accountFetch(url: string, init: RequestInit = {}, renewed = false): Promise<Response> {
  const target = new URL(url);
  if (target.origin !== 'https://ampcode.com' || target.username || target.password) throw unavailable();
  // The CLI may have renewed its saved login since the last call: requests use the same, confirmed key as the CLI.
  await ownLoginCurrent();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accountToken()}`);
  const signals = [controller.signal, AbortSignal.timeout(30000)];
  if (init.signal) signals.push(init.signal);
  try {
    const used = credential;
    const response = await fetch(url, { ...init, headers, redirect: 'error', signal: AbortSignal.any(signals) });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      // The identity check renews a short-lived sign-in that expired; then the request repeats once with it.
      if (!(await confirmAccount(`HTTP ${response.status} from ${target.pathname}`))) throw unavailable();
      if (!renewed && credential !== used) return accountFetch(url, init, true);
      // The account is still valid; only this item was refused. Not a 401/403, which the page treats as signed out.
      throw Object.assign(new Error('Amp refused this item for your account'), { status: 404, refused: true });
    }
    // A concurrent refusal must not release a later response to the caller.
    accountToken();
    return response;
  } catch (e: any) {
    if (e?.refused) throw e;
    // Network errors may contain request headers. Do not expose provider diagnostics.
    throw unavailable();
  }
}
