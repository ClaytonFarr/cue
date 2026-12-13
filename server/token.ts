import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PORTAL_CHECK } from './config.ts';
import { ACCOUNT_AUTH, LOCAL_AUTH, VERIFIED_AUTH, accountToken, accountFetch, initializeAccountAuth, runOwnCli, RENEW_ARGS, allowOwnCliLogin, setSavedKeyReader, stopAccountAuth } from './account-auth.ts';

export type TokenSource = 'keychain' | 'cli' | 'env' | 'account';

/** The Keychain item and the CLI's saved-key file; both can be pointed elsewhere for tests. */
const SERVICE = process.env.CUE_KEYCHAIN_SERVICE ?? 'cue';
/** The item's name before the client was renamed Cue (2026-12-08). Read when the new item is missing, then copied. */
const LEGACY_SERVICE = process.env.CUE_KEYCHAIN_SERVICE ? null : 'amp-malleable-client';
const ACCOUNT = 'access-token';
// Where the CLI keeps its login: it follows XDG_DATA_HOME, as Cue's own-login CLI calls pass it on (account-auth.ts).
const SECRETS = process.env.CUE_CLI_SECRETS ?? path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'amp/secrets.json');
if (!/^[\w.-]+$/.test(SERVICE)) throw new Error('CUE_KEYCHAIN_SERVICE: letters, digits, dot, dash and underscore only');

