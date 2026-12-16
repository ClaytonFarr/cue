import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { get } from 'node:http';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import { ChatGPT } from '../server/chatgpt.ts';
import { login } from '../server/chatgpt-login.ts';
import { PlanError, completed, request } from '../server/chatgpt-http.ts';

const keys = await generateKeyPair('RS256');
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const client = 'oaiapp_trial';
function setup(t: import('node:test').TestContext) {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const root = fs.mkdtempSync('.amp/in/orb-backup/chatgpt-');
  t.after(() => fs.rmSync(root, { recursive: true }));
  const requests: string[] = [];
  const issued = randomUUID();
  let params: URLSearchParams;
  const controls = { nonce: '', subject: 'one', email: 'one@example.org', scope, audience: client as string | string[], azp: undefined as string | undefined,
    nbf: 0, skew: 0, lifetime: 300, tokenType: 'Bearer', jwksFailure: false, issuer, revoked: true, badSignature: false, incomplete: false, item: 'pine',
    expires: 3600, extra: false, failure: '', refreshError: '', revoke: [] as number[], nonempty: false, rotated: false };
  const transport: typeof fetch = async (url, options) => {
    requests.push(String(url));
    assert.equal(options?.redirect, 'error');
    if (url === issuer + '/.well-known/jwks.json') {
      if (controls.jwksFailure) throw Error(issued);
      return Response.json({ keys: [{ ...await exportJWK(keys.publicKey), kid: 'test' }] });
    }
    if (url === issuer + '/api/accounts/oauth/token') {
      const form = new URLSearchParams(String(options?.body));
      assert.equal(form.get('client_id'), client);
      assert.equal(form.get('resource'), resource);
      if (form.get('grant_type') === 'refresh_token') {
        assert.equal(form.has('scope'), false);
        assert.equal(form.get('refresh_token'), 'renew');
        if (controls.refreshError) return Response.json({error:controls.refreshError}, {status:400});
        controls.rotated = true;
        return Response.json({ access_token: 'new', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 3600 });
      }
      assert.equal(form.get('redirect_uri'), params.get('redirect_uri'));
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), params.get('code_challenge'));
      const now = Math.floor(Date.now() / 1000);
      // Sign even malformed claims so the verifier, not the fixture producer, rejects them.
      const claims = { nonce: controls.nonce || params.get('nonce'), azp: controls.azp, nbf: controls.nbf, email: controls.email,
        sub: controls.subject, aud: controls.audience, iss: controls.issuer, iat: now + controls.skew, exp: now + controls.lifetime };
      const jwt = await new CompactSign(Buffer.from(JSON.stringify(claims)))
        .setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(keys.privateKey);
      return Response.json({ id_token: controls.badSignature ? jwt + 'x' : jwt, scope: controls.scope,
        access_token: issued, refresh_token: 'renew', token_type: controls.tokenType, expires_in: controls.expires });
    }
    if (url === issuer + '/api/accounts/oauth/revoke') {
      const form = new URLSearchParams(String(options?.body));
      assert.equal(form.get('token'), controls.rotated ? 'rotated' : 'renew');
      assert.equal(form.get('client_id'), client);
      const status = controls.revoke.shift() ?? (controls.revoked ? 200 : 400);
      if (!status) throw Error(issued);
      return new Response(controls.nonempty ? 'no' : null, { status });
    }
    assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${controls.rotated ? 'new' : issued}`);
    if (url === resource + '/models') return Response.json({models: [{slug:'hidden'}, {visibility:'list', slug:'eligible'}]});
    assert.equal(url, resource + '/responses');
    const body = JSON.parse(String(options?.body));
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.model, 'eligible');
    const first = body.input.length === 1;
    if (first) assert.equal(body.tools[0].type, 'namespace');
    const output: object[] = first ? [{type:'function_call', namespace:'cue', name:'lookup', call_id:'1', arguments:JSON.stringify({item:controls.item})}]
      : [{type:'message', role:'assistant', content:[{type:'output_text',text:body.input.at(-1).output}]}];
    if (controls.extra) output.push(output[0]);
    const prefix = controls.failure ? `data: ${JSON.stringify({type:controls.failure})}\n\n` : '';
    return new Response(controls.incomplete ? 'data: [DONE]\n\n' : prefix + `event: response.completed\r\ndata: ${JSON.stringify({type:'response.completed',response:{status:'completed',output}})}\r\n\r\n`);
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
  return { a, b, begin, profile, requests, controls, root, issued, transport, authorize(url: URL) { params = url.searchParams; } };
}

test('ending the owner session closes a pending browser handoff before token exchange', async t => {
  const { a, requests } = setup(t);
  const controller = new AbortController();
  let entry = '';
  await assert.rejects(login(a, async url => {
    entry = url;
    controller.abort();
  }, undefined, controller.signal), /Sign-in expired/);
  assert.ok(entry);
  await assert.rejects(fetch(entry));
  assert.equal(requests.length, 0);
});

test('browser handoff uses one local redirect, ignores unrelated callbacks and closes', async t => {
  const { a, authorize, requests } = setup(t);
  let entry = '';
  const active = await login(a, async url => {
    entry = url;
    const wrong = await new Promise<number | undefined>((resolve, reject) => get(url, { headers: { host: 'invalid.example' } }, r => {
      r.resume(); resolve(r.statusCode);
    }).once('error', reject));
    assert.equal(wrong, 400);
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
    assert.equal((await fetch(callback)).status, 400);
    assert.equal((await done.text()).includes('temporary'), false);
  });
  assert.equal(active, 'ChatGPT account 1');
  await assert.rejects(fetch(entry));
  assert.equal(await a.disconnect(), true);
});

test('an untested listed model stops discussion before any tool or fallback', async t => {
  const { a, begin, requests } = setup(t);
  await a.finish(begin());
  const before = requests.length;
  await assert.rejects(a.discuss('synthetic', async () => assert.fail(), AbortSignal.timeout(1000)),
    {message:'Codex turn failed: no tested model listed (recognized: none)'});
  assert.deepEqual(requests.slice(before), [resource + '/models']);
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
  assert.equal(fs.readFileSync(`${root}/a/sessions.db`).includes(issued), false);
  assert.equal(fs.statSync(`${root}/a/sessions.db`).mode & 0o777, 0o600);
  assert.throws(() => profile('a').resume(0));
});

test('signed ID token accepts the issued client in an audience list with the required authorized party', async t => {
  for (const audience of [[client], ['another', client]]) {
    const { a, begin, controls } = setup(t);
    controls.audience = audience;
    if (audience.length > 1) controls.azp = client;
    await a.finish(begin());
    assert.equal(a.active, 0);
    assert.ok(await a.disconnect());
  }
});

test('the provider’s five-second clock allowance covers a two-second lead', async t => {
  const { a, begin, controls } = setup(t);
  controls.nbf = Math.floor(Date.now() / 1000) + 2;
  controls.skew = 2;
  await a.finish(begin());
  assert.equal(a.active, 0);
  assert.ok(await a.disconnect());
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
  const cases = [
    [{issuer:'other'}, 'issuer'], [{audience:'other'}, 'audience'], [{scope:'openid'}, 'plan scope'],
    [{nonce:'wrong'}, 'nonce'], [{badSignature:true}, 'signature'], [{jwksFailure:true}, 'signing keys'],
    [{audience:[client,'other']}, 'authorized party'], [{azp:'other'}, 'authorized party'],
    [{audience:['other'], azp:client}, 'audience'], [{audience:[client, 1], azp:client}, 'audience'],
    [{nbf:Math.floor(Date.now()/1000)+120}, 'not-before time'], [{expires:0}, 'access lifetime'],
    [{skew:120}, 'issue time'], [{lifetime:-10}, 'expiration'], [{tokenType:'other'}, 'token type'],
    [{scope:undefined}, 'plan scope'], [{expires:'3600'}, 'access lifetime'],
  ] as const;
  for (const [patch, stage] of cases) {
    Object.assign(controls, original, patch);
    const callback = begin();
    callback.set('scope', scope);
    await assert.rejects(a.finish(callback), { message: `Sign-in failed at ${stage}. New grant revoked.` });
    await assert.rejects(a.prove(), /sign in/i);
  }
  assert.equal(requests.filter(r => r.endsWith('/revoke')).length, cases.length);
  assert.ok(!requests.some(r => r.startsWith(resource)));
});

test('a failed local write revokes the issued grant and reports only the confirmed outcome', async t => {
  for (const revoked of [true, false]) {
    const { a, root, controls, begin, requests, profile } = setup(t);
    controls.revoked = revoked;
    const db = new Database(`${root}/a/sessions.db`);
    db.exec(`CREATE TRIGGER reject BEFORE UPDATE ON accounts BEGIN SELECT RAISE(ABORT, 'private fixture'); END`);
    db.close();
    await assert.rejects(a.finish(begin()), { message: 'Sign-in failed at local storage. ' + (revoked ? 'New grant revoked.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.') });
    assert.equal(requests.filter(r => r.endsWith('/revoke')).length, 1);
    assert.deepEqual(profile('a').accounts, []);
    assert.equal(a.active, null);
  }
});

test('failed persistence after renewal revokes the replacement rather than the original', async t => {
  const { a, root, controls, begin, requests } = setup(t);
  controls.expires = 1;
  await a.finish(begin());
  const db = new Database(`${root}/a/sessions.db`);
  db.exec(`CREATE TRIGGER reject BEFORE UPDATE ON accounts BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
  db.close();
  await assert.rejects(a.prove());
  assert.ok(controls.rotated);
  assert.equal(requests.filter(r => r.endsWith('/revoke')).length, 1);
  assert.ok(!requests.some(r => r.startsWith(resource)));
});

