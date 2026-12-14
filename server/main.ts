import './env.ts';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { ViteDevServer } from 'vite';
import { handleApi, wss } from './api.ts';
import { cueClock } from './coordinator-service.ts';
import { APP_ROOT, BASE, LAST_GOOD, MODE, PATHS, PORT, PORTAL_CHECK, UI_DIR, UPDATES } from './config.ts';
import { sendJSON, serveStatic } from './http.ts';
import { previewAccess, previewTarget } from './preview-access.ts';
import { uiRoot } from './deploy.ts';
import { voiceUpgradeAllowed, voiceWss } from './voice.ts';
import { ACCOUNT_AUTH, LOCAL_AUTH, VERIFIED_AUTH, accountToken, initializeAccountAuth, stopAccountAuth } from './account-auth.ts';
import { cliSignedIn, initializeLocalAuth } from './token.ts';
import { signIn, signingIn } from './sign-in.ts';

// Direct helper starts (including dev) may bypass the installed launcher.
if (fs.lstatSync(path.join(PATHS.state, '.cue-upgrade'), { throwIfNoEntry: false })) {
  throw new Error('Interrupted Cue upgrade. Keep both copies offline and reconcile before starting Cue.');
}

/** The verified local helper started without a confirmed Amp key: why, as the code the page reads. */
let held: 'AMP_SIGNED_OUT' | 'ACCOUNT_ACCESS_UNAVAILABLE' | null = null;
/** For ACCOUNT_ACCESS_UNAVAILABLE: Amp refused the key, couldn't be reached, or its answer couldn't be confirmed. */
let heldWhy: string | undefined;

// The same owner boundary protects verification and the authenticated account app.
const portalOrigin = process.env.CUE_PORTAL_ORIGIN ?? process.env.PUBLIC_URL;
const allow = PORTAL_CHECK ? previewAccess(portalOrigin, process.env.CUE_PORTAL_OWNER_ID) : null;
const portal = PORTAL_CHECK ? new URL(portalOrigin!) : null;
if (portal && (MODE !== 'dev' || BASE !== '/')) throw new Error('Portal verification requires dev mode and root base');
if (UI_DIR && !fs.existsSync(path.join(UI_DIR, 'index.html'))) throw new Error(`No built UI in ${UI_DIR}; run scripts/build.mjs first`);
if (VERIFIED_AUTH) {
  if (ACCOUNT_AUTH && !portal) throw new Error('Account authentication requires the protected portal boundary');
  if (LOCAL_AUTH && portal) throw new Error('Local authentication cannot replace the portal account boundary');
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { stopAccountAuth(); process.exit(0); });
  if (LOCAL_AUTH) await initializeLocalAuth().catch((e) => {
    // The helper still starts, so the page can explain: not signed in to Amp yet (AMP_SIGNED_OUT, the sign-in screen),
    // or the key could not be confirmed, such as offline (the reconnecting screen). It restarts (exit 0, which the
    // launcher treats as a restart) once a key appears, or after a minute to try again, so each key is verified from a
    // clean start. It never exits before the launcher's 10-second start check, which would count as a failed build.
    held = e?.code === 'AMP_SIGNED_OUT' ? 'AMP_SIGNED_OUT' : 'ACCOUNT_ACCESS_UNAVAILABLE';
    heldWhy = held === 'ACCOUNT_ACCESS_UNAVAILABLE' ? e?.why ?? 'unconfirmed' : undefined;
    console.log(held === 'AMP_SIGNED_OUT' ? 'not signed in to Amp; waiting for amp login'
      : heldWhy === 'refused' ? 'Amp refused the saved key; waiting for a new sign-in (Sign In Again, or amp login), checking every 20 s'
      : heldWhy === 'unreachable' ? 'could not reach Amp to confirm the key; trying again in 20 s'
      : heldWhy === 'renewed' ? 'the saved Amp sign-in had expired and the Amp CLI renewed it; restarting with it in 20 s'
      : 'could not confirm the Amp key; trying again in 20 s');
    const restart = (why: string) => { if (process.uptime() > 15) { console.log(`${why}; restarting`); process.exit(0); } };
    setInterval(() => { if (held === 'AMP_SIGNED_OUT' && cliSignedIn()) restart('signed in to Amp'); }, 2000).unref();
    // Every 20 s, so a key that only failed because the network was down comes back well inside the page's
    // one-minute reconnect window.
    if (held !== 'AMP_SIGNED_OUT') setInterval(() => { if (!signingIn()) restart('retrying the Amp key'); }, 20_000).unref();
    // Deploys need no Amp key. If a pushed build is what holds every start, a fixed one can still arrive; it is
    // applied without asking, because a held Cue can't show the Update button.
    if (UPDATES) setTimeout(() => import('./deploy.ts').then(d => d.deployNow()).catch(e => console.error(`deploy while held: ${e.message}`)), 15_000).unref();
  });
  else await initializeAccountAuth();
}
const server = http.createServer();
// Vite must not accept upgrades before the portal authorization dispatcher.
const hmrServer = portal ? http.createServer() : server;
let vite: ViteDevServer | undefined;

