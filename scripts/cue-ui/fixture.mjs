// Exercise the built UI with the normal helper and only synthetic upstream services.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

export async function withCue(home, exercise, inspection = false) {
  assert(fs.existsSync('dist/ui/index.html'), 'Run pnpm build first');
  assert.equal(path.dirname(fs.realpathSync(home)), fs.realpathSync('.amp/in/orb-backup'));
  const cli = path.join(home, 'amp');
  if (!fs.existsSync(cli)) fs.writeFileSync(cli, `#!/bin/sh
case "$*" in
  'projects list --json'|'threads search '*) echo '[]' ;;
  'threads archive T-reading-'*) exit 0 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700, flag: 'wx' });
  if (inspection && fs.existsSync(path.join(home, 'login'))) {
    const dir = path.join(home, '.local/share/amp');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ 'apiKey@https://ampcode.com/': 'fake-cue-only' }));
  }
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', './scripts/fixtures/cue-amp.ts',
    inspection ? 'server/inspection.ts' : 'server/main.ts'], {
    env: { HOME: home, PATH: home, TMPDIR: home, PORT: String(port), CUE_UI_DIR: path.resolve('dist/ui'),
      FIXTURE_START: String(Date.now()), CUE_LOCAL_AUTH: '1', CUE_KEYCHAIN_SERVICE: 'cue-test-only',
      AMP_API_KEY: 'fake-cue-only', CUE_AMP_BIN: cli, CUE_RUNNER_ID: 'fake-runner', CUE_PK_KEY: 'fake-publishable' },
    stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000,
  });
  const exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', data => logs += data);
  try {
    for (let i = 0; !logs.includes(` on ${origin}/`); i++) {
      assert(i < 300 && child.exitCode === null && !child.signalCode, 'Fixture helper failed to start');
      await wait(50);
    }
    await exercise(origin);
  } finally {
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null], logs);
  }
}
