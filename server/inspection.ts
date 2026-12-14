// The inspection build has no normal API dispatcher, catch-up, runner or sockets.
import http from 'node:http';
import path from 'node:path';
import { accountUserId, stopAccountAuth } from './account-auth.ts';
import { cueReply } from './amp/history.ts';
import { amp } from './amp/internal.ts';
import { promptOrigin } from './cue-family.ts';
import { history } from './cue-transport.ts';
import { APP_ROOT, MODE, PORT, UI_DIR } from './config.ts';
import { sendJSON, serveStatic } from './http.ts';
import { readSidebar } from './sidebar.ts';
import { verifySavedLogin } from './token.ts';

const scope = process.env.CUE_INSPECTION_SCOPE;
const login = (scope === 'recent' || (scope && /^T-[\w-]+$/.test(scope)))
  ? verifySavedLogin().then(() => true, () => false) : false;

async function inspectThread(thread: string, owner: string) {
  const { threads } = await amp.threads({ threadIDs: [thread], limit: 1 });
  const [row] = threads;
  if (threads.length !== 1 || row.id !== thread || row.creatorUserID !== owner || row.archived !== false ||
      row.meta?.deleted || accountUserId() !== owner) throw Error('Unavailable work');
  const messages = [...(await history(thread)).values()].filter(m => m.role !== 'info');
  const last = messages.at(-1);
  const report = last && cueReply([last]);
  if (!report?.text || last.content.some((b: any) => b.type === 'tool_use')) throw Error('No final report');
  return { title: row.title || 'Untitled', message: report.message, text: report.text,
    relayedOpening: promptOrigin(owner, messages[0]) === 'relay' };
}

// Read once per launch. Concurrent requests, reloads and errors never cause another history scan.
let selected: ReturnType<typeof inspectThread> | undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stopAccountAuth(); process.exit(0); });
const server = http.createServer(async (req, res) => {
  const url = req.url ?? '';
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  if (req.method === 'GET' && req.headers.host === `127.0.0.1:${PORT}`) {
    if (url === '/api/health') return sendJSON(res, 200, { ok: true, mode: MODE, pid: process.pid, build: path.basename(APP_ROOT), inspection: true });
    if (url === '/api/coordinator?workOnly=1') {
      try {
        if (scope && await login) {
          const ownerId = accountUserId();
          if (scope !== 'recent') {
            const report = await (selected ??= inspectThread(scope, ownerId));
            if (accountUserId() !== ownerId) throw Error('Account changed');
            return sendJSON(res, 200, { report });
          }
          const { work, coverage } = await readSidebar(true);
          if (accountUserId() === ownerId) return sendJSON(res, 200, {
            scope: { kind: 'personal', ownerId }, coverage, observedAt: new Date().toISOString(),
            work: work.filter(w => w.ownerId === ownerId),
          });
        }
      } catch { /* Never offer sign-in or retry with a different credential. */ }
      return sendJSON(res, 503, { error: 'Could not verify the saved Amp login or load work.' });
    }
    if (url === '/' || /^\/(assets\/)?[\w.-]+\.(js|css|svg|png|ico|woff2)$/.test(url)) {
      return serveStatic(UI_DIR ?? path.join(APP_ROOT, 'ui'), url, res);
    }
  }
  sendJSON(res, 403, { error: 'Read-only trial' });
});
server.on('upgrade', (_, socket) => socket.destroy());
server.listen(PORT, '127.0.0.1', () => console.log(`Cue inspection on http://127.0.0.1:${PORT}/`));
