// Portable reproduction of the Studio trial peer only. No app, speech, accounts or external services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';

const key = randomUUID();
const server = createServer();
const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/voice/puck' || url.searchParams.get('key') !== key) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    let ready = false;
    const reject = () => ws.close(1008, 'Invalid fixture message');
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      let m;
      try { m = JSON.parse(data.toString()); } catch { return reject(); }
      if (binary || !m || typeof m !== 'object' || Array.isArray(m)) return reject();
      if (!ready) {
        if (m.type !== 'hello' || m.protocol !== 2 || !['condensed', 'verbatim'].includes(m.mode)) return reject();
        ready = true;
        return ws.send(JSON.stringify({ type: 'ready' }));
      }
      if (m.type === 'hello') return reject();
    });
  });
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const url = new URL(`ws://127.0.0.1:${server.address().port}/voice/puck`);
  url.searchParams.set('key', key);
  const hello = (mode, protocol = 2) => JSON.stringify({ type: 'hello', protocol, kind: 'puck', mode });
  for (const [name, message, valid] of [
    ['condensed', hello('condensed'), true],
    ['unknown mode', hello('invalid'), false],
    ['malformed JSON', '{', false],
    ['wrong protocol', hello('verbatim', 1), false],
    ['verbatim after invalid', hello('verbatim'), true],
  ]) {
    const ws = new WebSocket(url, { handshakeTimeout: 2000 });
    try {
      await once(ws, 'open');
      const result = once(ws, valid ? 'message' : 'close', { signal: AbortSignal.timeout(2000) });
      ws.send(message);
      const [value] = await result;
      if (valid) assert.deepEqual(JSON.parse(value), { type: 'ready' });
      else assert.equal(value, 1008);
      console.log(`${name}: ${valid ? 'ready' : 'socket rejected (1008)'}`);
    } finally { ws.terminate(); }
  }
} finally {
  wss.close();
  server.close();
}
