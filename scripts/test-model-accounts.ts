import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelAccounts } from '../server/model-accounts.ts';
import { PlanError } from '../server/chatgpt-http.ts';

test('stale Preferences cannot select or disconnect a replacement row or replay a failed plan request', async () => {
  const one = { id: 'chatgpt:one', name: 'one@example.org', saved: true };
  const two = { id: 'chatgpt:two', name: 'two@example.org', saved: true };
  const choices = [one, two], calls: string[] = [];
  let activeId: string | null = null;
  const accounts = modelAccounts(() => 'owner', {
    codexAvailable: true, choices, get activeId() { return activeId; },
    resume(id) { activeId = String(id); return one.name; },
    async disconnect(id) { calls.push(`disconnect:${id}`); return true; },
    async discuss() { calls.push(String(activeId)); throw new PlanError(429); },
  }, async () => { throw Error(); }, async () => 'missing');
  const { id } = accounts.status().accounts[0];
  choices.reverse();
  await accounts.change({ action: 'resume', id });
  assert.equal(activeId, one.id);
  const run = () => accounts.bind(async () => { calls.push('Amp/Puck'); return 'Puck'; })('test', async () => '', AbortSignal.timeout(1000));
  await assert.rejects(run(), PlanError);
  assert.equal(accounts.status().selected, id);
  choices.pop();
  await assert.rejects(accounts.change({ action: 'resume', id }));
  await assert.rejects(accounts.change({ action: 'disconnect', id }));
  await assert.rejects(accounts.change({ action: 'resume', index: 0 }));
  await accounts.change({ action: 'puck' });
  assert.deepEqual(calls, [one.id]);
  await run();
  assert.deepEqual(calls, [one.id, 'Amp/Puck']);
});

test('missing Codex blocks sign-in, resume and a selected turn but leaves disconnect and explicit Puck available', async () => {
  let available = true, active: number | null = null;
  const calls: string[] = [];
  const accounts = modelAccounts(() => 'one', {
    get codexAvailable() { return available; }, accounts: ['first', 'second'], saved: [true, true],
    get active() { return active; }, resume(index) { active = index; return 'first'; },
    async disconnect() { calls.push('disconnect'); active = null; return false; },
    async discuss() { calls.push(String(active)); throw Error('stopped'); },
  }, async () => { calls.push('login'); return 'second'; }, async () => 'missing');
  const send = () => accounts.bind(async text => { calls.push(`Puck: ${text}`); return 'ok'; });
  const run = (turn = send(), text = 'old') => turn(text, async () => '', AbortSignal.timeout(1000));
  await accounts.change({ action: 'resume', index: 1 });
  const stale = send();
  await accounts.change({ action: 'resume', index: 0 });
  await assert.rejects(run(stale));
  await assert.rejects(run(), /stopped/);
  assert.deepEqual(calls, ['0']);
  available = false;
  assert.equal(accounts.status().codexAvailable, false);
  assert.match(accounts.status().notice!, /Codex/);
  await assert.rejects(accounts.change({ action: 'login' }));
  await assert.rejects(accounts.change({ action: 'resume', index: 1 }));
  await assert.rejects(run());
  assert.equal((await accounts.change({ action: 'disconnect', index: 0 })).selected, 0);
  assert.deepEqual(calls, ['0', 'disconnect']);
  await accounts.change({ action: 'puck' });
  assert.equal(await run(send(), 'fresh'), 'ok');
  assert.deepEqual(calls, ['0', 'disconnect', 'Puck: fresh']);
});

test('provider selection is explicit, local to the owner and never retries another provider', async () => {
  let owner = 'one', checks = 0, logins = 0, active: number | null = null;
  const accounts = modelAccounts(() => owner, {
    codexAvailable: true, accounts: ['ChatGPT account 1'], get active() { return active; },
    async discuss(text) { if (text === 'fail') throw Error('Stopped'); return 'Codex'; },
    saved: [true], resume(index) { active = index; return 'ChatGPT account 1'; },
    async disconnect() { active = null; return false; },
  }, async () => { logins++; throw Error('sensitive'); }, async () => { checks++; return { email: 'a@example.org' }; });
  assert.equal(accounts.status().selected, 'puck');
  assert.equal(checks, 0);
  await assert.rejects(accounts.change({ action: 'claude', email: 'a@example.org' }));
  assert.equal(checks, 0);
  assert.equal((await accounts.change({ action: 'check' })).claude, 'claude.ai');
  assert.equal(accounts.status().selected, 'puck');
  assert.equal((await accounts.change({ action: 'claude', email: 'a@example.org' })).selected, 'claude');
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
    codexAvailable: true, accounts: ['ChatGPT account 1'], get active() { return active; },
    saved: [true], resume(index) { active = index; return 'ChatGPT account 1'; },
    async discuss() { calls++; return 'Codex'; }, async disconnect() { return false; },
  }, async () => { throw Error(); }, async () => signedIn ? { email: 'a@example.org' } : 'signed-out');
  await accounts.change({ action: 'resume', index: 0 });
  const old = accounts.bind(puck);
  active = null;
  assert.equal(accounts.status().selected, 0);
  assert.match(accounts.status().notice!, /ChatGPT/);
  const run = (turn = accounts.bind(puck)) => turn('question', async () => '', AbortSignal.timeout(1000));
  await assert.rejects(run(old));
  await assert.rejects(run());
  await accounts.change({ action: 'check' });
  await accounts.change({ action: 'claude', email: 'a@example.org' });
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
