import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { ChatGPT } from '../server/chatgpt.ts';
import { login } from '../server/chatgpt-login.ts';

const keys = await generateKeyPair('RS256');
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const client = 'oaiapp_trial';
function setup(t: import('node:test').TestContext) {
  const root = fs.mkdtempSync('.amp/in/orb-backup/chatgpt-');
  t.after(() => fs.rmSync(root, { recursive: true }));
  const requests: string[] = [];
  const issued = randomUUID();
  let params: URLSearchParams;
  const controls = { nonce: '', subject: 'one', scope, audience: client, issuer, revoked: true, badSignature: false, incomplete: false, item: 'pine' };
  const transport: typeof fetch = async (url, options) => {
    requests.push(String(url));
    assert.equal(options?.redirect, 'error');
    if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys: [{ ...await exportJWK(keys.publicKey), kid: 'test' }] });
    if (url === issuer + '/api/accounts/oauth/token') {
      const form = new URLSearchParams(String(options?.body));
      assert.equal(form.get('client_id'), client);
      assert.equal(form.get('resource'), resource);
      assert.equal(form.get('redirect_uri'), params.get('redirect_uri'));
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), params.get('code_challenge'));
      const jwt = await new SignJWT({ nonce: controls.nonce || params.get('nonce') })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setSubject(controls.subject).setAudience(controls.audience)
        .setIssuer(controls.issuer).setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
      return Response.json({ id_token: controls.badSignature ? jwt + 'x' : jwt, scope: controls.scope,
        access_token: issued, refresh_token: 'renew', token_type: 'Bearer', expires_in: 3600 });
    }
    if (url === issuer + '/api/accounts/oauth/revoke') {
      const form = new URLSearchParams(String(options?.body));
      assert.equal(form.get('token'), 'renew');
      assert.equal(form.get('client_id'), client);
      return new Response(null, { status: controls.revoked ? 200 : 400 });
    }
    assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${issued}`);
    if (url === resource + '/models') return Response.json({models: [{slug:'hidden'}, {visibility:'list', slug:'eligible'}]});
    assert.equal(url, resource + '/responses');
    const body = JSON.parse(String(options?.body));
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.model, 'eligible');
    const first = body.input.length === 1;
    if (first) assert.equal(body.tools[0].type, 'namespace');
    const output = first ? [{type:'function_call', namespace:'cue', name:'lookup', call_id:'1', arguments:JSON.stringify({item:controls.item})}]
      : [{type:'message', role:'assistant', content:[{type:'output_text',text:body.input.at(-1).output}]}];
    return new Response(controls.incomplete ? 'data: [DONE]\n\n' : `event: response.completed\r\ndata: ${JSON.stringify({type:'response.completed',response:{status:'completed',output}})}\r\n\r\n`);
  };
  const profile = (name: string) => new ChatGPT(`${root}/${name}`, transport);
  const a = profile('a'), b = profile('b');
  function begin(account?: number) {
    const url = a.begin('http://127.0.0.1:15455/auth/callback', account);
    assert.equal(url.origin + url.pathname, issuer + '/api/accounts/authorize');
    params = url.searchParams;
    assert.equal(params.get('agent_name_hint'), account === undefined ? 'Cue' : null);
    assert.equal(params.get('client_id'), account === undefined ? 'dynamic_agent_client' : client);
    assert.equal(params.get('code_challenge_method'), 'S256');
    assert.equal(params.get('scope'), scope);
    return new URLSearchParams({state:params.get('state')!, code:'temporary', client_id:client});
  }
  return { a, b, begin, profile, requests, controls, root, issued, authorize(url: URL) { params = url.searchParams; } };
}

test('browser handoff uses one local redirect, ignores unrelated callbacks and closes', async t => {
  const { a, authorize, requests } = setup(t);
  let entry = '';
  const active = await login(a, async url => {
    entry = url;
    const redirect = await fetch(url, { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal((await fetch(url, {redirect:'manual'})).status, 404);
    const auth = new URL(redirect.headers.get('location')!);
    assert.equal(auth.origin, issuer);
    authorize(auth);
    const callback = new URL(auth.searchParams.get('redirect_uri')!);
    assert.equal(callback.origin, new URL(entry).origin);
    callback.search = new URLSearchParams({state:'bad',code:'temporary',client_id:client}).toString();
    assert.equal((await fetch(callback)).status, 400);
    assert.equal(requests.length, 0);
    callback.searchParams.set('state', auth.searchParams.get('state')!);
    const done = await fetch(callback);
    assert.equal(done.status, 200);
    assert.equal((await done.text()).includes('temporary'), false);
  });
  assert.equal(active, 'ChatGPT account 1');
  await assert.rejects(fetch(entry));
  assert.equal(await a.disconnect(), true);
});

test('signed grant, inert lookup, local isolation, disconnect and restart', async t => {
  const { a, b, begin, profile, requests, root, issued } = setup(t);
  await assert.rejects(a.prove(), /sign in/i);
  assert.equal(requests.length, 0);
  const callback = begin();
  await a.finish(callback);
  await assert.rejects(a.finish(callback));
  await assert.rejects(b.prove(), /sign in/i);
  assert.equal(requests.length, 2);
  await a.prove();
  assert.equal(requests.length, 5);
  assert.equal(await a.disconnect(), true);
  assert.equal(requests.length, 6);
  for (const copy of [a, b, profile('a'), profile('b')]) await assert.rejects(copy.prove(), /sign in/i);
  assert.equal(requests.length, 6);
  assert.equal(fs.readFileSync(`${root}/a/registrations.json`, 'utf8').includes(issued), false);
  assert.equal(fs.statSync(`${root}/a/registrations.json`).mode & 0o777, 0o600);
});

test('reject unrelated callbacks before transport and invalid identity or scope before inference', async t => {
  const { a, begin, requests, controls } = setup(t);
  for (const patch of [{state:'wrong'}, {client_id:''}, {client_id:'dynamic_agent_client'}, {error:'access_denied'}]) {
    const callback = begin();
    for (const [k,v] of Object.entries(patch)) callback.set(k, v);
    await assert.rejects(a.finish(callback));
  }
  assert.equal(requests.length, 0);
  const original = {...controls};
  for (const patch of [{issuer:'other'}, {audience:'other'}, {scope:'openid'}, {nonce:'wrong'}, {badSignature:true}]) {
    Object.assign(controls, original, patch);
    await assert.rejects(a.finish(begin()));
    await assert.rejects(a.prove(), /sign in/i);
  }
  assert.ok(!requests.some(r => r.startsWith(resource)));
});

test('wrong tool input, truncated stream, failed revocation and changed identity cannot pass', async t => {
  const { a, begin, controls, requests } = setup(t);
  await a.finish(begin());
  controls.item = 'cedar';
  await assert.rejects(a.prove());
  assert.equal(requests.filter(r => r.endsWith('/responses')).length, 1);
  controls.incomplete = true;
  await assert.rejects(a.prove());
  controls.revoked = false;
  assert.equal(await a.disconnect(), false);
  controls.subject = 'two';
  await assert.rejects(a.finish(begin(0)));
  await assert.rejects(a.prove(), /sign in/i);
});
