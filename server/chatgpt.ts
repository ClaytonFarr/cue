import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createLocalJWKSet, errors, jwtVerify } from 'jose';
import { ChatGPTProfile, type Account, type Grant } from './chatgpt-profile.ts';
import { completed, PlanError, request } from './chatgpt-http.ts';
import { codexAvailable, CodexError, selectCodexModel, codexTurn } from './codex-agent.ts';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const registration = 'dynamic_agent_client';
const secret = () => randomBytes(32).toString('base64url');
type Connection = { client: string; id: string; controller: AbortController };
type Attempt = { account?: Account; previous?: string; verifier: string; state: string; nonce: string; redirect: string; expires: number };
const signedOut = () => Error('Sign in to ChatGPT');
const accountId = (client: string) => 'chatgpt:' + createHash('sha256').update(client).digest('base64url');

const clockTolerance = 5;
type Stage = 'signing keys' | 'signature' | 'ID token' | 'issuer' | 'audience' | 'authorized party' | 'nonce' | 'subject'
  | 'not-before time' | 'issue time' | 'expiration' | 'plan scope' | 'token type' | 'access lifetime' | 'access token'
  | 'refresh token' | 'local storage' | 'session change';

// Never carry a JOSE error (which can contain the full payload) across the sign-in boundary.
class GrantCheck extends Error {
  constructor(readonly stage: Stage) { super(stage); }
}

function identityFailure(error: unknown): GrantCheck {
  if (error instanceof errors.JWTExpired) return new GrantCheck('expiration');
  if (error instanceof errors.JWTClaimValidationFailed) {
    switch (error.claim) {
      case 'iss': return new GrantCheck('issuer');
      case 'aud': return new GrantCheck('audience');
      case 'sub': return new GrantCheck('subject');
      case 'nbf': return new GrantCheck('not-before time');
      case 'iat': return new GrantCheck('issue time');
      case 'exp': return new GrantCheck('expiration');
    }
  }
  if (error instanceof errors.JWKSNoMatchingKey || error instanceof errors.JWKSInvalid) return new GrantCheck('signing keys');
  return new GrantCheck('signature');
}

export class RejectedGrant extends Error {
  constructor(readonly stage: Stage, revoked: boolean) {
    super(`Sign-in failed at ${stage}. ` + (revoked ? 'New grant revoked.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.'));
  }
}

export class ChatGPT {
  private readonly profile: ChatGPTProfile;
  private pending?: Attempt;
  private session?: Connection;
  private generation = 0;
  private readonly transport: typeof fetch;

  constructor(directory: string, transport: typeof fetch) {
    this.transport = transport;
    this.profile = new ChatGPTProfile(directory);
  }

  get codexAvailable() { return codexAvailable(); }
  get accounts() { return this.profile.accounts.map((_, i) => `ChatGPT account ${i + 1}`); }
  get identity() {
    const index = this.active;
    if (index === null) return undefined;
    const { client, subject } = this.profile.accounts[index];
    return 'codex:' + createHash('sha256').update(JSON.stringify([client, subject])).digest('hex');
  }
  // Keep the trial's numbered labels separate: it prints them in Terminal.
  get choices() {
    return this.profile.accounts.map(({ client }, i) => {
      const grant = this.profile.read(client);
      return { id: accountId(client), name: grant?.email ?? `ChatGPT account ${i + 1}`, saved: !!grant };
    });
  }
  get activeId() {
    const s = this.session;
    return s && this.profile.read(s.client)?.id === s.id ? accountId(s.client) : null;
  }
  private account(key: number | string) {
    const accounts = this.profile.accounts;
    return typeof key === 'number' ? accounts[key] : accounts.find(a => accountId(a.client) === key);
  }
  get active() {
    const s = this.session;
    if (!s || this.profile.read(s.client)?.id !== s.id) return null;
    return this.profile.accounts.findIndex(a => a.client === s.client);
  }