// Preview and dev: Vite in middleware mode, so one port carries the app, its API and hot reload. A built UI (UI_DIR)
// replaces it: no Vite, no hot reload, and no source file is served.
if (MODE !== 'live' && !UI_DIR) {
  const { createServer } = await import('vite');
  vite = await createServer({
    configFile: path.join(APP_ROOT, 'vite.config.ts'),
    base: BASE,
    // Chrome's on-device voice for `pnpm dev` on a computer that is not a Mac, and for the orb's account helper. On a
    // Mac, `pnpm dev` uses Mac voice, as the Mac app (live build) does; preview mode and the portal check have none.
    define: { 'import.meta.env.VITE_CUE_BROWSER_SPEECH': MODE === 'dev' && (portal ? ACCOUNT_AUTH : process.platform !== 'darwin') },
    ...(portal ? { envDir: false } : {}),
    server: { middlewareMode: true, hmr: { server: hmrServer, path: `${BASE}__vite_hmr`, ...(portal ? { clientPort: 443 } : {}) },
      ...(portal ? { allowedHosts: [portal.hostname], fs: { strict: true, allow: [path.join(APP_ROOT, 'ui'), path.join(APP_ROOT, 'node_modules')], deny: ['**/.git/**', '**/.amp/**', '**/.env*', '**/server/**', '**/voice/**', '**/*.{crt,pem,key}'] } } : {}) },
    appType: 'spa',
  });
}

server.on('request', async (req, res) => {
  if (allow) {
    if (!allow(req)) return sendJSON(res, 403, { error: 'Owner identity could not be verified' });
    const target = previewTarget(req, portal!);
    if (!target) return sendJSON(res, 400, { error: 'Invalid request target' });
    const pathname = decodeURIComponent(target.pathname);
    res.setHeader('Permissions-Policy', ACCOUNT_AUTH
      ? 'microphone=(self), on-device-speech-recognition=(self), camera=()'
      : 'microphone=(), camera=()');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (pathname.toLowerCase().startsWith('/__open-in-editor')) return sendJSON(res, 403, { error: 'Editor launch is disabled' });
    if (ACCOUNT_AUTH && pathname.startsWith('/api/')) {
      try { accountToken(); } catch { return sendJSON(res, 503, { error: 'Account connection stopped; restart with a valid credential', code: 'ACCOUNT_ACCESS_UNAVAILABLE' }); }
      // These still depend on the Mac supervisor. Keep the original implementation
      // for the packaged app; do not silently run a substitute on the orb.
      if (pathname.startsWith('/api/voice/') || pathname.startsWith('/api/runner/')) {
        return sendJSON(res, 501, { error: 'This operation needs the macOS helper; orb development support is not connected yet' });
      }
      return handleApi(req, res);
    }
    // Without explicit account authentication, keep verification credential-free.
    if (req.method !== 'GET' || pathname.startsWith('/preview/') || pathname.startsWith('/voice/') ||
        (pathname.startsWith('/api/') && !['/api/health', '/api/settings', '/api/events'].includes(pathname))) {
      return sendJSON(res, 503, { error: 'Real-account and native operations are disabled during portal verification' });
    }
    // Do not enter the local preview/proxy dispatcher, even with persisted drafts.
    if (pathname.startsWith('/api/')) return handleApi(req, res);
    return vite ? vite.middlewares(req, res) : serveStatic(uiRoot(), target.pathname, res);
  }
  const url = req.url ?? '/';
  // Health answers, so the Mac app opens the page instead of waiting on "Starting Cue".
  if (held && url.split('?')[0] === `${BASE}api/health`) return sendJSON(res, 200, { ok: true, mode: MODE, base: BASE, pid: process.pid, build: MODE === 'live' ? path.basename(APP_ROOT) : null, held, ...(heldWhy ? { why: heldWhy } : {}) });
  // The page's Sign In button (server/sign-in.ts): only while held, since a held helper is what the page offers it for.
  if (held && url.split('?')[0] === `${BASE}api/sign-in`) return signIn(req, res);
  if (held && url.startsWith(`${BASE}api/`)) return sendJSON(res, 503, { error: held === 'AMP_SIGNED_OUT' ? 'Not signed in to Amp. Run amp login, then come back.' : 'Could not confirm your Amp account', code: held, ...(heldWhy ? { why: heldWhy } : {}) });
  if (url.startsWith(`${BASE}api/`)) return handleApi(req, res);
  if (vite) return vite.middlewares(req, res);
  serveStatic(uiRoot(), new URL(url, 'http://x').pathname.slice(BASE.length - 1), res);
});

server.on('upgrade', (req, socket, head) => {
  if (allow) {
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!allow(req, true)) return reject('403 Forbidden');
    const target = previewTarget(req, portal!);
    if (!target) return reject('400 Bad Request');
    if (target.pathname === '/__vite_hmr') return vite ? void hmrServer.emit('upgrade', req, socket, head) : reject('404 Not Found');
    if (ACCOUNT_AUTH && target.pathname === '/ws') {
      try { accountToken(); } catch { return reject('503 Service Unavailable'); }
      return wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
    }
    return reject('503 Service Unavailable');
  }
  const url = req.url ?? '/';
  // Chats and voice need the account; Vite's hot reload (dev only) still connects.
  if (held && (url.startsWith(`${BASE}ws?`) || url.split('?')[0] === '/voice/puck')) return socket.destroy();
  if (url.startsWith(`${BASE}ws?`)) return wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  // The local voice process's Puck bridge (server/voice.ts).
  if (url.split('?')[0] === '/voice/puck') {
    if (!voiceUpgradeAllowed(req)) return socket.destroy();
    return voiceWss.handleUpgrade(req, socket, head, (ws) => voiceWss.emit('connection', ws, req));
  }
  // Vite's HMR handler is attached to this server and takes its own path.
});

server.listen(PORT, '127.0.0.1', () => console.log(`Cue ${MODE} on http://127.0.0.1:${PORT}${BASE}`));
if (VERIFIED_AUTH && !held && MODE !== 'preview') void cueClock().run();

if (UPDATES && !held) (await import('./deploy.ts')).startDeployWatcher();
// The client's own runner runs while the helper does (server/runner.ts); the Mac app stops both when it quits.
if (MODE === 'live' && !LAST_GOOD && !held) (await import('./runner.ts')).ensureRunner().catch((e) => console.error('runner:', e.message));
