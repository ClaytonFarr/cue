/** Commands for the self-update path (server/deploy.ts, server/install.ts). shaper/core/run.ts is the parked Shaper's own copy. */
import { spawn } from 'node:child_process';

export type RunResult = { code: number; out: string };

/** Runs a command; never throws for a non-zero exit. */
export function run(cmd: string, args: string[], cwd: string, env: Record<string, string | undefined> = {}, timeoutMs = 15 * 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.on('error', (e) => (clearTimeout(t), resolve({ code: -1, out: String(e) })));
    p.on('close', (code) => (clearTimeout(t), resolve({ code: code ?? -1, out: out.trim() })));
  });
}

export const git = (cwd: string, ...args: string[]) => run('git', args, cwd);

/** Like git, but throws with the output on failure. */
export async function gitOk(cwd: string, ...args: string[]) {
  const r = await git(cwd, ...args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out.slice(0, 1500)}`);
  return r.out;
}

/** Serializes work on one resource, such as the live checkout (ships and deploys take turns). */
const chains = new Map<string, Promise<unknown>>();
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next.catch(() => {}));
  return next;
}
