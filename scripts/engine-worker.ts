import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { accountEnv, initializeAccountAuth } from '../server/account-auth.ts';
import { denied, seal, trial } from '../server/trial.ts';

const action = process.argv[2];
const dir = process.env.CUE_TRIAL_DIR;
if (!trial || !dir || process.argv.length !== 3 || !['--create', '--history', '--archive'].includes(action)) denied();
if (action === '--create' && trial.workers.size) denied();
if (action !== '--history') trial.write();
await initializeAccountAuth();
function run(args: string[]) {
  const result = spawnSync('amp', args, { env: accountEnv(), cwd: dir, encoding: 'utf8', timeout: 120000, maxBuffer: 16 << 20 });
  if (result.status !== 0) {
    const detail = (result.stderr || result.error?.message || '').replaceAll(accountEnv().AMP_API_KEY!, '[redacted]')
      .replace(/[A-Za-z0-9._~-]{24,}/g, '[redacted]').slice(-500);
    throw Error(`Trial ${action} exited ${result.status}. Check before retrying. ${detail}`);
  }
  return result.stdout;
}

if (action === '--create') {
  fs.writeFileSync(path.join(dir, 'creating'), action, { flag: 'wx' });
  const task = `Review the Cue README's Get Started section for a first-time Mac user. Prepare a short alternative opening. Before drafting, ask me whether to lead with the sample data or the Mac install. Explain the tradeoff in one sentence, mark the thread waiting for input and stop for my answer. After I answer, give me the proposed opening here. Do not change files, use dialogs, contact anyone or launch other threads.`;
  const out = run(['-ox', task, '--no-archive-after-execute', '--project', 'ClaytonFarr/cue', '--model', 'openai/gpt-6.2-sol']);
  const ids = out.match(/T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/g);
  if (!ids || new Set(ids).size !== 1) throw Error('Unclear creation response. Stop.');
  const record = { created: [{ kind: 'createWorker', id: ids[0], response: out }], readOnly: false };
  const temp = path.join(dir, 'created.json');
  fs.writeFileSync(temp, JSON.stringify({ record, signature: seal(record) }), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, path.join(dir, 'trial.json'));
  console.log('Created', ids[0]);
} else {
  for (const id of trial.workers) {
    if (action === '--archive') {
      run(['threads', 'archive', id]);
      console.log('Archived', id);
    } else {
      const history = JSON.parse(run(['threads', 'export', id]));
      if (history.id !== id) denied();
      const file = path.join(dir, `${id}-${Date.now()}.json`);
      fs.writeFileSync(file, JSON.stringify(history), { flag: 'wx', mode: 0o600 });
      console.log(file);
    }
  }
}
