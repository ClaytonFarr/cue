// The preview child receives no inherited account credentials or personal HOME.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const scratch = path.join(root, '.amp/in/orb-backup');
fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
const isolated = process.argv.includes('--isolated');
const home = isolated ? fs.mkdtempSync(path.join(scratch, 'preview-test-')) : path.join(scratch, 'preview-home');
if (isolated) process.once('exit', () => fs.rmSync(home, { recursive: true, force: true }));
else fs.mkdirSync(home, { recursive: true, mode: 0o700 });
const env = { HOME: home, PATH: process.env.PATH ?? '', NODE_ENV: 'development' };
for (const key of ['PORT', 'PUBLIC_URL', 'CUE_PREVIEW_OWNER_ID']) {
  if (process.env[key]) env[key] = process.env[key];
}
// In an Amp orb, the owner defaults to the orb's own user.
env.CUE_PREVIEW_OWNER_ID ||= process.env.AMP_USER_ID;
const child = spawn(process.execPath, ['--import', 'tsx', 'server/preview.ts'], { cwd: root, env, stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 1));
child.on('error', () => process.exit(1));
