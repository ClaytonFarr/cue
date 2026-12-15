import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { ChatGPT, RejectedGrant } from '../server/chatgpt.ts';
import { PlanError } from '../server/chatgpt-http.ts';
import { login } from '../server/chatgpt-login.ts';

if (process.platform !== 'darwin' || !process.stdin.isTTY || process.env.CUE_INSTANCE !== 'models-trial') {
  console.error('Use an interactive local Mac terminal with Cue’s isolated models-trial instance.');
  process.exit(1);
}

const terminal = createInterface({ input: process.stdin, output: process.stdout });
const root = path.join(os.homedir(), '.cue-models-trial', 'chatgpt');
let requests = 0;
const profile = (name: string) => new ChatGPT(path.join(root, name), (...args) => { requests++; return fetch(...args); });
async function offline(...clients: ChatGPT[]) {
  const before = requests;
  for (const client of clients) {
    for (const i of client.accounts.keys()) assert.throws(() => client.resume(i), /sign in/i);
    await assert.rejects(client.prove(), /sign in/i);
  }
  assert.equal(requests, before);
}

async function run() {
  const a = profile('a'), b = profile('b');
  for (const client of [a, b]) for (const i of client.accounts.keys()) {
    try { client.resume(i); } catch (e) { if (e instanceof Error && /sign in/i.test(e.message)) continue; throw e; }
    console.log('An earlier test did not disconnect.');
    if (await terminal.question('Disconnect that session now? [y/N] ') !== 'y') return;
    console.log(await client.disconnect() ? 'Revocation acknowledged.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.');
  }
  await offline(a, b);
  console.log('Cue test: one synthetic lookup. No work data. This can use ChatGPT plan limits or credits.');
  console.log('Use only an eligible account and workspace you control. Manage access at https://chatgpt.com/settings/usage');
  console.log('Cue stores credentials locally until disconnect. OpenAI receives the test request and tool result. Cue keeps the account registration for later sign-in.');
  console.log('Puck remains available in Cue. No automatic retry with another provider.');
  const choice = a.accounts.length ? await terminal.question(`${a.accounts.join(', ')}. Choose an account number or type new: `) : 'new';
  if (await terminal.question('Continue with ChatGPT? [y/N] ') !== 'y') return;
  try {
    const active = await login(a, async url => { await promisify(execFile)('/usr/bin/open', [url]); }, choice === 'new' ? undefined : Number(choice) - 1);
    await offline(b);
    console.log(`${active} connected. You’re using your ChatGPT plan. Cue will disconnect after this check.`);
    if (await terminal.question('Run the synthetic test? [y/N] ') === 'y') {
      await a.prove();
      console.log('One lookup and its fresh label matched. Verify usage separately in ChatGPT Settings.');
    }
  } finally {
    if (a.active !== null) {
      const revoked = await a.disconnect();
      console.log(revoked ? 'Disconnected locally. ChatGPT acknowledged revocation.' : 'No local session. Revocation unconfirmed. Check ChatGPT Settings.');
    }
    await offline(a, b, profile('a'), profile('b'));
    console.log('Disconnected profiles refused requests without transport.');
  }
}

try { await run(); }
catch (e) {
  console.error(e instanceof PlanError || e instanceof RejectedGrant ? e.message : 'Cue could not complete the test.', 'No fallback request was sent.');
  process.exitCode = 1;
}
finally { terminal.close(); }
