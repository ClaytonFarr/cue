import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// M1 review control (offline): replays the unchanged f2e4386 updater against this checkout's helper.
// Use local Git history and a local remote. Fake the build, service manager and Amp transport.
test('M1 review: the unchanged f2e4386 updater makes no Amp request against the fixed helper', t => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/trial-launch-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const worker = 'T-11111111-1111-1111-1111-111111111111';
  const live = path.join(root, 'live'), repo = path.join(root, 'repo'), bin = path.join(root, 'bin');
  const state = path.join(root, '.local/state/cue-trial'), log = path.join(root, 'requests');
  for (const dir of [repo, bin, state, path.join(repo, 'scripts')]) fs.mkdirSync(dir, { recursive: true });
  const env = { HOME: root, PATH: `${bin}:/usr/bin:/bin`, AMP_USER_ID: 'user_test', CUE_LIVE_DIR: live,
    CUE_ACCOUNT_ACCESS_TOKEN: 'fake', PORT: '0', PUBLIC_URL: 'https://helper.test' };
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const script = (file: string, body: string) => fs.writeFileSync(file, `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
  script(path.join(bin, 'pnpm'), `ln -sfn '${path.resolve('node_modules')}' node_modules`);
  script(path.join(bin, 'amp'), `[[ $1 == orb && $2 == service && $3 == start ]] || exit 90
    while [[ $# -gt 0 ]]; do case $1 in --cwd) cd "$2";; --command) exec bash -c "$2";; esac; shift; done; exit 91`);
  fs.cpSync('server', path.join(repo, 'server'), { recursive: true });
  for (const file of ['scripts/update-live-cue.sh', 'scripts/account-helper.mjs', 'package.json']) fs.copyFileSync(file, path.join(repo, file));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\ndist/\n');
  fs.writeFileSync(path.join(repo, 'scripts/build.mjs'), `import fs from 'node:fs'; const ui = process.env.CUE_BUILD_OUT + '/ui'; fs.mkdirSync(ui,{recursive:true}); fs.writeFileSync(ui+'/index.html','');`);
  const main = path.join(repo, 'server/main.ts');
  fs.writeFileSync(main, `import './offline.ts';\n` + fs.readFileSync(main, 'utf8'));
  fs.writeFileSync(path.join(repo, 'server/offline.ts'), `import fs from 'node:fs';
    globalThis.fetch = async (_, init) => {
      const {method,params} = JSON.parse(init.body);
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([method,params.threadIDs,process.env.CUE_TRIAL_DIR])+'\\n');
      if (method === 'getUserInfo') return Response.json({ok:true,result:{id:'user_test'}});
      process.exit(0);
    };`);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  git('init', '-b', 'cue-next'); git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-m', 'trial');
  git('remote', 'add', 'origin', repo);
  const launch = (args: string[], old: boolean) => {
    fs.writeFileSync(log, '');
    const result = spawnSync('bash', [old ? 'scripts/old.sh' : 'scripts/update-live-cue.sh', ...args], { cwd: repo, env, timeout: 15000, encoding: 'utf8' });
    assert.ifError(result.error);
    const requests = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
    assert.deepEqual(requests, old ? [] : [['getUserInfo', null, state], ['listThreads', [worker], state]], result.stderr);
    assert.equal(result.status, old ? 1 : 0, result.stderr);
    if (old) assert.match(result.stderr, /This helper requires --trial/);
    assert(!fs.existsSync(path.join(root, '.local/state/cue')), 'must not open the unrestricted profile');
  };
  const args = ['origin/cue-next', '--trial'];
  // The f2e4386 updater dropped --trial when it formed the service command (the 03:23 UTC incident).
  const updater = execFileSync('git', ['show', 'f2e4386ce60b2e985d18ef119f4464c67e42f771:scripts/update-live-cue.sh'], { env });
  fs.writeFileSync(path.join(repo, 'scripts/old.sh'), updater, { mode: 0o755 });
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\nscripts/old.sh\n');
  fs.writeFileSync(path.join(state, 'trial.json'), JSON.stringify({ workers: [worker], limit: 1 }));
  launch(args, true);
  launch(['origin/cue-next'], true);

  // Builder's independent boundary check: bypass the helper and omit the trial directory.
  const direct = spawnSync(process.execPath, ['--import', 'tsx', 'server/main.ts', '--trial'], {
    cwd: live, timeout: 10000, encoding: 'utf8',
    env: { ...env, CUE_ACCOUNT_AUTH: '1', CUE_MODE: 'dev', CUE_ACCOUNT_HOME: root, CUE_HOME: path.join(root, 'app'), CUE_PORTAL_OWNER_ID: 'user_test' },
  });
  assert.ifError(direct.error);
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, /Outside the Cue trial allowlist/);
  assert.equal(fs.readFileSync(log, 'utf8'), '');
  launch(args, false);
});
