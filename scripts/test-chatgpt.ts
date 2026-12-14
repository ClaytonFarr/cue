import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { chatGPT } from '../server/chatgpt.ts';
import { modelJobs } from '../server/model-jobs.ts';

function fixture(t: TestContext) {
  mkdirSync('.amp/in/orb-backup', { recursive: true });
  const dir = mkdtempSync('.amp/in/orb-backup/connection-');
  const calls: string[] = [];
  const hosts: string[] = [];
  const options = { personal: false, selected: 'example', expired: false, revoke: true, limited: false, unsafe: false, visible: true };
  const open = () => chatGPT(dir, {
    check() {}, open: async () => assert.fail('Unexpected browser'),
    selected: () => options.selected, personal: () => options.personal,
    async signIn(host, prior) {
      if (hosts.length) assert.deepEqual(prior, { subject: 'example-person', client: 'example-client' });
      hosts.push(host);
      return { subject: 'example-person', client: 'example-client', access: 'example-access', refresh: 'example-refresh', expires: Date.now() + (options.expired ? 0 : 3600000) };
    },
    async request(url, init) {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      assert.equal(init?.redirect, 'error');
      if (path === '/.well-known/openid-configuration') return Response.json({ issuer: 'https://auth.openai.com', revocation_endpoint: 'https://auth.openai.com/revoke' });
      if (path === '/revoke') {
        assert.equal((init?.body as URLSearchParams).get('token'), options.expired ? 'rotated' : 'example-refresh');
        return new Response(null, { status: options.revoke ? 200 : 500 });
      }
      if (path === '/api/accounts/oauth/token') {
        assert.equal((init?.body as URLSearchParams).get('refresh_token'), 'example-refresh');
        return Response.json({ token_type: 'Bearer', expires_in: 3600, scope: 'resource.invoke chatgpt.tokens.use.direct offline_access', access_token: 'new-access', refresh_token: 'rotated' });
      }
      assert.equal(new Headers(init?.headers).get('authorization'), options.expired ? 'Bearer new-access' : 'Bearer example-access');
      if (path === '/v1/models') return Response.json({ models: [{ slug: 'example', visibility: options.visible ? 'list' : 'hidden' }] });
      assert.equal(path, '/v1/responses');
      if (options.limited) return Response.json({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }, { status: 429 });
      if (options.unsafe) return new Response('data: {"type":"response.function_call_arguments.delta"}\n\n');
      const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Yes' }] }];
      return new Response([{ type: 'response.output_text.delta', delta: 'Yes' }, { type: 'response.completed', response: { status: 'completed', output } }].map(e => `data: ${JSON.stringify(e)}\n\n`).join(''));
    },
  });
  let provider = open();
  const jobs = modelJobs({ direct: job => provider.job(job), selected: () => options.selected });
  const change = (action: string) => provider.update({ version: provider.status().version, action });
  t.after(() => { provider.close(); rmSync(dir, { recursive: true }); });
  return { dir, calls, options, hosts, jobs, change, get provider() { return provider; }, restart() { provider.close(); provider = open(); } };
}

test('without qualified models the helper refuses new sign-in and consent but still permits disconnect', async t => {
  const f = fixture(t);
  f.options.selected = '';
  f.options.personal = true;
  await assert.rejects(f.change('connect'), { status: 409 });
  assert.deepEqual(f.hosts, []);
  f.options.selected = 'example';
  await f.change('connect');
  f.options.selected = '';
  await assert.rejects(f.change('allow'), { status: 409 });
  assert.equal(f.provider.status().background, false);
  assert.deepEqual(f.calls, []);
  assert.equal((await f.change('disconnect')).connected, false);
});

