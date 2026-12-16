import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';

test('a stale Work client cannot submit a choice through the helper', async t => {
  const dir = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/m5-`);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  process.env.CUE_HOME = dir;
  const { handleApi } = await import('../server/api.ts');
  const { ThreadSocket } = await import('../server/amp/threadSocket.ts');
  const socket = t.mock.method(ThreadSocket.prototype, 'call', async () => { throw Error('unexpected transport'); });
  const post = async (action: string, body: unknown) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      url: `/api/chats/T-m5/${action}`, method: 'POST',
    });
    let status = 0;
    await handleApi(req as http.IncomingMessage, { writeHead(code: number) { status = code; }, end() {} } as http.ServerResponse);
    return status;
  };
  assert.equal(await post('cancel', {}), 500);
  assert.equal(socket.mock.callCount(), 1, 'control reaches the fake socket outside trial mode');
  socket.mock.resetCalls();
  const statuses = [];
  for (const [requestId, result] of [['missing', 'Coral'], ['cancelled', true], ['settled', 'Mint'],
    ['select', 'not offered'], ['select', 'Coral'], ['select', 'Coral'], ['input', 'Other words']]) {
    statuses.push(await post('dialog', { requestId, result }));
  }
  assert.equal(socket.mock.callCount(), 0, 'dialog must stop before socket acquisition');
  assert.ok(statuses.every(status => [404, 410].includes(status)), `expected retired endpoint, got ${statuses}`);
});
