import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { login } from './chatgpt-login.ts';
import { chatgptStream, PlanLimit, UnsafeOutput } from './chatgpt-stream.ts';
import { modelRoles, type ModelJob } from './model-jobs.ts';

type Role = ModelJob | 'agent';
type Session = Awaited<ReturnType<typeof login>>;
type Registration = Pick<Session, 'client' | 'subject'>;
type State = {
  host: string; registration?: Registration; session?: Session; background: boolean;
  paused?: 'limit' | 'unsafe' | 'renew' | 'revocation';
};
type IO = {
  check(): void;
  open(url: string): Promise<void>;
  selected(role: Role): string | null;
  personal(registration: Registration): boolean;
  request?: typeof fetch;
  signIn?: typeof login;
};
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const conflict = () => Object.assign(Error('Connection changed. Reopen Settings.'), { status: 409 });

/** One registration per private Cue scope. Never serialize credentials to the UI. */
export function chatGPT(directory: string, io: IO) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'chatgpt.sqlite');
  const db = new Database(file);
  chmodSync(file, 0o600);
  db.pragma('secure_delete = ON');
  db.exec('CREATE TABLE IF NOT EXISTS connection (id INTEGER PRIMARY KEY, version TEXT, data TEXT)');
  db.prepare('INSERT OR IGNORE INTO connection VALUES (1, ?, ?)').run(randomUUID(), JSON.stringify({ host: `urn:uuid:${randomUUID()}`, background: false }));
  const request = io.request ?? fetch;
  let lifetime = new AbortController(), busy = false, closed = false;
  let renewal: Promise<void> | undefined;
  function read() {
    if (closed) throw conflict();
    io.check();
    const { version, data } = db.prepare('SELECT version, data FROM connection WHERE id=1').get() as { version: string; data: string };
    return { version, state: JSON.parse(data) as State };
  }
  function write(version: string, state: State) {
    io.check();
    const next = randomUUID();
    if (closed || !db.prepare('UPDATE connection SET version=?, data=? WHERE version=?').run(next, JSON.stringify(state), version).changes) throw conflict();
    return next;
  }
  function status() {
    const { version, state } = read();
    return { version, connected: !!state.session, background: state.background, paused: state.paused,
      personal: !!state.registration && io.personal(state.registration), busy };
  }
  function interrupt() { lifetime.abort(); lifetime = new AbortController(); }
  async function update(body: unknown) {
    const { version, state } = read();
    if (!body || typeof body !== 'object' || !('action' in body) || !('version' in body) || Object.keys(body).length !== 2 ||
        body.version !== version || busy) throw conflict();
    const { action } = body;
    if (action === 'connect' || action === 'allow') {
      if (!(action === 'connect' && io.selected('agent')) && !modelRoles.some(role => io.selected(role)))
        throw Object.assign(Error('No qualified ChatGPT model is available.'), { status: 409 });
    }
    if (action === 'allow' || action === 'deny') {
      if (!state.session || (action === 'allow' && (state.paused || !io.personal(state.session)))) throw conflict();
      interrupt();
      write(version, { ...state, background: action === 'allow' });
      return status();
    }
    if (action !== 'connect' && action !== 'disconnect') throw conflict();
    if (action === 'connect' && state.session || action === 'disconnect' && !state.session) throw conflict();
    busy = true;
    interrupt();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(action === 'connect' ? 180000 : 15000)]);
    try {
      if (action === 'connect') {
        const session = await (io.signIn ?? login)(state.host, state.registration, signal, io.open, request);
        signal.throwIfAborted();
        const { client, subject } = session;
        write(version, { host: state.host, registration: { client, subject }, session, background: false });
      } else {
        const session = state.session!;
        const cleared = { host: state.host, registration: state.registration, background: false };
        // A quit during revocation must leave no usable local credentials.
        const pending = write(version, { ...cleared, paused: 'revocation' });
        let revoked = false;
        try {
          const discovery = await request(`${issuer}/.well-known/openid-configuration`, { signal, redirect: 'error' });
          const config = await discovery.json();
          if (discovery.ok && config.issuer === issuer && new URL(config.revocation_endpoint).origin === issuer) {
            const body = new URLSearchParams({ client_id: session.client, token: session.refresh, token_type_hint: 'refresh_token' });
            const response = await request(config.revocation_endpoint, { method: 'POST', body, signal, redirect: 'error' });
            revoked = response.status === 200 && !(await response.text());
          }
        } catch { /* Keep the warning until the user checks ChatGPT Settings. */ }
        if (revoked) write(pending, cleared);
      }
    } catch {
      throw Object.assign(Error('Could not confirm the ChatGPT connection change.'), { status: 409 });
    } finally { busy = false; }
    return status();
  }
  function authorized(role: Role) {
    const { state } = read();
    const available = !state.paused || (state.paused === 'renew' && !!renewal);
    return !busy && !!state.session && available && io.personal(state.session) && !!io.selected(role) && (role === 'agent' || state.background);
  }
  async function refresh(version: string, state: State) {
    const session = state.session!;
    // Claim rotation before sending. A crash or ambiguous response must not reuse the old refresh token.
    const pending = write(version, { ...state, paused: 'renew' });
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: session.client, refresh_token: session.refresh, resource });
    const response = await request(`${issuer}/api/accounts/oauth/token`, { method: 'POST', body, signal, redirect: 'error' });
    const value = await response.json();
    signal.throwIfAborted();
    if (!response.ok || typeof value.access_token !== 'string' || !value.access_token || typeof value.refresh_token !== 'string' ||
        !value.refresh_token || value.refresh_token === session.refresh || !Number.isSafeInteger(value.expires_in) || value.expires_in <= 0 ||
        value.token_type?.toLowerCase() !== 'bearer' || !['chatgpt.tokens.use.direct', 'resource.invoke', 'offline_access'].every(s => value.scope?.split(' ').includes(s))) throw conflict();
    write(pending, { ...state, session: { ...session, access: value.access_token, refresh: value.refresh_token, expires: Date.now() + value.expires_in * 1000 } });
  }
  async function* stream(role: Role, prompt: string, cancel = new AbortController().signal) {
    const signal = AbortSignal.any([cancel, lifetime.signal, AbortSignal.timeout(180000)]);
    signal.throwIfAborted();
    const model = io.selected(role);
    if (!model || !authorized(role)) throw conflict();
    const current = read();
    if (renewal || current.state.session!.expires <= Date.now() + 30000) {
      renewal ??= refresh(current.version, current.state).finally(() => { renewal = undefined; });
      await renewal;
    }
    const { state, version } = read();
    function verify() {
      signal.throwIfAborted();
      if (read().version !== version || !authorized(role) || io.selected(role) !== model) throw conflict();
    }
    verify();
    const token = state.session!.access;
    const catalog = await request(`${resource}/models`, { signal, redirect: 'error', headers: { Authorization: `Bearer ${token}` } });
    if (!catalog.ok || !(await catalog.json()).models.some((m: {visibility: string; slug: string}) => m.visibility === 'list' && m.slug === model)) throw conflict();
    verify();
    try {
      for await (const delta of chatgptStream(request, token, model, prompt, signal)) { verify(); yield delta; }
      verify();
    } catch (error) {
      if (error instanceof PlanLimit || error instanceof UnsafeOutput) {
        write(version, { ...state, paused: error instanceof PlanLimit ? 'limit' : 'unsafe' });
        interrupt();
      }
      throw error;
    }
  }
  const agent = { toolsOff: true as const, get model() { return io.selected('agent') ?? ''; },
    authorized: () => authorized('agent'), stream: (prompt: string, signal: AbortSignal) => stream('agent', prompt, signal) };
  function job(role: ModelJob) {
    // Empty model is never eligible, but a stop applies across all roles.
    const model = io.selected(role) ?? '';
    return { model, toolsOff: true as const,
      get stop() {
        const { paused } = read().state;
        return paused === 'limit' || paused === 'unsafe' ? paused : null;
      },
      authorized: (task: ModelJob) => task === role && model === io.selected(role) && authorized(role),
      async call(task: ModelJob, prompt: string, _tools: readonly [], signal?: AbortSignal) {
        if (task !== role || io.selected(role) !== model) throw conflict();
        try {
          let text = '';
          for await (const delta of stream(role, prompt, signal)) text += delta;
          return { text, toolCalls: [] };
        } catch (error) {
          if (error instanceof PlanLimit) return { limited: true as const, outputStarted: error.outputStarted, toolCalls: [] };
          if (error instanceof UnsafeOutput) return { text: '', toolCalls: ['unverified'] };
          throw error;
        }
      } };
  }
  return { status, update, agent, job, close() { if (!closed) { closed = true; interrupt(); db.close(); } } };
}
export type Connection = ReturnType<ReturnType<typeof chatGPT>['status']>;
