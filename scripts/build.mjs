// Builds the client into one folder: ui/ (static), server.mjs (bundled server), and its own last-good launcher.
// Output: $CUE_BUILD_OUT, or dist/.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

// A helper from before the rename to Cue deploys this with AMC_* names (AMC_BUILD_OUT): they count when the CUE_
// name is unset, as in server/env.ts.
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('AMC_') && process.env[`CUE_${k.slice(4)}`] === undefined) process.env[`CUE_${k.slice(4)}`] = v;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const inspection = args[0] === '--read-only';
if (args.length && !(inspection && (args.length === 1 || (args.length === 3 && args[1] === '--thread' &&
    /^T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args[2]))))) {
  throw Error('Expected pnpm build [--read-only [--thread T-<uuid>]]');
}
const out = path.resolve(root, process.env.CUE_BUILD_OUT ?? 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

delete process.env.CUE_BASE;
delete process.env.AMC_BASE;
await viteBuild({
  configFile: path.join(root, 'vite.config.ts'),
  root: path.join(root, 'ui'),
  ...(inspection && { resolve: { alias: { './main.ts': path.join(root, 'ui/inspection.ts') } } }),
  base: '/',
  logLevel: 'warn',
  build: { outDir: path.join(out, 'ui'), emptyOutDir: true },
  // Chrome's on-device voice only in a browser copy that asks for it (the orb's live Cue); the Mac app keeps Mac voice.
  define: { 'import.meta.env.VITE_CUE_BROWSER_SPEECH': process.env.CUE_BROWSER_SPEECH === '1' },
});

await esbuild({
  entryPoints: [path.join(root, inspection ? 'server/inspection.ts' : 'server/main.ts')],
  // A scoped trial must not fall back to an account list if its launch environment changes.
  ...(inspection && { define: { 'process.env.CUE_INSPECTION_SCOPE': JSON.stringify(args[2] ?? 'recent') } }),
  outfile: path.join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // Native/platform binaries load from the checkout's node_modules, not the server bundle.
  external: ['vite', 'bufferutil', 'utf-8-validate', '@anthropic-ai/claude-agent-sdk', 'better-sqlite3'],
  banner: { js: "import { createRequire as __cueRequire } from 'node:module'; const require = __cueRequire(import.meta.url);" },
  logLevel: 'warning',
});

let sha = '';
try {
  sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
} catch {}
// One hash of every file in ui/: open pages reload only when it changes, not on a docs-only or server-only push.
const uiHash = crypto.createHash('sha256');
const uiDir = path.join(out, 'ui');
for (const f of fs.readdirSync(uiDir, { recursive: true }).map(String).sort()) {
  const p = path.join(uiDir, f);
  if (fs.statSync(p).isFile()) uiHash.update(f + '\0').update(fs.readFileSync(p)).update('\0');
}
fs.writeFileSync(path.join(out, 'build.json'), JSON.stringify({ sha, builtAt: new Date().toISOString(), uiHash: uiHash.digest('hex').slice(0, 16) }, null, 2) + '\n');

// The way back that a later ship cannot change: run this build alone on port 4316.
fs.writeFileSync(
  path.join(out, 'launch-last-good.command'),
  `#!/bin/sh
# Starts this build on its own port, without the live app's server. Use it when the live app is broken.
cd "$(dirname "$0")"
export CUE_MODE=live CUE_LAST_GOOD=1 PORT=4316 PATH="${process.execPath.replace(/\/node$/, '')}:$PATH"
(sleep 1.5; open http://127.0.0.1:4316/) &
exec node server.mjs
`,
  { mode: 0o755 },
);
// External packages resolve from the checkout this build came from (the live checkout in a deploy).
fs.symlinkSync(path.join(root, 'node_modules'), path.join(out, 'node_modules'));
console.log(`built ${out}`);
