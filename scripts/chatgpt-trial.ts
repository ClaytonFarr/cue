import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { ChatGPT, RejectedGrant } from '../server/chatgpt.ts';
import { PlanError } from '../server/chatgpt-http.ts';
import { login } from '../server/chatgpt-login.ts';
import { claudeStatus, claudeTurn } from '../server/claude-agent.ts';
import { proveProposal } from './model-proof.ts';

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
    await assert.rejects(client.discuss('synthetic', async () => 'unused', AbortSignal.timeout(1000)), /sign in/i);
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
  console.log('Cue test: one synthetic proposal with Codex or one lookup. No work data. This can use ChatGPT plan limits or credits.');
  console.log('Use only an eligible account and workspace you control. Manage access at https://chatgpt.com/settings/usage');
  console.log('Cue stores credentials locally until disconnect. OpenAI receives the test request and tool result. Cue keeps the account registration for later sign-in.');
  console.log('Puck remains available in Cue. No automatic retry with another provider.');
  const choice = a.accounts.length ? await terminal.question(`${a.accounts.join(', ')}. Choose an account number or type new: `) : 'new';
  if (await terminal.question('Continue with ChatGPT? [y/N] ') !== 'y') return;
  try {
    const active = await login(a, async url => { await promisify(execFile)('/usr/bin/open', [url]); }, choice === 'new' ? undefined : Number(choice) - 1);
    await offline(b);
    console.log(`${active} connected. You’re using your ChatGPT plan. Cue will disconnect after this check.`);
    const check = await terminal.question('Type codex or lookup for one test, or press Return to skip: ');
    if (check === 'codex') await proveProposal(a.discuss.bind(a));
    else if (check === 'lookup') await a.prove();
    else return;
    console.log('One tool call and its fresh label matched. Verify usage separately in ChatGPT Settings.');
  } finally {
    if (a.active !== null) {
      const revoked = await a.disconnect();
      console.log(revoked ? 'Disconnected locally. ChatGPT acknowledged revocation.' : 'No local session. Revocation unconfirmed. Check ChatGPT Settings.');
    }
    await offline(a, b, profile('a'), profile('b'));
    console.log('Disconnected profiles refused requests without transport.');
  }
}

async function claude() {
  console.log('Optional local Claude Code check. Sign in only in Claude Code, outside Cue. Puck remains available.');
  if (await terminal.question('Check the installed Claude Code login method? [y/N] ') !== 'y') return;
  const method = await claudeStatus();
  console.log('Claude Code:', method);
  if (method !== 'claude.ai') {
    console.log('No Claude request. API keys and cloud accounts use separate billing.');
    return;
  }
  console.log('The Agent SDK uses Commercial Terms. Anthropic can block or rebill use without notice, including usage credits.');
  console.log('Claude Code sends a synthetic draft request and tool result to Anthropic. No work data. Cue does not change your login.');
  if (await terminal.question('Use Claude Code for one synthetic proposal? [y/N] ') !== 'y') return;
  await proveProposal(claudeTurn);
  console.log('One proposal and its fresh label matched. Claude Code access in this trial has ended.');
}

try { await run(); await claude(); }
catch (e) {
  console.error(e instanceof PlanError || e instanceof RejectedGrant ? e.message : 'Cue could not complete the test.', 'No fallback request was sent.');
  process.exitCode = 1;
}
finally { terminal.close(); }