  /** Selecting a saved registration is explicit. A new instance never picks an account by itself. */
  resume(key: number | string) {
    const account = this.account(key);
    const grant = account && this.profile.read(account.client);
    if (!grant) throw signedOut();
    this.generation++;
    this.pending = undefined;
    this.session?.controller.abort();
    this.session = { client: grant.client, id: grant.id, controller: new AbortController() };
    return this.accounts[this.active!];
  }

  begin(redirect: string, index?: number | string) {
    const account = index === undefined ? undefined : this.account(index);
    if ((index !== undefined && !account) || !/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(redirect)) throw Error('Invalid sign-in request');
    const previous = account && this.profile.read(account.client);
    this.generation++;
    const verifier = secret(), state = secret(), nonce = secret();
    this.pending = { account, previous: previous?.id, verifier, state, nonce, redirect, expires: Date.now() + 300_000 };
    const url = new URL('/api/accounts/authorize', issuer);
    url.search = new URLSearchParams({
      client_id: account?.client ?? registration, ext_agent_host_id: this.profile.host,
      response_type: 'code', redirect_uri: redirect, resource, state, nonce,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    if (!account) url.searchParams.set('agent_name_hint', 'Cue');
    if (previous) url.searchParams.set('id_token_hint', previous.identity);
    return url;
  }

  private async exchange(client: string, fields: Record<string, string>, previous?: Grant, nonce?: string, rotated?: (token: string) => void): Promise<Grant> {
    const response = await request(this.transport, `${issuer}/api/accounts/oauth/token`, { method: 'POST',
      body: new URLSearchParams({ ...fields, client_id: client, resource }) });
    const saved = Date.now();
    const grant = await response.json();
    if (typeof grant.refresh_token === 'string' && grant.refresh_token && grant.refresh_token !== previous?.refresh) rotated?.(grant.refresh_token);
    const scope = grant.scope ?? previous?.scope, refresh = grant.refresh_token ?? previous?.refresh;
    const identity = grant.id_token ?? previous?.identity;
    let subject = previous?.subject;
    let email = previous?.email;
    if (!previous || grant.id_token !== undefined) {
      if (typeof identity !== 'string' || !identity) throw new GrantCheck('ID token');
      let keys;
      try {
        const response = await request(this.transport, `${issuer}/.well-known/jwks.json`);
        keys = createLocalJWKSet(await response.json());
      } catch { throw new GrantCheck('signing keys'); }
      const { payload } = await jwtVerify(identity, keys, {
        algorithms: ['RS256'], issuer, audience: client, requiredClaims: ['exp', 'sub', 'iat'], clockTolerance,
      }).catch(error => { throw identityFailure(error); });
      // jwtVerify already requires client membership for either form of aud.
      const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (audiences.some(a => typeof a !== 'string' || !a)) throw new GrantCheck('audience');
      if ((audiences.length > 1 || payload.azp !== undefined) && payload.azp !== client) throw new GrantCheck('authorized party');
      if (payload.iat! > Math.floor(Date.now() / 1000) + clockTolerance) throw new GrantCheck('issue time');
      if (nonce && payload.nonce !== nonce) throw new GrantCheck('nonce');
      if (typeof payload.sub !== 'string' || !payload.sub.trim() || (previous && payload.sub !== previous.subject)) throw new GrantCheck('subject');
      subject = payload.sub;
      email = typeof payload.email === 'string' && payload.email.length <= 254 && /^[^\s\p{C}@]+@[^\s\p{C}@]+$/u.test(payload.email)
        && payload.email_verified !== false ? payload.email : undefined;
    }
    if (!subject) throw new GrantCheck('subject');
    if (typeof scope !== 'string' || !scope.split(' ').includes('chatgpt.tokens.use.direct')) throw new GrantCheck('plan scope');
    if (typeof grant.token_type !== 'string' || grant.token_type.toLowerCase() !== 'bearer') throw new GrantCheck('token type');
    if (typeof grant.access_token !== 'string' || !grant.access_token) throw new GrantCheck('access token');
    if (typeof refresh !== 'string' || !refresh) throw new GrantCheck('refresh token');
    if (!Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0) throw new GrantCheck('access lifetime');
    return { client, subject, email, id: previous?.id ?? randomUUID(), access: grant.access_token, refresh, identity, scope,
      expires: saved + grant.expires_in * 1000 };
  }

  async finish(params: URLSearchParams, signal?: AbortSignal) {
    const attempt = this.pending, generation = this.generation;
    this.pending = undefined;
    const code = params.get('code');
    const client = params.get('client_id') ?? attempt?.account?.client;
    if (!attempt || attempt.expires <= Date.now() || params.get('state') !== attempt.state) throw Error('Invalid sign-in response');
    if (params.has('error')) throw new PlanError(0, params.get('error'));
    if (!code || !client || client === registration || (attempt.account && client !== attempt.account.client)
      || ['code', 'state', 'client_id'].some(k => params.getAll(k).length > 1)) throw Error('Invalid sign-in response');
    let issued = '', grant: Grant;
    try {
      grant = await this.exchange(client, { grant_type: 'authorization_code', code, redirect_uri: attempt.redirect,
        code_verifier: attempt.verifier }, undefined, attempt.nonce, token => issued = token);
      await this.profile.update(client, async current => {
        if (signal?.aborted || generation !== this.generation || current?.id !== attempt.previous || attempt.expires <= Date.now()) throw new GrantCheck('session change');
        if (attempt.account && grant.subject !== attempt.account.subject) throw new GrantCheck('subject');
        return grant;
      });
    } catch (error) {
      if (issued) throw new RejectedGrant(error instanceof GrantCheck ? error.stage : 'local storage', await this.revoke(client, issued));
      if (error instanceof GrantCheck) throw new RejectedGrant(error.stage, false);
      throw error;
    }
    if (generation !== this.generation) throw Error('Sign-in changed');
    this.session?.controller.abort();
    this.session = { client, id: grant.id, controller: new AbortController() };
    return this.accounts[this.active!];
  }

  async disconnect(index?: number | string) {
    this.generation++;
    this.pending = undefined;
    const account = index === undefined ? undefined : this.account(index);
    const session = index === undefined ? this.session : account && this.profile.read(account.client);
    if (!session) return false;
    if (session.id === this.session?.id) {
      this.session.controller.abort();
      this.session = undefined;
    }
    let token = '';
    await this.profile.update(session.client, async current => {
      if (current?.id !== session.id) return current ?? null;
      token = current.refresh;
      return null;
    });
    return token ? this.revoke(session.client, token) : false;
  }

  private async revoke(client: string, token: string) {
    const body = new URLSearchParams({ client_id: client, token, token_type_hint: 'refresh_token' });
    try {
      const r = await request(this.transport, `${issuer}/api/accounts/oauth/revoke`, { method: 'POST', body });
      return r.status === 200 && !(await r.text());
    } catch { return false; }
  }

  private current(session: Connection) {
    const grant = this.profile.read(session.client);
    if (this.session !== session || session.id !== grant?.id) throw signedOut();
    return grant;
  }

  private async renew(session: Connection) {
    let expired: PlanError | undefined;
    let replacement = '';
    const saved = await this.profile.update(session.client, async current => {
      if (this.session !== session || current?.id !== session.id) throw signedOut();
      if (current.expires > Date.now() + 60_000) return current;
      try {
        return await this.exchange(session.client, { grant_type: 'refresh_token', refresh_token: current.refresh }, current, undefined, token => replacement = token);
      } catch (e) {
        // The old renewable token is no longer ours to retry, even if local validation failed.
        if (replacement) return null;
        if (!(e instanceof PlanError) || !e.refreshExpired) throw e;
        expired = e;
        return null;
      }
    }).catch(async error => {
      if (replacement) await this.revoke(session.client, replacement);
      throw error;
    });
    if (!saved && replacement) {
      const acknowledged = await this.revoke(session.client, replacement);
      throw Error(acknowledged ? 'Sign in again. Replacement revoked.' : 'Sign in again. Remote revocation unconfirmed.');
    }
    if (expired) throw expired;
  }

  async discuss(text: string, propose: (args: unknown) => Promise<string>, signal: AbortSignal, selected?: (model: string) => void) {
    const session = this.session;
    if (!session) throw signedOut();
    const stop = AbortSignal.any([signal, session.controller.signal, AbortSignal.timeout(300_000)]);
    stop.throwIfAborted();
    if (this.current(session).expires <= Date.now() + 60_000) await this.renew(session);
    const grant = this.current(session);
    stop.throwIfAborted();
    if (grant.expires <= Date.now()) throw signedOut();
    const catalog = await request(this.transport, `${resource}/models`, { signal: stop,
      headers: { Authorization: `Bearer ${grant.access}` } });
    const model = selectCodexModel(await catalog.json().catch(() => null));
    const fresh = this.current(session);
    if (fresh.expires <= Date.now()) throw new CodexError('expired session');
    selected?.(model);
    const result = await codexTurn({ access: fresh.access }, model, text, propose, stop);
    stop.throwIfAborted();
    this.current(session);
    return result;
  }

  /** Bind every tool round to the same account, including after an asynchronous read. */
  async turn(input: unknown[], tools: object[], handle: (name: string, args: unknown) => Promise<string>, signal?: AbortSignal) {
    const session = this.session;
    if (!session) throw signedOut();
    const stop = AbortSignal.any([session.controller.signal, AbortSignal.timeout(300_000), ...(signal ? [signal] : [])]);
    const plan = async (body?: object) => {
      stop.throwIfAborted();
      if (this.current(session).expires <= Date.now() + 60_000) await this.renew(session);
      const grant = this.current(session);
      stop.throwIfAborted();
      if (grant.expires <= Date.now()) throw signedOut();
      return request(this.transport, `${resource}/${body ? 'responses' : 'models'}`, {
        method: body ? 'POST' : 'GET', signal: stop,
        headers: { Authorization: `Bearer ${grant.access}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
      });
    };
    const catalog = await (await plan()).json();
    const model = catalog.models.find((m: { visibility: string }) => m.visibility === 'list')?.slug;
    if (!model) throw Error('No available ChatGPT model');
    const history = [...input], used = new Set<string>();
    for (;;) {
      const remaining = tools.filter((tool: any) => !used.has(tool.name));
      const response = await plan({ model, input: history, stream: true, store: false, include: ['reasoning.encrypted_content'],
        tools: remaining.length ? [{ type: 'namespace', name: 'cue', description: 'Cue', tools: remaining }] : [] });
      const output = await completed(response, stop);
      stop.throwIfAborted();
      this.current(session);
      const actions = output.filter(item => item.type !== 'reasoning');
      if (actions.length !== 1) throw Error('Unexpected ChatGPT output');
      const item = actions[0];
      if (item.type === 'message' && item.role === 'assistant' && item.content.length === 1 && item.content[0].type === 'output_text'
        && typeof item.content[0].text === 'string') return { model: model as string, text: item.content[0].text as string };
      if (item.type !== 'function_call' || item.namespace !== 'cue' || !item.call_id || !remaining.some((t: any) => t.name === item.name)) throw Error('Unexpected ChatGPT tool');
      used.add(item.name);
      const result = await handle(item.name, JSON.parse(item.arguments));
      history.push(...output, { type: 'function_call_output', call_id: item.call_id, output: result });
    }
  }

  async prove() {
    let label: string | undefined;
    const result = await this.turn([{ role: 'user', content: 'Call cue.lookup once for item pine. Return only its label, exactly as given.' }], [{
      type: 'function', name: 'lookup', description: 'Find the test label.', strict: true,
      parameters: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'], additionalProperties: false },
    }], async (_, args) => {
      if (JSON.stringify(args) !== '{"item":"pine"}') throw Error('Unexpected lookup');
      return label = randomUUID();
    });
    if (!label || result.text !== label) throw Error('Lookup result not confirmed');
    return result.model;
  }
}