test('the five-minute turn limit includes tool time and stops a second request', async t => {
  const { a, begin, requests } = setup(t);
  await a.finish(begin());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const run = (ms: number) => a.turn([{role:'user', content:'synthetic'}], [{name:'lookup'}], async () => {
    t.mock.timers.tick(ms);
    return 'done';
  });
  assert.equal((await run(299_999)).text, 'done');
  await assert.rejects(run(300_000), { name: 'AbortError' });
  assert.equal(requests.filter(r => r.endsWith('/responses')).length, 3);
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

const redirect = 'http://127.0.0.1:15455/auth/callback';
test('two concurrent registrations share a host, not tokens or identities', async t => {
  const { root, a, begin, profile } = setup(t);
  const other = setup(t);
  const first = begin();
  const second = new ChatGPT(`${root}/a`, async (url, options) => {
    if (String(url).endsWith('/token')) {
      const form = new URLSearchParams(String(options?.body));
      assert.equal(form.get('client_id'), 'oaiapp_two');
      form.set('client_id', client);
      return other.transport(url, { ...options, body: form });
    }
    return other.transport(url, options);
  });
  const auth = second.begin(redirect);
  const host = auth.searchParams.get('ext_agent_host_id');
  assert.match(host!, /^urn:uuid:[a-f0-9-]{36}$/);
  other.authorize(auth);
  other.controls.audience = 'oaiapp_two';
  other.controls.email = 'two@example.org';
  await Promise.all([a.finish(first), second.finish(new URLSearchParams({ state: auth.searchParams.get('state')!, code:'two', client_id:'oaiapp_two' }))]);
  const restart = profile('a');
  assert.equal(restart.accounts.length, 2);
  assert.notEqual(a.active, second.active);
  const choices = restart.choices;
  assert.equal(choices[a.active!].name, 'one@example.org');
  assert.equal(choices[second.active!].name, 'two@example.org');
  assert.notEqual(choices[0].id, choices[1].id);
  assert.doesNotMatch(JSON.stringify(choices), /oaiapp|renew|identity|access/);
  assert.equal(restart.activeId, null);
  restart.resume(choices[second.active!].id);
  assert.equal(restart.activeId, second.activeId);
  const returning = restart.begin(redirect, a.active!).searchParams;
  assert.equal(returning.get('ext_agent_host_id'), host);
  assert.equal(returning.get('client_id'), client);
  assert.ok(returning.has('id_token_hint'));
  await a.disconnect();
  assert.doesNotMatch(JSON.stringify(restart.choices), /one@example/);
  assert.throws(() => restart.resume(choices[1 - second.active!].id));
  assert.equal(restart.activeId, second.activeId);
  assert.equal(restart.begin(redirect, 1 - second.active!).searchParams.has('id_token_hint'), false);
  assert.equal(restart.begin(redirect, second.active!).searchParams.get('client_id'), 'oaiapp_two');
});

test('expired attempts stop before exchange; restarted copies serialize one rotation and revoke its replacement', async t => {
  const { a, begin, requests, controls, profile } = setup(t);
  const stale = begin();
  const clock = t.mock.method(Date, 'now', () => new Date().getTime() + 301_000);
  await assert.rejects(a.finish(stale));
  assert.equal(requests.length, 0);
  clock.mock.restore();
  controls.expires = 1;
  await a.finish(begin());
  const restart = profile('a');
  await assert.rejects(restart.prove(), /sign in/i);
  assert.equal(restart.identity, undefined);
  restart.resume(0);
  assert.match(restart.identity!, /^codex:[a-f0-9]{64}$/);
  assert.equal(restart.identity, a.identity);
  await Promise.all([a.prove(), restart.prove()]);
  assert.equal(requests.filter(r => r.endsWith('/token')).length, 2);
  assert.equal(await restart.disconnect(), true);
  assert.equal(a.active, null);
  assert.equal(a.identity, undefined);
  await assert.rejects(a.prove(), /sign in/i);
});

test('terminal refresh failures clear the account, transient errors retain it, neither uses expired access', async t => {
  const { a, controls, begin, requests, profile } = setup(t);
  controls.expires = 1;
  await a.finish(begin());
  t.mock.method(Date, 'now', () => new Date().getTime() + 2000);
  controls.refreshError = 'invalid_client';
  await assert.rejects(a.prove(), /invalid_client/);
  assert.equal(a.active, 0);
  controls.refreshError = 'invalid_grant';
  await assert.rejects(a.prove(), /invalid_grant/);
  assert.equal(a.active, null);
  assert.throws(() => profile('a').resume(0));
  assert.ok(!requests.some(r => r.startsWith(resource)));
});

test('one revocation attempt, empty 200 only, local logout even when unconfirmed', async t => {
  for (const [statuses, nonempty, expected] of [[[0], false, false], [[503], false, false], [[200], false, true], [[200], true, false], [[202], false, false]] as const) {
    const { a, controls, begin, requests, profile } = setup(t);
    await a.finish(begin());
    controls.revoke = [...statuses]; controls.nonempty = nonempty;
    assert.equal(await a.disconnect(), expected);
    assert.equal(requests.filter(r => r.endsWith('/revoke')).length, statuses.length);
    assert.throws(() => profile('a').resume(0));
  }
});

test('status and recognized provider codes survive but messages and arbitrary codes cannot leak', async () => {
  for (const [status, code] of [[403,'subscription_sharing_user_not_eligible'], [403,'unsupported_country_region_territory'], [503,'subscription_sharing_usage_unavailable'], [401,'invalid_token'], [400,'private-data']] as const) {
    await assert.rejects(request(async () => Response.json({ error: { code, message:'private-data' } }, {status}), resource), e =>
      e instanceof PlanError && e.status === status && !e.message.includes('private-data') && (code === 'private-data' || e.message.includes(code)));
  }
});

test('failed events and extra calls cannot be followed by success', async t => {
  const { a, begin, controls, requests } = setup(t);
  await a.finish(begin());
  for (controls.failure of ['response.failed', 'response.incomplete', 'error', '']) {
    controls.extra = !controls.failure;
    await assert.rejects(a.prove());
  }
  assert.equal(requests.filter(r => r.endsWith('/responses')).length, 4);
});

test('disconnect aborts an outstanding request and discards even a late completion', async t => {
  const { a, begin, root, transport } = setup(t);
  await a.finish(begin());
  let start!: (signal: AbortSignal) => void, release!: () => void;
  const started = new Promise<AbortSignal>(resolve => start = resolve);
  const ready = new Promise<void>(resolve => release = resolve);
  const copy = new ChatGPT(`${root}/a`, async (url, init) => {
    if (String(url).endsWith('/responses') && JSON.parse(String(init?.body)).tools.length === 0) {
      start(init!.signal!); await ready;
    }
    return transport(url, init);
  });
  copy.resume(0);
  const turn = copy.prove();
  const signal = await started;
  await copy.disconnect();
  assert.equal(signal.aborted, true);
  release();
  await assert.rejects(turn);
  await assert.rejects(copy.prove(), /sign in/i);
});

test('stream can outlive connection timeout but cannot stall indefinitely', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stream!: ReadableStreamDefaultController<Uint8Array>, connection!: AbortSignal;
  const response = await request(async (_, init) => {
    connection = init!.signal!;
    return new Response(new ReadableStream({ start(c) { stream = c; } }));
  }, resource + '/responses');
  const result = completed(response, connection);
  t.mock.timers.tick(31_000);
  assert.equal(connection.aborted, false);
  stream.enqueue(new TextEncoder().encode('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n'));
  assert.deepEqual(await result, []);
  const stalled = completed(new Response(new ReadableStream()), connection);
  t.mock.timers.tick(121_000);
  await assert.rejects(stalled);
  const keepalive = completed(new Response(new ReadableStream({ start(c) { stream = c; } })), connection);
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(110_000);
    stream.enqueue(new TextEncoder().encode(': heartbeat\n\n'));
    await new Promise(resolve => setImmediate(resolve));
  }
  t.mock.timers.tick(80_001);
  await assert.rejects(keepalive);
});

test('disconnect a saved account without activating it', async t => {
  const { a, begin, profile, requests } = setup(t);
  await a.finish(begin());
  assert.equal(await profile('a').disconnect(0), true);
  assert.throws(() => profile('a').resume(0));
  await assert.rejects(a.prove(), /sign in/i);
  assert.equal(requests.filter(r => r.endsWith('/revoke')).length, 1);
});

test('malformed rotation revokes the replacement and does not reuse the previous token', async t => {
  const { a, controls, begin, root, profile, transport, requests } = setup(t);
  controls.expires = 1;
  await a.finish(begin());
  const restarted = new ChatGPT(`${root}/a`, async (url, init) => {
    const r = await transport(url, init);
    if (!String(url).endsWith('/token')) return r;
    const grant = await r.json();
    delete grant.token_type;
    return Response.json(grant);
  });
  restarted.resume(0);
  await assert.rejects(restarted.prove(), /Replacement revoked/);
  assert.throws(() => profile('a').resume(0));
  await assert.rejects(a.prove(), /sign in/i);
  assert.equal(requests.filter(r => r.endsWith('/token')).length, 2);
  assert.equal(requests.filter(r => r.endsWith('/revoke')).length, 1);
});
