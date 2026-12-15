import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// Exercise the shell command, helper subprocess and actual server startup. Only the build, service manager
// and Amp transport are fakes. The temporary Git remote is local and no account environment is inherited.
test('M1: an old launcher cannot start unrestricted Cue, and the trial checks configuration before auth', t => {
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
  for (const file of ['observe.mjs', 'workload.ts']) fs.copyFileSync(`scripts/${file}`, path.join(repo, 'scripts', file));
  fs.writeFileSync(path.join(repo, 'scripts/observe.ts'), `import './transport.ts';\n` + fs.readFileSync('scripts/observe.ts', 'utf8'));
  fs.writeFileSync(path.join(repo, 'scripts/transport.ts'), `import fs from 'node:fs';
    if (process.env.CUE_SENDING !== '0' || process.env.CUE_HOME !== ${JSON.stringify(path.join(root, '.local/state/cue-m3/app'))}) throw Error('wrong profile');
    globalThis.fetch = async (_, init) => {
      const {method} = JSON.parse(init.body);
      fs.appendFileSync(${JSON.stringify(log)}, method+'\\n');
      const result = { getUserInfo: {id:'user_test'}, listThreads: {threads:[{id:'T-1',creatorUserID:'user_test',created:1}]},
        listSidebarRecentThreads: {recentThreads:[],recentThreadsHasMore:false}, getThreadMessagesPage: {messages:[{role:'user'}],nextMessageIndex:null} }[method];
      if (!result) throw Error('unexpected call');
      return Response.json({ok:true,result});
    };`);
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
  const launch = (args: string[], valid = false, old = false) => {
    fs.writeFileSync(log, '');
    const result = spawnSync('bash', [old ? 'scripts/old.sh' : 'scripts/update-live-cue.sh', ...args], { cwd: repo, env, timeout: 15000, encoding: 'utf8' });
    assert.ifError(result.error);
    const requests = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(s => JSON.parse(s));
    assert.deepEqual(requests, valid ? [['getUserInfo', null, state], ['listThreads', [worker], state]] : [], result.stderr);
    assert.equal(result.status, valid ? 0 : 1, result.stderr);
    assert(!fs.existsSync(path.join(root, '.local/state/cue')), 'must not open the unrestricted profile');
  };
  const args = ['origin/cue-next', '--trial'];
  // The main launcher dropped the second argument when forming the service command.
  script(path.join(repo, 'scripts/old.sh'), `amp orb service start account-portal --cwd "$CUE_LIVE_DIR" --command "CUE_PORTAL_OWNER_ID=$AMP_USER_ID node scripts/account-helper.mjs"`);
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\nscripts/old.sh\n');
  launch(args);
  for (const invalid of ['{', '{}', '{"workers":[],"limit":2}', '{"workers":["*"],"limit":2}']) {
    fs.writeFileSync(path.join(state, 'trial.json'), invalid);
    launch(args);
  }
  fs.writeFileSync(path.join(state, 'trial.json'), JSON.stringify({ workers: [worker], limit: 1 }));
  launch(args, true);
  git('branch', 'cue-next-t1');
  launch(['origin/cue-next-t1', '--trial'], true);
  git('checkout', '-b', 'other');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '--no-gpg-sign', '-m', 'other');
  launch(['origin/other', '--trial']);
  launch(args, false, true);
  launch(['origin/cue-next']);
  launch([]);
  launch([...args, 'extra']);
  const observe = () => spawnSync('bash', ['scripts/update-live-cue.sh', 'origin/cue-next', '--observe'], {
    cwd: repo, env: { ...env, CUE_SENDING: '1', CUE_HOME: state, CUE_COORDINATOR_OPERATIONS: '1' }, timeout: 15000, encoding: 'utf8' });
  const result = observe();
  assert.equal(result.status, 0, result.stderr);
  const sample = JSON.parse(fs.readFileSync(path.join(root, '.local/state/cue-m3/sample-1.json'), 'utf8'));
  assert.equal(sample.status, 501);
  assert.equal(sample.calls.getUserInfo, 1);
  assert.equal(sample.calls.getThreadMessagesPage, 1);
  fs.writeFileSync(log, '');
  assert.equal(observe().status, 1);
  assert.equal(fs.readFileSync(log, 'utf8'), '');
});
