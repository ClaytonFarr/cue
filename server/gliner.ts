import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { APP_ROOT, MODE, PATHS } from './config.ts';
import type { Score } from './model-router.ts';

// One in-flight request. Never queue drafts or let a late result answer a later request.
export function localScorer(directory: string): Score {
  const python = path.join(directory, 'env/bin/python');
  const script = path.join(MODE === 'live' ? PATHS.live : APP_ROOT, 'scripts/gliner.py');
  function start() {
    const child = spawn(python, ['-I', script, directory], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    function stop() {
      if (worker?.child === child) worker = undefined;
      if (child.pid && child.exitCode === null && !child.killed) child.kill();
    }
    child.on('error', stop);
    child.stdin.on('error', stop);
    child.on('exit', stop);
    return { child, lines, stop };
  }
  let worker: ReturnType<typeof start> | undefined;
  let busy = false;
  let idle: NodeJS.Timeout | undefined;
  return async request => {
    if (busy || !existsSync(python)) return [];
    clearTimeout(idle);
    const active = worker ??= start();
    busy = true;
    const timeout = setTimeout(active.stop, 10_000);
    try {
      active.child.stdin.write(JSON.stringify(request) + '\n');
      const line = await active.lines.next();
      if (line.done || active !== worker) return [];
      const result = JSON.parse(line.value);
      return Array.isArray(result) ? result : [];
    } finally {
      clearTimeout(timeout);
      busy = false;
      idle = setTimeout(active.stop, 60_000).unref();
    }
  };
}
