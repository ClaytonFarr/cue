import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createLocalJWKSet, jwtVerify } from 'jose';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const registration = 'dynamic_agent_client';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

function random() {
  return randomBytes(32).toString('base64url');
}

async function authorize(host: string, issued: string | undefined, signal: AbortSignal, open: (url: string) => Promise<void>) {
  signal.throwIfAborted();
  const state = random();
  const nonce = random();
  const verifier = random();
  const server = createServer();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Cannot listen for ChatGPT sign-in.');
    const authority = `127.0.0.1:${address.port}`;
    const redirect = `http://${authority}/auth/callback`;
    const params = new URLSearchParams({
      client_id: issued ?? registration, ext_agent_host_id: host, response_type: 'code',
      redirect_uri: redirect, scope, resource, state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    if (!issued) params.set('agent_name_hint', 'Cue');

    server.on('request', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Connection', 'close');
      if (req.method !== 'GET' || req.headers.host !== authority || !req.url?.startsWith('/auth/callback?')) {
        res.writeHead(404).end();
        return;
      }
      const query = new URL(req.url, redirect).searchParams;
      if (query.getAll('state').length !== 1 || query.get('state') !== state) {
        res.writeHead(400).end('Invalid sign-in state.');
        return;
      }
      res.end('Return to Cue to check your ChatGPT sign-in. You can close this tab.');
      server.emit('callback', query);
    });
    const callback = once(server, 'callback', { signal }) as Promise<[URLSearchParams]>;
    const [[query]] = await Promise.all([
      callback, Promise.resolve().then(() => open(`${issuer}/api/accounts/authorize?${params}`)),
    ]);
    if (query.has('error')) throw new Error('ChatGPT sign-in was declined or failed.');
    const client = query.get('client_id') ?? issued;
    if (!client?.trim() || client === registration || (issued && client !== issued) || query.getAll('client_id').length > 1) {
      throw new Error('Missing or mismatched ChatGPT client ID.');
    }
    const code = query.get('code');
    if (!code?.trim() || query.getAll('code').length !== 1) throw new Error('Missing or ambiguous ChatGPT authorization code.');
    return { client, nonce, code, verifier, redirect };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function login(
  host: string, prior: { client: string; subject: string } | undefined, signal: AbortSignal,
  open: (url: string) => Promise<void>, request: typeof fetch,
): Promise<{ client: string; subject: string; access: string; refresh: string; expires: number }> {
  const attempt = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
  let issued = prior?.client;
  for (let retry = 0; ; retry++) {
    const { client, nonce, code, verifier, redirect } = await authorize(host, issued, attempt, open);
    const response = await request(`${issuer}/api/accounts/oauth/token`, {
      method: 'POST', redirect: 'error', signal: attempt,
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier,
        redirect_uri: redirect, resource,
      }),
    });
    const tokens = await response.json().catch(() => null);
    if (!response.ok || tokens?.error) {
      // A spent code cannot be replayed. Start over once with the newly issued registration.
      if (!retry && tokens?.error === 'invalid_grant') {
        issued = client;
        continue;
      }
      throw new Error('ChatGPT authorization code exchange failed.');
    }
    if (typeof tokens?.scope !== 'string' || !['openid', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'].every(s => tokens.scope.split(' ').includes(s))) {
      throw new Error('ChatGPT plan usage was not granted.');
    }
    const { access_token: access, refresh_token: refresh, expires_in: seconds, id_token: id } = tokens;
    if (![access, refresh, id].every(value => typeof value === 'string' && value.trim()) ||
        !Number.isSafeInteger(seconds) || seconds <= 0 || !/^bearer$/i.test(tokens.token_type)) {
      throw new Error('Incomplete ChatGPT credentials.');
    }
    const expires = Date.now() + seconds * 1000;
    const keys = await request(`${issuer}/.well-known/jwks.json`, { redirect: 'error', signal: attempt });
    if (!keys.ok) throw new Error('Cannot retrieve ChatGPT signing keys.');
    const { payload } = await jwtVerify(id, createLocalJWKSet(await keys.json()), {
      issuer, audience: client, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'],
    }).catch(() => { throw new Error('Cannot verify ChatGPT ID token.'); });
    if (payload.nonce !== nonce || typeof payload.sub !== 'string' || !payload.sub.trim() ||
        ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== client)) {
      throw new Error('Invalid ChatGPT identity claims.');
    }
    if (prior && prior.subject !== payload.sub) throw new Error('Sign in with the original ChatGPT account.');
    attempt.throwIfAborted();
    return { client, subject: payload.sub, access, refresh, expires };
  }
}
