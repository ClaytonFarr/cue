import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';

test('only the verified local page can select an agent, and errors never echo request data', async t => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/account-ui-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { HOME: dir, CUE_HOME: dir, CUE_LOCAL_AUTH: '1', CUE_RUNNER_ID: 'synthetic' });
  for (const k of ['CUE_ACCOUNT_AUTH','CUE_PORTAL_ORIGIN','CUE_PORTAL_OWNER_ID','PUBLIC_URL']) delete process.env[k];
  const { initializeAccountAuth, stopAccountAuth } = await import('../server/account-auth.ts');
  const local = fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++;
    assert.equal(url, 'https://ampcode.com/api/internal?getUserInfo');
    return Response.json({ok:true, result:{id:'user_fixture'}});
  });
  await initializeAccountAuth('synthetic');
  const { handleApi } = await import('../server/api.ts');
  const server = createServer(handleApi);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); stopAccountAuth(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const url = origin + '/api/agent-accounts';
  const marker = randomUUID();
  const request = async (body?: string, from = origin) => {
    const r = await local(url, { method: body ? 'POST' : 'GET', headers: { origin: from, 'Content-Type': 'application/json' }, body });
    const result = await r.text();
    assert.ok(!result.includes(marker));
    return { status: r.status, ...JSON.parse(result) };
  };
  assert.equal((await request()).selected, 'puck');
  const choose = JSON.stringify({ action: 'puck' });
  assert.notEqual((await request(choose, 'https://other.example')).status, 200);
  assert.notEqual((await request('{' + marker)).status, 200);
  assert.notEqual((await request(JSON.stringify({ action: marker }))).status, 200);
  assert.equal((await request(choose)).selected, 'puck');
  assert.equal(calls, 1);
  stopAccountAuth();
  assert.notEqual((await request()).status, 200);
});
