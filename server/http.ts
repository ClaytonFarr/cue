import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** Serves a built UI folder; unknown paths get index.html (the app routes in the browser). */
export function serveStatic(root: string, urlPath: string, res: http.ServerResponse) {
  const clean = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(root, clean);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
  const cache = file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
  // A file removed while it is read ends the response, never the process.
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

export function sendJSON(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function readJSON<T = any>(req: http.IncomingMessage, limit = Infinity): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += Buffer.byteLength(c);
    if (size > limit) throw Object.assign(new Error('Request is too large'), {status:413});
    chunks.push(c as Buffer);
  }
  const s = Buffer.concat(chunks).toString('utf8');
  return (s ? JSON.parse(s) : {}) as T;
}

/** Forwards a request to a local port, path unchanged. */
export function proxyRequest(port: number, req: http.IncomingMessage, res: http.ServerResponse) {
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', (e) => {
    if (!res.headersSent) sendJSON(res, 502, { error: `Preview not reachable: ${e.message}` });
    else res.end();
  });
  req.pipe(up);
}

/** Forwards a WebSocket upgrade (Vite hot reload, the preview's own sockets) to a local port. */
export function proxyUpgrade(port: number, req: http.IncomingMessage, socket: net.Socket, head: Buffer) {
  const up = net.connect(port, '127.0.0.1', () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(raw + '\r\n');
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
}
