import fs from 'node:fs';
import path from 'node:path';
import { INSTANCE, LIVE_PORT, PATHS } from '../server/config.ts';
import { jobPath, LABEL_PREFIX, writeJob } from '../server/supervisor.ts';

const amp = process.argv[2];
if (process.argv.length !== 4 || !['--read-only', '--live'].includes(process.argv[3])) throw Error('Expected an explicit trial mode');
const inspection = process.argv[3] === '--read-only';
if (!/^trial-[a-f0-9]{10}$/.test(INSTANCE) || !process.env.HOME ||
    PATHS.home !== path.join(process.env.HOME, `.cue-${INSTANCE}`) ||
    !Number.isInteger(LIVE_PORT) || LIVE_PORT < 10240 || LIVE_PORT > 65535 || !path.isAbsolute(amp) ||
    fs.existsSync(PATHS.launchd)) throw Error('Expected a new isolated trial');

const runner = `cue-${INSTANCE}`;
const env = { PATH: jobPath(), HOME: process.env.HOME, CUE_HOME: PATHS.home, CUE_INSTANCE: INSTANCE };
fs.mkdirSync(PATHS.state, { mode: 0o700 });
if (!inspection) writeJob({
  label: `${LABEL_PREFIX}.runner`, program: amp, args: ['--no-tui', '--no-serve-cwd', '--runner-id', runner],
  cwd: PATHS.home, env, keepAlive: 'always',
});
writeJob({
  label: `${LABEL_PREFIX}.server`, program: process.execPath, args: [path.join(PATHS.home, 'launcher.mjs')],
  cwd: PATHS.home, keepAlive: 'always',
  env: { ...env, CUE_MODE: 'live', CUE_PINNED: '1', CUE_LOCAL_AUTH: '1', PORT: String(LIVE_PORT),
    ...(inspection ? { CUE_SENDING: '0' } : { CUE_RUNNER_ID: runner }) },
});
