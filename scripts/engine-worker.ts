import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { accountEnv, initializeAccountAuth } from '../server/account-auth.ts';
import { denied, seal, trial } from '../server/trial.ts';

const action = process.argv[2];
const dir = process.env.CUE_TRIAL_DIR;
if (!trial || !dir || process.argv.length !== 3 || !['--init', '--create', '--space', '--dialog', '--history', '--archive'].includes(action)) denied();
if (action === '--init') process.exit(0);
const file = path.join(dir, 'trial.json');
const { record, signature } = JSON.parse(fs.readFileSync(file, 'utf8'));
if (signature !== seal(record)) denied();
const creating = ['--create', '--space', '--dialog'].includes(action);
if (creating) {
  if (trial.readOnly || record.created.some((entry: { action: string }) => entry.action === action)) denied();
  fs.writeFileSync(path.join(dir, `creating-${action}`), action, { flag: 'wx' });
}
if (action === '--archive' && trial.readOnly) denied();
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

if (creating) {
  const save = (entry: object) => {
    record.created.push({ ...entry, action });
    const temp = path.join(dir, 'created.json');
    fs.writeFileSync(temp, JSON.stringify({ record, signature: seal(record) }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  };
  let space: string | undefined;
  if (action === '--space') {
    trial.write();
    const title = 'Cue install review';
    const response = JSON.parse(run(['spaces', 'create', title, '--project', 'ClaytonFarr/cue', '--shared-with', 'only-me', '--json']));
    if (!/^T-[a-f0-9-]{36}$/.test(response.threadID)) denied();
    space = response.threadID;
    save({ kind: 'createSpace', id: space, title, response });
  }
  const goal = space ? 'Review the update instructions. Ask whether to emphasize automatic updates or manual rollback. After my answer, ask a separate question about whether to include Terminal commands or app controls. Wait again before drafting.'
    : action === '--dialog' ? 'Review README headings. Use ask_user_choice to ask me to pick between Get Started and Quick Start. Leave the dialog waiting for me.'
    : 'Review the Get Started section. Ask whether to lead with the sample data or Mac install. After my answer, ask a separate question about whether to put system requirements before or after the steps. Wait again before drafting.';
  const task = `Prepare a short alternative passage for the Cue README. ${goal} Explain each tradeoff in one sentence and mark the thread waiting for input. Stop for each answer. Give the draft here. Do not change files, contact anyone or launch other threads.`;
  trial.write();
  const out = run(['-ox', task, '--no-archive-after-execute', '--project', 'ClaytonFarr/cue', '--model', 'openai/gpt-6.2-sol', '--visibility', 'private', ...(space ? ['--space', space] : [])]);
  const ids = out.match(/T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/g);
  if (!ids || new Set(ids).size !== 1) throw Error('Unclear creation response. Stop.');
  save({ kind: 'createWorker', id: ids[0], response: out, space });
  console.log('Created', ids[0]);
} else {
  for (const id of [...trial.workers, ...trial.spaces.keys()]) {
    if (action === '--archive') {
      trial.write();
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
