/** Offline only: real loopback callbacks, in-memory signing keys and fake provider responses. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { login } from '../server/chatgpt-login.ts';

const issuer = 'https://auth.openai.com';
const client = 'oaiapp_fixture';
const subject = 'fixture-account';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = [{ ...await exportJWK(publicKey), kid: 'fixture' }];

async function run(options: {
  returning?: boolean; callback?: string; denied?: boolean; retry?: boolean;
  claims?: JWTPayload; granted?: string; badSignature?: boolean;
} = {}) {
  let auth: URLSearchParams;
  let exchanges = 0;
  const open = async (url: string) => {
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, `${issuer}/api/accounts/authorize`);
    if (exchanges) {
      assert.equal(exchanges, 1);
      for (const k of ['nonce', 'state', 'code_challenge']) assert.notEqual(auth.get(k), target.searchParams.get(k));
    }
    auth = target.searchParams;
    const registered = options.returning || exchanges > 0;
    assert.equal(auth.get('client_id'), registered ? client : 'dynamic_agent_client');
    assert.equal(auth.get('agent_name_hint'), registered ? null : 'Cue');
    assert.equal(auth.get('ext_agent_host_id'), 'urn:uuid:fixture');
    assert.equal(auth.get('resource'), 'https://api.openai.com/v1');
    assert.equal(auth.get('scope'), scope);
    assert.equal(auth.get('response_type'), 'code');
    assert.equal(auth.get('code_challenge_method'), 'S256');
    assert.ok(auth.get('nonce') && auth.get('state'));
    const redirect = auth.get('redirect_uri')!;
    assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    assert.equal((await fetch(`${redirect}?state=wrong&code=bad`)).status, 400);
    const query = new URLSearchParams({ state: auth.get('state')!, code: `code-${exchanges}`, scope });
    const returned = options.callback ?? (registered ? '' : client);
    if (returned) query.set('client_id', returned);
    if (options.denied) query.set('error', 'access_denied');
    assert.equal((await fetch(`${redirect}?${query}`)).status, 200);
  };
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, 'error');
    if (url === `${issuer}/.well-known/jwks.json`) return Response.json({ keys });
    assert.equal(url, `${issuer}/api/accounts/oauth/token`);
    assert.equal(init.method, 'POST');
    assert.ok(init.body instanceof URLSearchParams);
    const verifier = init.body.get('code_verifier')!;
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), auth.get('code_challenge'));
    assert.deepEqual(Object.fromEntries(init.body), {
      code: `code-${exchanges}`, client_id: client, code_verifier: verifier, grant_type: 'authorization_code',
      redirect_uri: auth.get('redirect_uri'), resource: auth.get('resource'),
    });
    exchanges++;
    if (options.retry && exchanges === 1) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    const id = await new SignJWT({
      iss: issuer, aud: [client], sub: subject, nonce: auth.get('nonce'), iat: now, exp: now + 120, ...options.claims,
    }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).sign(privateKey);
    return Response.json({
      access_token: 'access', refresh_token: 'refresh', expires_in: 3600, token_type: 'Bearer',
      id_token: options.badSignature ? `${id}AA` : id, scope: options.granted ?? scope,
    });
  };
  return login('urn:uuid:fixture', options.returning ? { client, subject } : undefined, AbortSignal.timeout(5000), open, request);
}

test('register, reauthorize without callback client ID, and recover from invalid_grant', async () => {
  const start = Date.now();
  for (const options of [{}, { returning: true }, { retry: true }]) {
    const { expires, ...credentials } = await run(options);
    assert.deepEqual(credentials, { client, subject, access: 'access', refresh: 'refresh' });
    assert.ok(expires >= start + 3600000 && expires <= Date.now() + 3600000);
  }
});

test('reject a correctly signed identity for another returning account', async () => {
  await assert.rejects(run({ returning: true, claims: { sub: 'another-account' } }), /original ChatGPT account/);
});

test('reject denied, incomplete and swapped registrations and trust only the token grant', async () => {
  await assert.rejects(run({ denied: true }), /declined/);
  await assert.rejects(run({ callback: '' }), /client ID/);
  await assert.rejects(run({ callback: 'dynamic_agent_client' }), /client ID/);
  await assert.rejects(run({ returning: true, callback: 'other' }), /client ID/);
  await assert.rejects(run({ granted: 'openid chatgpt.tokens.use.direct.other' }), /not granted/);
});

test('check the signed ID token against the provider keys and this transaction', async () => {
  await assert.rejects(run({ badSignature: true }), /verify/);
  for (const claims of [{ iss: 'wrong' }, { aud: 'wrong' }, { exp: 1 }, { exp: undefined }]) {
    await assert.rejects(run({ claims }), /verify/);
  }
  await assert.rejects(run({ claims: { nonce: 'wrong' } }), /identity claims/);
});

test('cancellation closes the isolated listener without exchanging a code', async () => {
  const controller = new AbortController();
  let redirect = '';
  await assert.rejects(login('host', undefined, controller.signal, async url => {
    redirect = new URL(url).searchParams.get('redirect_uri')!;
    controller.abort();
  }, async () => assert.fail('unexpected request')), { name: 'AbortError' });
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:/);
  await assert.rejects(fetch(redirect), /fetch failed/);
});
