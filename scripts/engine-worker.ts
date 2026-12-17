import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { accountEnv, initializeAccountAuth } from '../server/account-auth.ts';
import { denied, seal, spaceChild, trial } from '../server/trial.ts';

const action = process.argv[2];
const dir = process.env.CUE_TRIAL_DIR;
if (!trial || !dir || process.argv.length !== 3 || !['--init', '--prior', '--create', '--space', '--start', '--collect', '--dialog', '--history', '--archive'].includes(action)) denied();
if (action === '--init') process.exit(0);
const file = path.join(dir, 'trial.json');
const { record, signature } = JSON.parse(fs.readFileSync(file, 'utf8'));
if (signature !== seal(record)) denied();
const creating = ['--prior', '--create', '--space', '--dialog', '--collect'].includes(action);
const [space] = trial.spaces.keys();
if (action === '--collect' || action === '--start') {
  if (!space || trial.spaces.size !== 1 || trial.readOnly || trial.starts.size) denied();
}
if (creating && record.created.some((entry: { action: string }) => entry.action === action)) denied();
if (action === '--start' || (creating && action !== '--collect')) trial.beginCreation(action);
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

if (action === '--start') {
  const { threadSocket } = await import('../server/amp/threadSocket.ts');
  const socket = threadSocket(space);
  try {
    await socket.call(s => s.postSpace(`Start one new disposable worker in the ClaytonFarr/cue project on openai/gpt-6.2-sol. Do not search, message, edit or archive any existing threads. Do not answer for me or relay my answers. Give the worker this task: Review the README's Mac update instructions. Ask me directly whether to emphasize automatic updates or manual rollback. Explain the tradeoff, mark waiting for input and stop. After I answer, ask a separate question about Terminal commands or app controls and wait again. Then draft a short paragraph here. Do not change files, contact anyone or start other threads.`));
  } finally { socket.close(); }
} else if (creating) {
  const save = (entry: object) => {
    record.created.push({ ...entry, action });
    const temp = path.join(dir, 'created.json');
    fs.writeFileSync(temp, JSON.stringify({ record, signature: seal(record) }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
    trial.endCreation(action === '--collect' ? '--start' : action);
  };
  if (action === '--space') {
    trial.write();
    const title = 'Cue install review';
    const response = JSON.parse(run(['spaces', 'create', title, '--goal', 'Disposable README decision trial. Do not search, message, edit or archive any thread you did not start.', '--shared-with', 'only-me', '--json']));
    if (!/^T-[a-f0-9-]{36}$/.test(response.threadID)) denied();
    save({ kind: 'createSpace', id: response.threadID, title, response });
    console.log('Created private Space', response.threadID);
    process.exit(0);
  }
  if (action === '--collect') {
    const history = JSON.parse(run(['threads', 'export', space]));
    if (history.id !== space) denied();
    const blocks = history.messages.flatMap((m: any) => m.content);
    const calls = blocks.filter((b: any) => b.type === 'tool_use' && b.name === 'create_thread');
    if (calls.length !== 1) denied();
    const call = calls[0];
    const response = blocks.find((b: any) => b.type === 'tool_result' && b.toolUseID === call.id);
    const id = spaceChild(call, response);
    const child = JSON.parse(run(['threads', 'export', id]));
    if (child.id !== id || child.messages[0]?.meta?.fromExecutorThreadID !== space) denied();
    save({ kind: 'spaceStart', space, id, call, response });
    console.log('Verified Space start', id);
    process.exit(0);
  }
  const goal = action === '--prior' ? 'Ask whether the license belongs near the introduction or at the end. Wait for an answer.'
    : action === '--dialog' ? 'Review README headings. Use ask_user_choice to ask me to pick between Get Started and Quick Start. Leave the dialog waiting for me.'
    : 'Review the Get Started section. Ask whether to lead with the sample data or Mac install. After my answer, ask a separate question about whether to put system requirements before or after the steps. Wait again before drafting.';
  const task = `Prepare a short alternative passage for the Cue README. ${goal} Explain each tradeoff in one sentence and mark the thread waiting for input. Stop for each answer. Give the draft here. Do not change files, contact anyone or launch other threads.`;
  trial.write();
  const out = run(['-ox', task, '--no-archive-after-execute', '--project', 'ClaytonFarr/cue', '--model', 'openai/gpt-6.2-sol', '--visibility', 'private']);
  const id = /^https:\/\/ampcode\.com\/threads\/(T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(out.trim())?.[1];
  if (!id || trial.workers.has(id) || trial.spaces.has(id)) denied();
  save({ kind: 'createWorker', id, response: out });
  console.log('Created', id);
} else {
  if (action === '--archive') {
    for (const file of fs.readdirSync(dir)) {
      if (!file.startsWith('discussion-')) continue;
      const id = file.slice('discussion-'.length);
      const args = ['threads', 'archive', id];
      trial.cli(args); // Requires the signed discussion binding and takes the write gate.
      run(args);
      console.log('Archived discussion', id);
    }
  }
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
