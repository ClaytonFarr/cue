/** Offline only. Never call the real installer tools, launchd, account or app. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test('upgrade cleanup verifies two quiet lists and leaves other instances alone', async () => {
  process.env.CUE_RUNNER_ID = 'fixture';
  const { stopUpgradeJobs } = await import('./upgrade-jobs.ts');
  const header = 'PID\tStatus\tLabel\n-\t0\tcom.cue.other.server\n';
  const lists = [header + '-\t0\tcom.cue.runner\n123\t0\tcom.cue.server\n', header,
    header + '-\t-9\tcom.cue.voice\n-\t0\tcom.cue.preview.d-12\n', header, header];
  const stopped: string[] = [];
  await stopUpgradeJobs(([command, target]) => {
    if (command === 'list') return lists.shift()!;
    assert.equal(command, 'bootout');
    stopped.push(path.basename(target));
    return '';
  }, 'com.cue');
  assert.deepEqual(stopped, ['com.cue.server', 'com.cue.runner', 'com.cue.voice', 'com.cue.preview.d-12']);
  assert.equal(lists.length, 0);
  await assert.rejects(stopUpgradeJobs(() => '', 'com.cue'), /Cannot verify/);
});

test('installer shell cleans up upgrade failures through stability check, not successful or routine installs', t => {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'installer-shell-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'scripts', 'shell/mac', 'app/Contents/MacOS', 'builds/fixture']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.copyFileSync('scripts/mac.sh', path.join(root, 'scripts/mac.sh'));
  fs.symlinkSync('fixture', path.join(root, 'builds/current'));
  fs.writeFileSync(path.join(root, 'fake-login'), 'apiKey@fixture');
  function stub(name: string, body: string) {
    fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  }
  for (const name of ['xcode-select', 'xcrun', 'amp', 'sleep']) stub(`bin/${name}`, 'exit 0');
  stub('bin/pgrep', 'exit 1');
  stub('bin/git', 'echo fixture');
  stub('bin/sw_vers', 'echo 26.2');
  stub('bin/pnpm', `if [ "$1" = install-app ]; then echo "$*" >> actions; [ "$FAIL" != health ]; fi`);
  stub('bin/node', `case "$*" in
    *upgrade-jobs.ts*) echo cleanup >> actions ;;
    *JSON.parse*) echo fixture ;;
  esac`);
  stub('bin/curl', 'echo fixture');
  stub('bin/seq', 'echo 1');
  stub('shell/mac/build.sh', 'if [ "$1" = --print-dest ]; then echo "$HOME/app"; else [ "$FAIL" != build ]; fi');
  stub('app/Contents/MacOS/Cue', 'echo com.cue.fixture.server: running');
  stub('bin/open', `echo open >> actions
    [ "$FAIL" != open ] || exit 1
    if [ "$FAIL" != stability ]; then touch -t 203701010000 builds/fixture/.start-ok; fi`);
  const args = ['--upgrade-profile', '/offline backup', 'digest', 'record', 'journal'];
  for (const [fail, upgrade] of [['health', true], ['build', true], ['open', true], ['stability', true], ['', true], ['', false], ['build', false]] as const) {
    const log = path.join(root, 'actions');
    fs.writeFileSync(log, '');
    fs.rmSync(path.join(root, 'builds/fixture/.start-ok'), { force: true });
    const result = spawnSync('/bin/sh', ['scripts/mac.sh', 'install', ...(upgrade ? args : [])], {
      cwd: root, encoding: 'utf8', timeout: 5000,
      env: { HOME: root, PATH: `${root}/bin:/usr/bin:/bin`, FAIL: fail, CUE_HOME: root, CUE_INSTANCE: 'fixture',
        CUE_CLI_SECRETS: path.join(root, 'fake-login'), CUE_LIVE_PORT: '4401', CUE_RUNNER_ID: 'fixture', CUE_REOPEN: '1' },
    });
    const actions = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(result.status, fail ? 1 : 0, `${fail}: ${result.stdout} ${result.stderr}`);
    assert.equal(actions[0], upgrade ? `install-app ${args.join(' ')}` : 'install-app');
    assert.equal(actions.includes('cleanup'), Boolean(upgrade && fail));
    assert.equal(actions.filter(a => a === 'open').length, upgrade && ['health', 'build'].includes(fail) ? 0 : 1);
    if (fail === 'stability') assert.match(result.stderr, /did not stabilize/);
  }
});
