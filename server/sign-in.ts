import { spawn, type ChildProcess } from 'node:child_process';
import type http from 'node:http';
import { AMP_BIN } from './amp/cli.ts';
import { PORT } from './config.ts';
import { sendJSON } from './http.ts';

/**
 * Sign in from the page (docs/amp-routes.md, Sign-in): the helper runs `amp login`, the same command a person would
 * run in Terminal. Without a terminal the CLI prints a device link and code instead of waiting on a prompt (O); the
 * helper opens the link in the default browser and returns both, so the page can show the code to confirm. Once the
 * person confirms in Amp, the CLI saves its key where Cue already reads it, and the held helper restarts by itself.
 * One sign-in runs at a time; a second request gets the same link, and opens it again.
 */
let login: { child: ChildProcess; ready: Promise<{ url: string; code: string }> } | null = null;

function start() {
  if (login && login.child.exitCode === null && login.child.signalCode === null) return login.ready;
  // Never sign in with an environment key: the CLI's own saved key is the one this creates.
  const env = { ...process.env };
  delete env.AMP_API_KEY;
  const args = ['login'];
  const child = spawn(AMP_BIN, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise<{ url: string; code: string }>((resolve, reject) => {
    let out = '';
    const read = (d: Buffer) => {
      out += d;
      // Whole lines only, so a code split across two reads is never taken half-read.
      const m = out.match(/https:\/\/\S+\/auth\/cli\/device\?user_code=([A-Za-z0-9-]+)(?=\s)/);
      if (m) resolve({ url: m[0], code: m[1] });
    };
    child.stdout!.on('data', read);
    child.stderr!.on('data', read);
    child.on('error', reject);
    child.on('close', (code) => reject(new Error(`amp login ended (${code}) before giving a sign-in link`)));
    setTimeout(() => reject(new Error('amp login gave no sign-in link')), 15_000).unref();
  });
  ready.catch((e) => { console.error(`sign-in: ${e.message}`); child.kill(); });
  // A link left unconfirmed expires with Amp; the next request starts a new one.
  setTimeout(() => child.kill(), 10 * 60_000).unref();
  login = { child, ready };
  return ready;
}
// Quitting or restarting Cue ends a sign-in it started; the person signs in from the new page.
process.on('exit', () => login?.child.kill());

/** A sign-in is waiting on the person; the held helper waits too, rather than restart and end it. */
export const signingIn = () => Boolean(login && login.child.exitCode === null && login.child.signalCode === null);

/**
 * From the page itself only. Another site never starts a sign-in or reads its code: cross-site requests are refused,
 * and the Host must be this helper's own, so a site whose name was pointed at 127.0.0.1 (DNS rebinding) is refused too.
 * POST starts one (or returns the running one) and opens it; DELETE ends it, as Cancel does.
 */
export async function signIn(req: http.IncomingMessage, res: http.ServerResponse) {
  const site = req.headers['sec-fetch-site'];
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host ?? '') || (site && site !== 'same-origin')) return sendJSON(res, 403, { error: 'Only for the client page' });
  if (req.method === 'DELETE') { login?.child.kill(); return sendJSON(res, 200, { ok: true }); }
  if (req.method !== 'POST') return sendJSON(res, 405, { error: 'POST or DELETE' });
  try {
    const link = await start();
    const opened = process.platform === 'darwin';
    if (opened) spawn('open', [link.url], { stdio: 'ignore' }).on('error', () => {});
    sendJSON(res, 200, { ...link, opened });
  } catch (e: any) {
    sendJSON(res, 502, { error: e.message });
  }
}
