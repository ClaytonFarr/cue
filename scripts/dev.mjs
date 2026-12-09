// pnpm dev: the client against your own Amp account, in the same verified mode as the Mac app's helper
// (server/install.ts). Its own home, ~/.cue-dev, so it never shares the Mac app's records or their lock. That helper exits 0 to restart itself, after a sign-in or to retry the Amp key; this starts it again.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Home's saved work needs better-sqlite3. Say so now, rather than open a page that can't load it.
try {
  const Database = createRequire(import.meta.url)('better-sqlite3');
  new Database(':memory:').close();
} catch (e) {
  console.error(`Cue can't start: its database module (better-sqlite3) did not install.
  ${String(e?.message ?? e).split('\n')[0]}
Use Node 24, or 22.14 or later in 22.x (node -v shows ${process.version}), then run: rm -rf node_modules && pnpm install`);
  process.exit(1);
}

let child;
let stopping = false;
// Ctrl-C already reaches the helper (same process group); forwarding it again would kill it before its exit handlers.
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; child?.kill('SIGTERM'); });
function start() {
  child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { CUE_HOME: path.join(os.homedir(), '.cue-dev'), ...process.env, CUE_LOCAL_AUTH: '1' },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    if (code === 0 && !stopping) return start();
    process.exit(stopping ? 0 : code ?? 1);
  });
}
start();
