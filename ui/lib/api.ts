import { acceptScope, accessError, accessScope, accessVersion, refuseAccess } from './access.ts';
import { demoAnswer, noteRead, pretending } from './demo-states.ts';
import { sampleOn } from './sample-data.ts';

/** Base-relative calls, so the same UI works as the live app ("/") and as a preview ("/preview/<draft>/"). */
export const BASE = import.meta.env.BASE_URL;
/** Set only by the isolated Linux preview entry point, never by the live helper. */
export const FAKE_PREVIEW = import.meta.env.VITE_CUE_PREVIEW === true;
/** Chrome's on-device voice: set by `pnpm dev` off a Mac and by the orb's account helper (server/main.ts). */
export const BROWSER_SPEECH = import.meta.env.VITE_CUE_BROWSER_SPEECH === true;
/** The one-line install, which also repairs and updates the Mac app (scripts/install.sh, README). */
export const INSTALL_COMMAND = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/ClaytonFarr/cue/main/scripts/install.sh)"';

/** Reads started at page load, before the view that uses them mounts; its first call takes the answer instead of asking again. */
const early = new Map<string, { at: number; answer: Promise<unknown> }>();
export function preload(...paths: string[]) {
  for (const path of paths) {
    const answer = api(path);
    answer.catch(() => {});
    early.set(path, { at: Date.now(), answer });
  }
}

export async function api<T = any>(path: string, body?: unknown, method?: string, signal?: AbortSignal,
  readStream?: (response: Response, check: () => void) => Promise<T>): Promise<T> {
  const version = accessVersion();
  if (accessError()) throw Object.assign(new Error(accessError()), { status: 403 });
  // A demo state (developer only) answers here; the helper never sees its writes.
  const demo = demoAnswer(path, method ?? (body === undefined ? 'GET' : 'POST'));
  if (demo === 'hang') return new Promise<T>(() => {});
  if (demo) {
    if (demo.delay) await new Promise(r => setTimeout(r, demo.delay));
    let j: any;
    try { j = await demo.body; } catch (e: any) { noteRead(path, null); throw e; }
    noteRead(path, j);
    if (j?.code === 'AMP_SIGNED_OUT') refuseAccess('This computer is not signed in to Amp.', 'signedout');
    else if (demo.status === 401 || demo.status === 403) refuseAccess();
    if (demo.status >= 400) throw Object.assign(new Error(j?.error ?? `${demo.status}`), { status: demo.status });
    return j as T;
  }
  const started = body === undefined && !method ? early.get(path) : undefined;
  if (started) {
    early.delete(path);
    if (Date.now() - started.at < 10_000) return started.answer as Promise<T>;
  }
  const r = await fetch(`${BASE}api/${path}`, {
    signal,
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: body === undefined ? {} : { 'Content-Type': 'application/json', ...(readStream && { Accept: 'application/x-ndjson' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(e => { throw Object.assign(e, { unreachable: true }); });
  const scope = r.headers.get('X-Cue-Recovery-Scope');
  if (readStream && r.ok && r.headers.get('content-type')?.split(';')[0] === 'application/x-ndjson') {
    if (scope) acceptScope(scope);
    const check = () => {
      signal?.throwIfAborted();
      if (!scope || version !== accessVersion()) throw Object.assign(new Error(accessError() || 'Unverified discussion.'), { status: 403 });
    };
    const result = await readStream(r, check);
    check();
    return result;
  }
  const j = await r.json().catch(() => ({}));
  if (scope && (r.ok || accessScope() !== null)) acceptScope(scope);
  if (j.code === 'ACCOUNT_ACCESS_UNAVAILABLE') refuseAccess('Cue lost its connection to your Amp account.', 'connection');
  else if (j.code === 'AMP_SIGNED_OUT') refuseAccess('This computer is not signed in to Amp.', 'signedout');
  else if (r.status === 401 || r.status === 403) refuseAccess();
  if (version !== accessVersion()) throw Object.assign(new Error(accessError()), { status: 403 });
  if (!r.ok) { if (pretending()) noteRead(path, null); throw Object.assign(new Error(j.error ?? `${r.status}`), { status: r.status, code: j.code }); }
  if (pretending()) noteRead(path, j);
  return j as T;
}

export function wsUrl(path: string) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${BASE}${path}`;
}

const EMBED = new URLSearchParams(location.search).get('embedded') === '1' ? ':embedded' : '';
const protectedKey = (key: string) => /^(compose:|compose-previous:|puck:new$|shaper:text$|models:list$|sidebar:collapsed$|cue:split:|schedules:last$)/.test(key);
function storageKey(key: string) {
  const prefix = `cue:${BASE}${EMBED}:`;
  if (!protectedKey(key)) return prefix + key;
  const scope = accessScope();
  return scope ? `${prefix}scoped:v1:${JSON.stringify([scope, key])}` : null;
}

/** Authored/private payloads require verified scope. Unscoped legacy values are never imported or deleted. */
export const store = {
  scopedKeys(prefix: string): string[] {
    const scope = accessScope();
    if (!scope || sampleOn()) return [];
    const namespace = `cue:${BASE}${EMBED}:scoped:v1:`;
    const keys: string[] = [];
    try {
      for (const raw of Object.keys(localStorage)) {
        if (!raw.startsWith(namespace)) continue;
        try {
          const [owner, key] = JSON.parse(raw.slice(namespace.length));
          if (owner === scope && typeof key === 'string' && key.startsWith(prefix)) keys.push(key);
        } catch { /* Ignore malformed keys. */ }
      }
    } catch { /* Storage can be denied. */ }
    return keys;
  },
  get(key: string): string | null {
    // Sample Data shows none of the person's drafts or saved state.
    if (sampleOn() && protectedKey(key)) return null;
    const scoped = storageKey(key);
    try { return scoped ? localStorage.getItem(scoped) : null; } catch { return null; }
  },
  set(key: string, value: string | null) {
    // A demo state never changes the person's drafts, last visit or preferences.
    if (accessError() || pretending()) return;
    const scoped = storageKey(key);
    if (!scoped) return;
    try {
      if (value === null || value === '') localStorage.removeItem(scoped);
      else localStorage.setItem(scoped, value);
    } catch { /* Browser preferences are optional. Coordinator recovery reports its own storage failure. */ }
  },
  clearProtected(scope: string | null) {
    try {
      if (!scope) return;
      const prefix = `cue:${BASE}${EMBED}:`;
      const [owner, kind, helper] = JSON.parse(scope);
      const coordinatorKey = `cue:coordinator:v1:${JSON.stringify([BASE, Boolean(EMBED), helper, kind, owner])}`;
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(`${prefix}scoped:v1:`)) continue;
        try { if (JSON.parse(key.slice(`${prefix}scoped:v1:`.length))[0] === scope) localStorage.removeItem(key); } catch { /* Unattributed data is not ours to delete. */ }
      }
      localStorage.removeItem(coordinatorKey);
      sessionStorage.removeItem('cue:reload-place');
    } catch { /* Storage can be denied. In-memory/DOM isolation does not depend on it. */ }
  },
};

export function ago(iso: string | number | null | undefined) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
