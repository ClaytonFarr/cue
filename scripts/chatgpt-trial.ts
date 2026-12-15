import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { choose, confirm } from './trial-input.ts';
import { promisify } from 'node:util';
import { ChatGPT, RejectedGrant } from '../server/chatgpt.ts';
import { PlanError } from '../server/chatgpt-http.ts';
import { CodexError } from '../server/codex-agent.ts';
import { login } from '../server/chatgpt-login.ts';
import { claudeStatus, claudeTurn } from '../server/claude-agent.ts';
import { ProofError, proveProposal } from './model-proof.ts';

if (process.platform !== 'darwin' || !process.stdin.isTTY || process.env.CUE_INSTANCE !== 'models-trial') {
  console.error('Use an interactive local Mac terminal with Cue’s isolated models-trial instance.');
  process.exit(1);
}

let stage = 'isolated profile check';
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
    if (!await confirm('Disconnect that session now?', 'Disconnect')) {
      console.log('ChatGPT skipped. The earlier session is still connected.');
      return;
    }
    console.log(await client.disconnect() ? 'Revocation acknowledged.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.');
  }
  await offline(a, b);
  console.log('Cue test: one synthetic proposal with Codex or one lookup. No work data. This can use ChatGPT plan limits or credits.');
  console.log('Use only an eligible account and workspace you control. Manage access at https://chatgpt.com/settings/usage');
  console.log('Cue stores credentials locally until disconnect. OpenAI receives the test request and tool result. Cue keeps the account registration for later sign-in.');
  console.log('Puck remains available in Cue. No automatic retry with another provider.');
  const accounts = a.accounts;
  stage = 'ChatGPT consent';
  const choice = accounts.length ? await choose(`${accounts.join(', ')}. Choose an account number or type new: `,
    ['new', ...accounts.map((_, index) => String(index + 1))]) : 'new';
  if (!await confirm('Continue with ChatGPT?', 'ChatGPT')) return 'skipped';
  try {
    stage = 'local sign-in listener';
    const active = await login(a, async url => {
      stage = 'opening the browser';
      console.log('Opening ChatGPT in your browser.');
      await promisify(execFile)('/usr/bin/open', [url]);
      stage = 'ChatGPT callback';
    }, choice === 'new' ? undefined : Number(choice) - 1);
    stage = 'isolated profile check';
    await offline(b);
    console.log(`${active} connected. You’re using your ChatGPT plan. Cue will disconnect after this check.`);
    stage = 'test selection';
    const check = await choose('Type codex, lookup or skip: ', ['codex', 'lookup', 'skip']);
    if (check === 'skip') { console.log('ChatGPT test skipped.'); return 'skipped'; }
    if (check === 'codex') {
      stage = 'ChatGPT session and model catalog';
      await proveProposal((text, propose, signal) => a.discuss(text, propose, signal, model => {
        stage = 'Codex tool check';
        console.log('Selected listed Codex model:', model);
      }));
    } else {
      stage = 'ChatGPT lookup';
      await a.prove();
    }
    console.log('ChatGPT passed. One tool call and its fresh label matched. Verify usage separately in ChatGPT Settings.');
    return 'passed';
  } catch (e) {
    report(e);
    if (stage === 'test selection' || stage === 'isolated profile check') return;
    return 'failed';
  } finally {
    stage = 'ChatGPT disconnect';
    if (a.active !== null) {
      const revoked = await a.disconnect();
      console.log(revoked ? 'Disconnected locally. ChatGPT acknowledged revocation.' : 'No local session. Revocation unconfirmed. Check ChatGPT Settings.');
    }
    stage = 'disconnected profile check';
    await offline(a, b, profile('a'), profile('b'));
    console.log('Disconnected profiles refused requests without transport.');
  }
}

async function claude() {
  console.log('Optional local Claude Code check. This separate test uses a fresh label and no ChatGPT results. Sign in only in Claude Code, outside Cue.');
  stage = 'Claude Code login check';
  if (!await confirm('Check the installed Claude Code login method?', 'Claude Code login check')) return;
  const method = await claudeStatus();
  console.log('Claude Code:', method);
  if (method !== 'claude.ai') {
    if (method === 'unknown') console.log('Cue could not access or verify the Claude Code login and billing method.');
    else if (method === 'signed-out') console.log('Claude Code reports no visible login. Check claude auth status in this tab.');
    else if (method === 'missing') console.log('Cue could not find an installed Claude Code CLI.');
    else console.log('API keys and cloud accounts use separate billing.');
    console.log('No Claude request.');
    return;
  }
  console.log('The Agent SDK uses Commercial Terms. Anthropic can block or rebill use without notice, including usage credits.');
  console.log('Claude Code sends a synthetic draft request and tool result to Anthropic. No work data. Cue does not change your login.');
  stage = 'Claude Code tool check';
  if (!await confirm('Use Claude Code for one synthetic proposal?', 'Claude Code proposal')) return;
  await proveProposal((text, propose, signal) => claudeTurn(text, propose, signal, name => { stage = `Claude Code ${name}`; }));
  console.log('Claude Code passed. One proposal and its fresh label matched. Claude Code access in this trial has ended.');
}

function report(e: unknown) {
  const detail = e instanceof PlanError || e instanceof RejectedGrant || e instanceof CodexError || e instanceof ProofError ? e.message : '';
  console.error(`Cue stopped at ${stage}.`, detail, 'No fallback request was sent.');
  process.exitCode = 1;
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--claude-only') {
    await claude();
  } else if (!args.length) {
    const result = await run();
    if (result) {
      if (result !== 'passed') console.log(`ChatGPT did not complete (${result}).`);
      await claude();
    }
  } else {
    console.error('Unexpected trial arguments. No provider check ran.');
    process.exitCode = 1;
  }
} catch (e) { report(e); }
