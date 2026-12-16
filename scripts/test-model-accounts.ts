import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { modelAccounts } from '../server/model-accounts.ts';

test('M8 history: restart restores the chosen identity, never a replacement or silent Puck', async ctx => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/selection-');
  ctx.after(() => fs.rmSync(dir, { recursive: true }));
  const calls: string[] = [];
  let identity = 'codex:original', claude = 'claude:one';
  const restart = () => {
    let active: number | null = null;
    return modelAccounts(() => 'owner', {
      accounts: ['A'], saved: [true], get active() { return active; }, get identity() { return identity; },
      resume(index) { active = index; return 'A'; }, async disconnect() { return false; },
      async discuss() { calls.push(identity); return 'reply'; },
    }, async () => assert.fail(), async identify => { identify?.(claude); return 'claude.ai'; }, `${dir}/selection.json`);
  };
  const run = async (m: ReturnType<typeof restart>) => m.bind(async () => { calls.push('puck'); return 'reply'; })('private', async () => '', AbortSignal.timeout(1000));
  const a = restart();
  await a.change({ action: 'resume', index: 0 });
  a.close();
  const b = restart();
  assert.equal(b.identity, identity);
  await run(b);
  await b.change({ action: 'puck' });
  await run(b);
  await b.change({ action: 'resume', index: 0 });
  await run(b);
  b.close();
  identity = 'codex:replacement';
  const c = restart();
  await assert.rejects(run(c));
  await c.change({ action: 'check' });
  await c.change({ action: 'claude' });
  c.close();
  const d = restart();
  assert.equal(d.identity, 'claude:one');
  claude = 'claude:two';
  await d.change({ action: 'check' });
  assert.throws(() => d.identity);
  await assert.rejects(run(d));
  assert.deepEqual(calls, ['codex:original', 'puck', 'codex:original']);
});

test('provider selection is explicit, local to the owner and never retries another provider', async () => {
  let owner = 'one', checks = 0, logins = 0, active: number | null = null;
  const accounts = modelAccounts(() => owner, {
    accounts: ['ChatGPT account 1'], get active() { return active; },
    async discuss(text) { if (text === 'fail') throw Error('Stopped'); return 'Codex'; },
    saved: [true], resume(index) { active = index; return 'ChatGPT account 1'; },
    async disconnect() { active = null; return false; },
  }, async () => { logins++; throw Error('sensitive'); }, async () => { checks++; return 'claude.ai'; });
  assert.equal(accounts.status().selected, 'puck');
  assert.equal(checks, 0);
  await assert.rejects(accounts.change({ action: 'claude' }));
  assert.equal(checks, 0);
  assert.equal((await accounts.change({ action: 'check' })).claude, 'claude.ai');
  assert.equal(accounts.status().selected, 'puck');
  assert.equal((await accounts.change({ action: 'claude' })).selected, 'claude');
  assert.equal((await accounts.change({ action: 'puck' })).selected, 'puck');
  await assert.rejects(accounts.change({ action: 'resume', index: -1 }));
  await assert.rejects(accounts.change({ action: 'login', redirect: 'other' }));
  assert.equal(logins, 0);
  assert.equal((await accounts.change({ action: 'resume', index: 0 })).selected, 0);
  const turn = accounts.bind(async () => 'Puck');
  assert.equal(await turn('question', async () => '', AbortSignal.timeout(1000)), 'Codex');
  await assert.rejects(turn('fail', async () => '', AbortSignal.timeout(1000)), /Stopped/);
  const off = await accounts.change({ action: 'disconnect', index: 0 });
  await assert.rejects(turn('question', async () => '', AbortSignal.timeout(1000)));
  assert.equal(off.selected, 0);
  assert.match(off.notice!, /unconfirmed/);
  assert.match(off.notice!, /signed out/);
  let attempts = 0;
  const send = () => accounts.bind(async () => { attempts++; return 'Puck'; })('question', async () => '', AbortSignal.timeout(1000));
  await assert.rejects(send(), /signed out/);
  assert.equal(attempts, 0);
  await accounts.change({ action: 'puck' });
  assert.equal(await send(), 'Puck');
  await assert.rejects(accounts.change({ action: 'login' }), { message: 'Account change failed. Check the connection and try again.' });
  assert.equal(logins, 1);
  owner = 'two';
  assert.throws(accounts.status);
  await assert.rejects(accounts.change({ action: 'check' }));
  assert.equal(checks, 2);
});

test('losing either login blocks new and existing turns until a provider is chosen', async () => {
  let active: number | null = null, signedIn = true, calls = 0;
  const puck = async () => { calls++; return 'Puck'; };
  const accounts = modelAccounts(() => 'one', {
    accounts: ['ChatGPT account 1'], get active() { return active; },
    saved: [true], resume(index) { active = index; return 'ChatGPT account 1'; },
    async discuss() { calls++; return 'Codex'; }, async disconnect() { return false; },
  }, async () => { throw Error(); }, async () => signedIn ? 'claude.ai' : 'signed-out');
  await accounts.change({ action: 'resume', index: 0 });
  const old = accounts.bind(puck);
  active = null;
  assert.equal(accounts.status().selected, 0);
  assert.match(accounts.status().notice!, /ChatGPT/);
  const run = (turn = accounts.bind(puck)) => turn('question', async () => '', AbortSignal.timeout(1000));
  await assert.rejects(run(old));
  await assert.rejects(run());
  await accounts.change({ action: 'check' });
  await accounts.change({ action: 'claude' });
  signedIn = false;
  const lost = await accounts.change({ action: 'check' });
  assert.equal(lost.selected, 'claude');
  assert.match(lost.notice!, /Claude/);
  await assert.rejects(run());
  assert.equal(calls, 0);
  await accounts.change({ action: 'puck' });
  assert.equal(await run(), 'Puck');
  assert.equal(calls, 1);
});
