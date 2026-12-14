import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, RUNNER_ID } from '../config.ts';
import { freshToken, tokenSource } from '../token.ts';
import { LOCAL_AUTH, VERIFIED_AUTH, accountEnv, accountToken, accountUserId, confirmAccount, trackAccountChild, ownLoginCurrent, workerEnv } from '../account-auth.ts';

/** Supported route: the Amp CLI. */
export const AMP_BIN = process.env.CUE_AMP_BIN ?? 'amp';

function env() {
  if (VERIFIED_AUTH) return accountEnv();
  // The client's token for CLI calls too, checked against the CLI's saved key first, so a new `amp login` wins.
  const t = freshToken();
  return tokenSource() === 'cli' ? process.env : { ...process.env, AMP_API_KEY: t };
}

/**
 * Why an account CLI call failed, for the helper's log only (never the page): the CLI's own last lines, with anything
 * that looks like a key removed. Without it a failure logs only "Account CLI failed", which names no cause.
 */
function logCliFailure(what: string, detail: string, key?: string) {
  // The key the CLI was given, anything key-like, and any long token-shaped run (JWTs, session tokens) are removed.
  let text = detail;
  if (key) text = text.split(key).join('…');
  const tail = text.replace(/sgamp_[\w-]+/g, 'sgamp_…').replace(/(api[_-]?key|token)(["':= ]+)[^\s"']+/gi, '$1$2…')
    .replace(/[A-Za-z0-9._~+\/=-]{24,}/g, '…').trim().split('\n').slice(-5).join(' | ').slice(0, 600);
  console.error(`account CLI: ${what}${tail ? `: ${tail}` : ''}`);
}

/** `gone`: output that means the thread no longer exists; the call then fails with 404, as Amp's private calls answered. */
type RunOptions = { cwd?: string; timeoutMs?: number; gone?: RegExp };
export async function amp(args: string[], opts: RunOptions = {}): Promise<string> {
  await ownLoginCurrent();
  return run(args, opts);
}
function run(args: string[], opts: RunOptions, e = env()): Promise<string> {
  // stdin must be closed: with a pipe, `amp -x` waits to read a prompt from it.
  return new Promise((resolve, reject) => {
    const p = spawn(AMP_BIN, args, { cwd: opts.cwd, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    if (VERIFIED_AUTH) trackAccountChild(p);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => p.kill(VERIFIED_AUTH ? 'SIGKILL' : 'SIGTERM'), opts.timeoutMs ?? 60_000);
    p.on('error', e => {
      clearTimeout(t);
      if (VERIFIED_AUTH) { logCliFailure(`amp ${args[0]} could not start (${AMP_BIN})`, e.message); void confirmAccount('CLI could not start'); reject(Object.assign(new Error('Account CLI failed'), { status: 502 })); }
      else reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      if (VERIFIED_AUTH) {
        try { accountToken(); } catch (e) { reject(e); return; }
      }
      // The CLI reads its saved login itself: if that changed during the call, its output counts only once it names the same person.
      if (code === 0) (VERIFIED_AUTH ? ownLoginCurrent() : Promise.resolve()).then(() => resolve(out), reject);
      // Like a success, a "not found" counts only once the saved login still names the same person.
      else if (opts.gone?.test(err || out)) (VERIFIED_AUTH ? ownLoginCurrent() : Promise.resolve()).then(() => reject(Object.assign(new Error('Amp no longer has this.'), { status: 404 })), reject);
      else if (VERIFIED_AUTH) { logCliFailure(`amp ${args.slice(0, 2).join(' ')} exited ${code}${e.AMP_API_KEY ? '' : ' (own login)'}`, err || out, e.AMP_API_KEY); void confirmAccount(`CLI amp ${args[0]} exited ${code}`); reject(Object.assign(new Error('Account CLI failed'), { status: 502 })); }
      else reject(new Error(`amp ${args[0]} ${args[1] ?? ''}: ${(err || out || `exit ${code}`).trim().slice(0, 500)}`));
    });
  });
}

/**
 * Thread changes through the CLI (docs/amp-routes.md, Calls Cue makes). A paired test (`pnpm test:cli-parity`) found the
 * same result as Amp's private calls on chats, Spaces and Puck conversations. A missing thread exits 1 with wording that
 * differs per command; `delete` reports success for one already gone. A title or label goes after `--`, so one that starts with
 * "-" is not read as an option.
 */
const GONE = /\bthread\b[^\n]*\b(not found|does not exist)\b/i;
const quiet = () => {};
export const threadCommands = {
  archive: (id: string) => amp(['threads', 'archive', id], { gone: GONE }).then(quiet),
  unarchive: (id: string) => amp(['threads', 'archive', '--unarchive', id], { gone: GONE }).then(quiet),
  rename: (id: string, title: string) => amp(['threads', 'rename', id, '--', title], { gone: GONE }).then(quiet),
  label: (id: string, label: string) => amp(['threads', 'label', id, '--', label], { gone: GONE }).then(quiet),
  remove: (id: string) => amp(['threads', 'delete', id], { gone: GONE }).then(quiet),
};

const THREAD_RE = /T-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Identity only, never a receipt. Accept a whole destination or a flat ID
 * acknowledgment, not a stream, diagnostic, or agent response containing IDs. */
export function workerSubmission(stdout: string): { thread: string; message?: string } | undefined {
  const out = stdout.trim();
  const threadID = /^T-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  const bare = out.replace(/^https:\/\/ampcode\.com\/threads\//, '');
  if (threadID.test(bare)) return { thread: bare };
  if (!out.startsWith('{')) return;
  let ack: Record<string, unknown>;
  try { ack = JSON.parse(out); } catch { return; }
  // No accepted value contains a colon. Reject duplicate keys before relying
  // on JSON.parse's last value, including escaped spellings of the same key.
  if (out.split(':').length !== Object.keys(ack).length + 1) return;
  let thread: string | undefined, message: string | undefined;
  for (const [key, value] of Object.entries(ack)) {
    if (key === 'threadID' || key === 'threadId') {
      if (typeof value !== 'string' || !threadID.test(value) || (thread && thread !== value)) return;
      thread = value;
    } else if (key === 'messageID' || key === 'messageId' || key === 'protocolMessageID') {
      // An integer row key is not a submission ID.
      if (key === 'messageId' && Number.isSafeInteger(value) && typeof ack.protocolMessageID === 'string') continue;
      if (typeof value !== 'string' || !/^M-[\w-]+$/.test(value) || (message && message !== value)) return;
      message = value;
    } else return;
  }
  if (thread) return { thread, message };
}

/** The CLI refuses session tokens in AMP_API_KEY. Give this one child a
 * private snapshot, never the mutable login in the user's home. */
export async function privateOrbStart(text: string, cwd: string, thread?: string, beforeSpawn?: () => void) {
  await ownLoginCurrent();
  const e = workerEnv();
  const args = thread ? ['threads', 'continue', thread, '-ox', text] : ['--visibility', 'private', '-ox', text, '--no-archive-after-execute'];
  if (e.AMP_API_KEY) {
    beforeSpawn?.();
    return run(args, { cwd, timeoutMs: 120_000 }, e);
  }
  if (!LOCAL_AUTH || !e.HOME || e.HOME === process.env.HOME || e.AMP_API_KEY || !e.XDG_DATA_HOME ||
      path.dirname(e.HOME) !== PATHS.state || !path.basename(e.HOME).startsWith('verified-cli-')) throw Error('Expected pinned CLI');
  const dir = path.join(e.XDG_DATA_HOME, 'amp');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(file, JSON.stringify({ 'apiKey@https://ampcode.com/': accountToken() }), { flag: 'wx', mode: 0o600 });
  try {
    beforeSpawn?.();
    return await run(args, { cwd, timeoutMs: 120_000 }, e);
  } finally { fs.rmSync(file, { force: true }); }
}

/** A folder with no Git remote, so a new orb chat gets no project (Part A). */
function emptyDir() {
  const d = path.join(PATHS.home, 'empty');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export type NewChatOptions = { project?: string; space?: string; model?: string; effort?: string; fast?: boolean; attach?: string[] };
function newChatArgs(o: NewChatOptions) {
  const a: string[] = [];
  if (o.project) a.push('--project', o.project);
  if (o.space) a.push('--space', o.space);
  if (o.model) a.push('--model', o.model);
  if (o.model && o.effort) a.push('--effort', o.effort);
  if (o.fast) a.push('--fast');
  for (const f of o.attach ?? []) a.push('--attach', f);
  return a;
}

/** New chat in an orb: no project unless one is given. Returns at once with the thread ID. */
export async function newOrbChat(text: string, o: NewChatOptions = {}): Promise<string> {
  const out = await amp(['-ox', text, '--no-archive-after-execute', ...newChatArgs(o)], { cwd: emptyDir(), timeoutMs: 120_000 });
  const id = THREAD_RE.exec(out)?.[0];
  if (!id) throw new Error(VERIFIED_AUTH ? 'Account CLI returned no thread ID; outcome unknown' : `No thread ID in: ${out.slice(0, 200)}`);
  return id;
}

/**
 * New chat on a runner on this Mac (the client's own, or Amp's app's: server/runner.ts), in one of its folders.
 * `amp -x` runs until the first turn ends, so this resolves as soon as the stream names the thread and lets the
 * process finish on its own.
 */
export async function newRunnerChat(text: string, dir: string, labels: string[] = [], o: NewChatOptions = {}, id = RUNNER_ID): Promise<string> {
  await ownLoginCurrent();
  return runnerChat(text, dir, labels, o, id);
}
function runnerChat(text: string, dir: string, labels: string[], o: NewChatOptions, id: string): Promise<string> {
  const args = ['-x', text, '--executor', `runner:${id}`, '--runner-dir', dir, '--no-archive-after-execute', '--stream-json', ...newChatArgs({ ...o, attach: [] })];
  for (const l of labels) args.push('--label', l);
  return new Promise((resolve, reject) => {
    const e = env();
    const p = spawn(AMP_BIN, args, { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] });
    if (VERIFIED_AUTH) trackAccountChild(p);
    let buf = '';
    let err = '';
    let done = false;
    p.stdout.on('data', (d) => {
      buf += d;
      const id = !done && THREAD_RE.exec(buf)?.[0];
      if (id) {
        if (VERIFIED_AUTH) {
          try { accountToken(); } catch (e) { reject(e); return; }
        }
        done = true;
        (VERIFIED_AUTH ? ownLoginCurrent() : Promise.resolve()).then(() => resolve(id), reject);
      }
      if (buf.length > 1 << 20) buf = buf.slice(-4096);
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', e => {
      if (VERIFIED_AUTH) { logCliFailure(`amp -x could not start (${AMP_BIN})`, e.message); void confirmAccount('CLI could not start'); reject(Object.assign(new Error('Account CLI failed'), { status: 502 })); }
      else reject(e);
    });
    p.on('close', (code) => {
      if (VERIFIED_AUTH && code !== 0) { logCliFailure(`amp -x exited ${code}${e.AMP_API_KEY ? "" : " (own login)"}`, err, e.AMP_API_KEY); void confirmAccount(`CLI amp -x exited ${code}`); reject(Object.assign(new Error('Account CLI failed; the chat may or may not have started'), { status: 502 })); return; }
      if (!done) reject(new Error(VERIFIED_AUTH ? 'Account CLI returned no thread ID; outcome unknown' : `amp -x exited ${code}: ${err.trim().slice(0, 500)}`));
    });
  });
}

/** The folders in `amp runner dirs list` output. */
export const parseDirs = (out: string) =>
  out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().replace(/\s+\(.*\)$/, ''))
    .filter(Boolean)
    .map((d) => d.replace(/^~(?=\/)/, process.env.HOME ?? '~'));

export const runner = {
  async dirs(id = RUNNER_ID): Promise<string[]> {
    try {
      return parseDirs(await amp(['runner', 'dirs', 'list', '--runner-id', id]));
    } catch {
      return [];
    }
  },
  add: (dir: string, id = RUNNER_ID) => amp(['runner', 'dirs', 'add', '--runner-id', id, dir]),
  remove: (dir: string) => amp(['runner', 'dirs', 'remove', '--runner-id', RUNNER_ID, dir]),
};

/** The verified credential owner in either authenticated mode, otherwise the legacy saved CLI label. */
export async function currentUserId(): Promise<string | null> {
  if (VERIFIED_AUTH) return accountUserId();
  const out = await amp(['account', 'list']).catch(() => '');
  return /^\*.*\((user_[A-Za-z0-9]+)\)/m.exec(out)?.[1] ?? null;
}
