import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';

// Codex can start its next HTTP request before the client gets the tool event.
// Give this child one request, then one continuation for Cue's verified result.
export async function codexRequests(auth: { access: string } | { port: number }, model: string, signal: AbortSignal) {
  const token = randomBytes(32).toString('base64url');
  const endpoint = 'port' in auth ? `http://127.0.0.1:${auth.port}/v1/responses` : 'https://api.openai.com/v1/responses';
  const controller = new AbortController();
  const stop = AbortSignal.any([signal, controller.signal]);
  let count = 0;
  let result: { id: string; output: string } | undefined;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` || req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(403).end();
      return;
    }
    const round = ++count;
    const approved = result;
    if (round > 2 || (round === 2 && !approved)) { res.writeHead(400).end(); return; }
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8_000_000) { res.writeHead(413).end(); return; }
      }
      const { input, model: requested, store, stream } = JSON.parse(body);
      const last = input.at(-1);
      if (requested !== model || store !== false || stream !== true || (round === 2 && (
        last?.type !== 'function_call_output' || last.call_id !== approved?.id || last.output !== approved?.output))) {
        res.writeHead(400).end();
        return;
      }
      const headers = new Headers({ 'content-type': 'application/json', authorization: `Bearer ${'port' in auth ? 'synthetic' : auth.access}` });
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string' && (name.startsWith('x-codex-') || ['accept', 'user-agent', 'originator', 'session-id', 'thread-id', 'x-client-request-id'].includes(name))) {
          headers.set(name, value);
        }
      }
      const response = await fetch(endpoint, { method: 'POST', body, headers, redirect: 'error', signal: stop });
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json' });
      if (response.body) await pipeline(response.body, res);
      else res.end();
    } catch { res.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw Error('No local listener'); }
  return {
    base: `http://127.0.0.1:${address.port}/v1`, token,
    allowResult(id: string, output: string) { result = { id, output }; },
    close() {
      controller.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}
