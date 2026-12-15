import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelAccounts } from '../server/model-accounts.ts';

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
  assert.equal(await accounts.bind(async () => 'Puck')('question', async () => '', AbortSignal.timeout(1000)), 'Puck');
  assert.equal(off.selected, 'puck');
  assert.match(off.notice!, /unconfirmed/);
  await assert.rejects(accounts.change({ action: 'login' }), { message: 'Account change failed. Check the connection and try again.' });
  assert.equal(logins, 1);
  owner = 'two';
  assert.throws(accounts.status);
  await assert.rejects(accounts.change({ action: 'check' }));
  assert.equal(checks, 2);
});
