import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { ChatGPT } from './chatgpt.ts';

/** Give the system browser a one-use loopback URL. No OAuth parameters in process arguments. */
export async function login(client: ChatGPT, open: (url: string) => Promise<void>, account?: number) {
  const server = createServer();
  const entry = `/${randomUUID()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300_000);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No local listener');
    const host = `127.0.0.1:${address.port}`;
    const origin = `http://${host}`;
    const auth = client.begin(origin + '/auth/callback', account);
    let opened = false, received = false;
    const callback = new Promise<URLSearchParams>((resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(Error('Sign-in expired')), { once: true });
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        if (req.method !== 'GET' || req.headers.host !== host || received) return res.writeHead(400).end();
        if (!opened && req.url === entry) {
          opened = true;
          return res.writeHead(302, { Location: auth.href }).end();
        }
        if (!opened || !req.url?.startsWith('/auth/callback?')) return res.writeHead(404).end();
        const params = new URLSearchParams(req.url.slice('/auth/callback?'.length));
        if (params.get('state') !== auth.searchParams.get('state')) return res.writeHead(400).end();
        received = true;
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Return to Cue to check sign-in. You can close this tab.');
        resolve(params);
      });
    });
    const [params] = await Promise.all([callback, open(origin + entry)]);
    return await client.finish(params);
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