test('sign-in cannot qualify a workspace, model or trigger; separate consent survives restart, not disconnect', async t => {
  const f = fixture(t);
  const initial = f.provider.status();
  await assert.rejects(f.provider.update({ action: 'connect', version: initial.version, personal: true }));
  const status = await f.change('connect');
  assert.doesNotMatch(JSON.stringify(status), /example-/);
  assert.equal(statSync(f.dir + '/chatgpt.sqlite').mode & 0o777, 0o600);
  assert.equal(f.provider.agent.authorized(), false);
  await assert.rejects(f.change('allow'));
  f.options.personal = true;
  assert.equal(await f.jobs.run('ask', 'private', 'owner'), null);
  await assert.rejects(f.provider.update({ action: 'allow', version: initial.version }));
  await f.change('allow'); f.restart();
  for (const actor of ['unknown', 'other'] as const) assert.equal(await f.jobs.run('ask', 'private', actor), null);
  assert.deepEqual(f.calls, []);
  f.options.visible = false;
  assert.equal(await f.jobs.run('priority', 'private', 'owner'), null);
  assert.deepEqual(f.calls, ['/v1/models']);
  f.options.visible = true;
  assert.equal(await f.jobs.run('priority', 'private', 'owner'), 'Yes');
  await f.change('deny');
  assert.equal(await f.jobs.run('priority', 'private', 'owner'), null);
  assert.equal((await f.change('disconnect')).paused, undefined);
  assert.equal(f.calls.at(-1), '/revoke');
  f.restart();
  assert.equal((await f.change('connect')).background, false);
  assert.equal(f.hosts[0], f.hosts[1]);
});

test('concurrent calls share one rotation, then revoke the replacement', async t => {
  const f = fixture(t);
  f.options.personal = f.options.expired = true;
  await f.change('connect'); await f.change('allow');
  assert.deepEqual(await Promise.all([f.jobs.run('ask', 'a', 'owner'), f.jobs.run('answer', 'b', 'owner')]), ['Yes', 'Yes']);
  assert.equal(f.calls.filter(p => p.endsWith('/token')).length, 1);
  f.restart();
  assert.equal((await f.change('disconnect')).paused, undefined);
});

test('disconnect removes local credentials even when the helper closes before revocation', async t => {
  const f = fixture(t);
  await f.change('connect');
  const closing = f.change('disconnect');
  f.restart();
  assert.equal(f.provider.status().connected, false);
  assert.equal(f.provider.status().paused, 'revocation');
  await assert.rejects(closing);
});

test('a limit persists across restart; withdrawing access stops a partial turn', async t => {
  const f = fixture(t);
  f.options.personal = true;
  await f.change('connect'); await f.change('allow');
  const stream = f.provider.agent.stream('hello', new AbortController().signal);
  assert.equal((await stream.next()).value, 'Yes');
  await f.change('deny');
  await assert.rejects(stream.next());
  await f.change('allow'); f.options.limited = true;
  assert.equal(await f.jobs.run('ask', 'private', 'owner'), null);
  assert.match(f.jobs.notice()!, /limit/);
  f.restart();
  assert.equal(f.provider.status().paused, 'limit');
  assert.equal(f.provider.agent.authorized(), false);
});

for (const stop of ['limit', 'unsafe'] as const) test(`${stop} blocks interim readings across helper restart until disconnect`, async t => {
  const f = fixture(t);
  const router = () => modelJobs({
    direct: job => f.provider.job(job), selected: () => f.options.selected,
    async reading(job) { f.calls.push(`puck:${job}`); return 'interim'; },
  });
  let jobs = router();
  f.options.selected = '';
  assert.equal(await jobs.run('ask', 'unconfigured'), 'interim');
  f.options.selected = 'example';
  f.options.personal = true;
  await f.change('connect'); await f.change('allow');
  f.options.limited = stop === 'limit';
  f.options.unsafe = stop === 'unsafe';
  assert.equal(await jobs.run('ask', 'private', 'owner'), null);
  assert.equal(f.provider.status().paused, stop);
  assert.deepEqual(f.calls, ['puck:ask', '/v1/models', '/v1/responses']);

  f.restart();
  jobs = router();
  f.options.selected = '';
  assert.equal(await jobs.run('ask', 'private'), null);
  assert.match(jobs.notice()!, stop === 'limit' ? /limit/ : /stopped/);
  f.options.selected = 'example';
  assert.equal(await jobs.run('answer', 'private', 'owner'), null);
  assert.equal(await jobs.run('speech', 'original'), 'original');
  assert.deepEqual(f.calls, ['puck:ask', '/v1/models', '/v1/responses']);

  await f.change('disconnect');
  assert.equal(jobs.notice(), null);
  assert.equal(await jobs.run('answer', 'new reading'), 'interim');
  await f.change('connect'); await f.change('allow');
  f.options.unsafe = f.options.limited = false;
  assert.equal(await jobs.run('ask', 'new job', 'owner'), 'Yes');
  assert.deepEqual(f.calls.slice(3), ['/.well-known/openid-configuration', '/revoke', 'puck:answer', '/v1/models', '/v1/responses']);
});