function keychainToken(service = SERVICE): string | null {
  try {
    const t = execFileSync('security', ['find-generic-password', '-s', service, '-a', ACCOUNT, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    return t || null;
  } catch {
    return null;
  }
}

function cliToken(): string | null {
  try {
    return JSON.parse(fs.readFileSync(SECRETS, 'utf8'))['apiKey@https://ampcode.com/'] || null;
  } catch {
    return null;
  }
}

/**
 * The CLI's saved login, for the checks before each call (server/account-auth.ts). The CLI rewrites this file when it
 * renews, so a file that is there but can't be read yet fails only that call (502); only a missing file or login is
 * signed out.
 */
function savedLogin(): string | null {
  let text: string;
  try { text = fs.readFileSync(SECRETS, 'utf8'); } catch (e: any) { if (e?.code === 'ENOENT') return null; throw Object.assign(new Error('Account CLI failed'), { status: 502 }); }
  try { return JSON.parse(text)['apiKey@https://ampcode.com/'] || null; } catch { throw Object.assign(new Error('Account CLI failed'), { status: 502 }); }
}

/** Replaces the Keychain item's token. The token goes to `security` on stdin, never on its command line or in a log. */
function writeKeychain(t: string, done = 'token: the Keychain item was stale; updated it from the Amp CLI key') {
  if (!/^[\w.-]+$/.test(t)) return console.error('token: the CLI key has unexpected characters; Keychain item not updated');
  try {
    execFileSync('security', ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a "${ACCOUNT}" -w "${t}"\n`, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000 });
  } catch {}
  // `security -i` can exit 0 when its command failed: read the item back before saying it worked.
  if (keychainToken() === t) console.log(done);
  else console.error('token: could not update the Keychain item (locked, or access denied); using the Amp CLI key');
}

/**
 * The Amp access token. Keychain item first (service cue, account access-token; before the rename,
 * amp-malleable-client); then AMP_API_KEY;
 * then the key the Amp CLI saved at login. When the Keychain token differs from the CLI's key (after `amp login`),
 * the CLI key wins and the Keychain item is updated to it.
 */
function load(): { token: string; source: TokenSource; saved?: boolean } {
  if (PORTAL_CHECK) throw new Error('Account credentials are disabled during portal verification');
  let kc = keychainToken();
  const saved = cliToken();
  if (!kc && LEGACY_SERVICE) {
    kc = keychainToken(LEGACY_SERVICE);
    if (kc && (!saved || saved === kc)) writeKeychain(kc, 'token: copied the Keychain item to its new name, cue');
  }
  if (kc) {
    if (saved && saved !== kc) writeKeychain(saved);
    return { token: saved ?? kc, source: 'keychain', saved: Boolean(saved) };
  }
  if (process.env.AMP_API_KEY) return { token: process.env.AMP_API_KEY, source: 'env' };
  // Not signed in yet (a first run, or after `amp logout`): the page shows its sign-in screen and retries by itself.
  if (!saved) throw Object.assign(new Error('Not signed in to Amp. Run amp login, then come back.'), { status: 503, code: 'AMP_SIGNED_OUT' });
  return { token: saved, source: 'cli', saved: true };
}

/** Whether `amp login` (or the Keychain item, or AMP_API_KEY) now gives a key, without selecting it. */
export function cliSignedIn() { return Boolean(keychainToken() || process.env.AMP_API_KEY || cliToken()); }

/** Isolated worker checks. Never migrate Keychain entries or enable CLI renewal (which searches other work). */
export async function verifySavedLogin(usePinnedCli = false) {
  if (!LOCAL_AUTH || ACCOUNT_AUTH || PORTAL_CHECK) throw new Error('Expected local sign-in');
  const saved = savedLogin();
  if (!saved) throw new Error('No saved sign-in');
  if (usePinnedCli) {
    if (process.env.CUE_CLI_SECRETS) throw new Error('Expected the CLI’s own login');
    setSavedKeyReader(savedLogin);
    allowOwnCliLogin('pinned');
  }
  await initializeAccountAuth(saved);
}

let cached: { token: string; source: TokenSource; saved?: boolean } | undefined;
/** Opt-in local helper: select once, verify that exact credential, then require restart for replacement. */
export async function initializeLocalAuth() {
  if (!LOCAL_AUTH || ACCOUNT_AUTH) throw new Error('Local authentication requires its own helper mode');
  try {
    cached ??= load();
    setSavedKeyReader(savedLogin);
    // Decided when the key is chosen: the key `amp login` saved, so the CLI runs with that login (account-auth.ts).
    if (cached.saved) allowOwnCliLogin();
    await initializeAccountAuth(cached.token);
  } catch (e: any) {
    stopAccountAuth();
    // `amp login` saves a short-lived session token (not an sgamp_ access token). Amp refused an expired one: let the
    // CLI renew its login; when that saved a new token, the helper's next start (within 20 s) verifies it, so this
    // is a retry, not a sign-in to ask for (server/account-auth.ts, ownLogin).
    if (e?.why === 'refused' && cached && cached.source !== 'env' && !/^sgamp_/.test(cached.token)) {
      // Short, so the helper still answers well inside a deploy's start check.
      await runOwnCli(RENEW_ARGS, 8_000);
      const saved = cliToken();
      if (saved && saved !== cached.token) e.why = 'renewed';
    }
    throw e;
  }
}
export function token() {
  if (VERIFIED_AUTH) return accountToken();
  cached ??= load();
  return cached.token;
}
export function tokenSource() {
  if (ACCOUNT_AUTH) { accountToken(); return 'account' as const; }
  if (LOCAL_AUTH) { accountToken(); return cached!.source; }
  cached ??= load();
  return cached.source;
}

/**
 * The token, after checking the CLI's saved key (a file read, no Keychain call): after `amp login` the new key is
 * taken, and the Keychain item updated, without a restart. Used before each CLI call and after a 401.
 */
export function freshToken(): string {
  if (VERIFIED_AUTH) return accountToken();
  const t = token();
  const saved = cliToken();
  if (saved && saved !== t) cached = load();
  return cached!.token;
}

/** fetch with the token; on 401, check the CLI key and retry once when the token changed since this request. */
export async function authFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (VERIFIED_AUTH) return accountFetch(url, init);
  const go = (t: string) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t}` } });
  const used = token();
  const r = await go(used);
  if (r.status !== 401) return r;
  const now = freshToken();
  return now === used ? r : go(now);
}
