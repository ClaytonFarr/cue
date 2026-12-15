import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createLocalJWKSet, jwtVerify } from 'jose';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const registration = 'dynamic_agent_client';
const secret = () => randomBytes(32).toString('base64url');
type Account = { client: string; subject: string };
type Connection = { client: string; access: string; refresh: string; expires: number; controller: AbortController };
type Attempt = { account?: Account; verifier: string; state: string; nonce: string; redirect: string; expires: number };

/** Single local sign-in session. Only registration metadata survives disconnect or process exit. */
export class ChatGPT {
  private readonly file: string;
  private readonly registrations: { host: string; accounts: Account[] };
  private pending?: Attempt;
  private session?: Connection;
  private generation = 0;
  private readonly transport: typeof fetch;

  constructor(directory: string, transport = fetch) {
    this.transport = transport;
    this.file = path.join(directory, 'registrations.json');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.file)) {
      fs.writeFileSync(this.file, JSON.stringify({ host: `urn:uuid:${randomUUID()}`, accounts: [] }), { flag: 'wx', mode: 0o600 });
    }
    this.registrations = JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  get accounts() { return this.registrations.accounts.map((_, i) => `ChatGPT account ${i + 1}`); }

  begin(redirect: string, index?: number) {
    const account = index === undefined ? undefined : this.registrations.accounts[index];
    if (this.session || (index !== undefined && !account) || !/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(redirect)) throw Error('Invalid sign-in request');
    this.generation++;
    const verifier = secret(), state = secret(), nonce = secret();
    this.pending = { account, verifier, state, nonce, redirect, expires: Date.now() + 300_000 };
    const url = new URL('/api/accounts/authorize', issuer);
    url.search = new URLSearchParams({
      client_id: account?.client ?? registration, ext_agent_host_id: this.registrations.host,
      response_type: 'code', redirect_uri: redirect, resource, state, nonce,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    if (!account) url.searchParams.set('agent_name_hint', 'Cue');
    return url;
  }

  private async request(url: string, options: RequestInit = {}) {
    const timeout = AbortSignal.timeout(30_000);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    const response = await this.transport(url, { ...options, signal, redirect: 'error' });
    if (!response.ok) throw Error(`ChatGPT request failed (${response.status})`);
    return response;
  }

  async finish(params: URLSearchParams) {
    const attempt = this.pending, generation = this.generation;
    this.pending = undefined;
    const code = params.get('code');
    const client = params.get('client_id') ?? attempt?.account?.client;
    if (!attempt || attempt.expires <= Date.now() || params.get('state') !== attempt.state || params.has('error')
      || !code || !client || client === registration || (attempt.account && client !== attempt.account.client)
      || ['code', 'state', 'client_id'].some(k => params.getAll(k).length > 1)) throw Error('Invalid sign-in response');
    const response = await this.request(`${issuer}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: client, code, resource, redirect_uri: attempt.redirect, code_verifier: attempt.verifier,
    }) });
    const grant = await response.json();
    const keys = await this.request(`${issuer}/.well-known/jwks.json`);
    const { payload } = await jwtVerify(grant.id_token, createLocalJWKSet(await keys.json()), {
      algorithms: ['RS256'], issuer, audience: client, requiredClaims: ['exp', 'sub', 'nonce', 'iat'],
    });
    const known = this.registrations.accounts.find(a => a.client === client);
    if (generation !== this.generation || !payload.sub || payload.nonce !== attempt.nonce || payload.aud !== client
      || (known && known.subject !== payload.sub) || !grant.scope?.split(' ').includes('chatgpt.tokens.use.direct')
      || grant.token_type?.toLowerCase() !== 'bearer' || !grant.access_token || !grant.refresh_token
      || !Number.isFinite(grant.expires_in) || grant.expires_in <= 0) throw Error('ChatGPT plan access not confirmed');
    if (!known) {
      const temp = `${this.file}.${randomUUID()}`;
      const account = { client, subject: payload.sub };
      fs.writeFileSync(temp, JSON.stringify({ host: this.registrations.host, accounts: [...this.registrations.accounts, account] }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
      this.registrations.accounts.push(account);
    }
    this.session = { client, access: grant.access_token, refresh: grant.refresh_token,
      expires: Date.now() + grant.expires_in * 1000, controller: new AbortController() };
    return this.accounts[this.registrations.accounts.findIndex(a => a.client === client)];
  }

  async disconnect() {
    this.generation++;
    this.pending = undefined;
    const session = this.session;
    this.session = undefined;
    if (!session) return false;
    session.controller.abort();
    const body = new URLSearchParams({ client_id: session.client, token: session.refresh, token_type_hint: 'refresh_token' });
    try {
      const r = await this.request(`${issuer}/api/accounts/oauth/revoke`, { method: 'POST', body });
      return r.status === 200 && !(await r.text());
    } catch { return false; }
  }

  private async plan(session: Connection, endpoint: 'models' | 'responses', body?: object) {
    if (session !== this.session || Date.now() >= session.expires) throw Error('Sign in to ChatGPT');
    return this.request(`${resource}/${endpoint}`, {
      method: body ? 'POST' : 'GET', signal: session.controller.signal,
      headers: { Authorization: `Bearer ${session.access}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  /** A text delta or a closed socket is not a completed turn. */
  private async respond(session: Connection, model: string, input: unknown[], tools: unknown[]) {
    const r = await this.plan(session, 'responses', { model, input, tools, stream: true, store: false });
    const lines = (await r.text()).split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue;
      const event = JSON.parse(line.slice(5));
      if (event.type === 'response.completed' && event.response.status === 'completed' && this.session === session) {
        return event.response.output.filter((item: { type: string }) => item.type !== 'reasoning');
      }
      if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) break;
    }
    throw Error('ChatGPT did not complete the request');
  }

  /** The signed trial exposes one inert function, never Cue's actual tools or account data. */
  async prove() {
    const session = this.session;
    if (!session) throw Error('Sign in to ChatGPT');
    const catalog = await (await this.plan(session, 'models')).json();
    const model = catalog.models.find((m: { visibility: string }) => m.visibility === 'list')?.slug;
    if (!model) throw Error('No available ChatGPT model');
    const input = [{ role: 'user', content: 'Call cue.lookup once for item pine. Return only its label, exactly as given.' }];
    const tools = [{ type: 'namespace', name: 'cue', description: 'Synthetic test', tools: [{
      type: 'function', name: 'lookup', description: 'Find the test label.', strict: true,
      parameters: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'], additionalProperties: false },
    }] }];
    const calls = await this.respond(session, model, input, tools);
    const call = calls[0];
    if (calls.length !== 1 || call.type !== 'function_call' || call.namespace !== 'cue' || call.name !== 'lookup'
      || !call.call_id || JSON.stringify(JSON.parse(call.arguments)) !== '{"item":"pine"}') throw Error('Unexpected lookup');
    const label = randomUUID();
    const result = { type: 'function_call_output', call_id: call.call_id, output: label };
    const reply = await this.respond(session, model, [...input, call, result], []);
    const message = reply[0];
    if (reply.length !== 1 || message.type !== 'message' || message.role !== 'assistant' || message.content.length !== 1
      || message.content[0].type !== 'output_text' || message.content[0].text !== label) throw Error('Lookup result not confirmed');
    return model as string;
  }
}
