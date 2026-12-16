import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { modelAccounts } from '../server/model-accounts.ts';
import { PlanError } from '../server/chatgpt-http.ts';

test('stale Preferences cannot select or disconnect a replacement row or replay a failed plan request', async () => {
  const one = { id: 'chatgpt:one', name: 'one@example.org', saved: true };
  const two = { id: 'chatgpt:two', name: 'two@example.org', saved: true };
  const choices = [one, two], calls: string[] = [];
  let activeId: string | null = null;
  const accounts = modelAccounts(() => 'owner', {
    identity: undefined,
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

const choices = ['first', 'second'].map(name => ({ id: `chatgpt:${name}`, name, saved: true }));
const id = choices[0].id;

test('local selection must commit before the first turn or a change in billing', async t => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/selection-');
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = `${dir}/selection.json`, calls: string[] = [];
  let activeId: string | null = null;
  const accounts = modelAccounts(() => 'owner', {
    codexAvailable: true, choices, get activeId() { return activeId; }, identity: 'codex:first',
    resume(key) { activeId = String(key); return 'first'; }, async disconnect() { return true; },
    async discuss() { calls.push('codex'); return 'ok'; },
  }, async () => assert.fail(), async () => 'missing', file);
  const run = () => accounts.bind(async () => { calls.push('puck'); return 'ok'; })('private', async () => '', AbortSignal.timeout(1000));
  await assert.rejects(run(), /select/i);
  fs.mkdirSync(file);
  await assert.rejects(accounts.change({ action: 'resume', id }));
  assert.equal(accounts.status().selected, 'puck');
  await assert.rejects(run());
  fs.rmdirSync(file);
  await accounts.change({ action: 'resume', id });
  fs.renameSync(dir, `${dir}-moved`);
  try {
    await assert.rejects(accounts.change({ action: 'puck' }));
    assert.equal(accounts.status().selected, id);
    await run();
    assert.deepEqual(calls, ['codex']);
  } finally { fs.renameSync(`${dir}-moved`, dir); }
  assert.deepEqual(fs.readdirSync(dir), ['selection.json']);
});

test('changing the account mid-turn cancels proposals and late replies without replay', async () => {
  let activeId: string | null = null, effects = 0;
  const accounts = modelAccounts(() => 'owner', {
    identity: undefined,
    choices, codexAvailable: true, get activeId() { return activeId; },
    resume(key) { activeId = String(key); return 'first'; }, async disconnect() { return true; },
    async discuss(_, propose, signal) {
      await accounts.change({ action: 'puck' });
      assert.ok(signal.aborted);
      await assert.rejects(propose({ intent: 'answer', text: 'late' }));
      return 'late';
    },
  }, async () => { throw Error(); }, async () => 'missing');
  await accounts.change({ action: 'resume', id });
  const effect = async () => { effects++; return ''; };
  await assert.rejects(accounts.bind(effect)('old', effect, AbortSignal.timeout(1000)), { name: 'AbortError' });
  assert.equal(effects, 0);
});

test('missing Codex blocks sign-in, resume and a selected turn but leaves disconnect and explicit Puck available', async () => {
  let available = true, active: string | null = null;
  const calls: string[] = [];
  const accounts = modelAccounts(() => 'one', {
    identity: undefined,
    get codexAvailable() { return available; }, choices,
    get activeId() { return active; }, resume(key) { active = String(key); return 'first'; },
    async disconnect() { calls.push('disconnect'); active = null; return false; },
    async discuss() { calls.push(String(active)); throw Error('stopped'); },
  }, async () => { calls.push('login'); return 'second'; }, async () => 'missing');
  const send = () => accounts.bind(async text => { calls.push(`Puck: ${text}`); return 'ok'; });
  const run = (turn = send(), text = 'old') => turn(text, async () => '', AbortSignal.timeout(1000));
  await accounts.change({ action: 'resume', id: choices[1].id });
  const stale = send();
  await accounts.change({ action: 'resume', id });
  await assert.rejects(run(stale));
  await assert.rejects(run(), /stopped/);
  assert.deepEqual(calls, [id]);
  available = false;
  assert.equal(accounts.status().codexAvailable, false);
  assert.match(accounts.status().notice!, /Codex/);
  await assert.rejects(accounts.change({ action: 'login' }));
  await assert.rejects(accounts.change({ action: 'resume', id: choices[1].id }));
  await assert.rejects(run());
  assert.equal((await accounts.change({ action: 'disconnect', id })).selected, id);
  assert.deepEqual(calls, [id, 'disconnect']);
  await accounts.change({ action: 'puck' });
  assert.equal(await run(send(), 'fresh'), 'ok');
  assert.deepEqual(calls, [id, 'disconnect', 'Puck: fresh']);
});

test('M8 history: restart restores the chosen identity, never a replacement or silent Puck', async ctx => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/selection-');
  ctx.after(() => fs.rmSync(dir, { recursive: true }));
  const calls: string[] = [];
  let identity = 'codex:original', claude = 'claude:one';
  const restart = () => {
    let active: string | null = null;
    return modelAccounts(() => 'owner', {
      choices, codexAvailable: true, get activeId() { return active; }, get identity() { return identity; },
      resume(index) { active = String(index); return 'A'; }, async disconnect() { return false; },
      async discuss() { calls.push(identity); return 'reply'; },
    }, async () => assert.fail(), async () => ({ email: 'a@example.org', identity: claude }), `${dir}/selection.json`);
  };
  const run = async (m: ReturnType<typeof restart>) => m.bind(async () => { calls.push('puck'); return 'reply'; })('private', async () => '', AbortSignal.timeout(1000));
  const a = restart();
  await a.change({ action: 'resume', id });
  a.close();
  const b = restart();
  assert.equal(b.identity, identity);
  await run(b);
  await b.change({ action: 'puck' });
  await run(b);
  await b.change({ action: 'resume', id });
  await run(b);
  b.close();
  identity = 'codex:replacement';
  const c = restart();
  await assert.rejects(run(c));
  await c.change({ action: 'check' });
  await c.change({ action: 'claude', email: 'a@example.org' });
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
  let owner = 'one', checks = 0, logins = 0, active: string | null = null;
  const accounts = modelAccounts(() => owner, {
    identity: undefined,
    codexAvailable: true, choices, get activeId() { return active; },
    async discuss(text) { if (text === 'fail') throw Error('Stopped'); return 'Codex'; },
    resume(key) { active = String(key); return 'ChatGPT account 1'; },
    async disconnect() { active = null; return false; },
  }, async () => { logins++; throw Error('sensitive'); }, async () => { checks++; return { email: 'a@example.org', identity: 'claude:a' }; });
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
  assert.equal((await accounts.change({ action: 'resume', id })).selected, id);
  const turn = accounts.bind(async () => 'Puck');
  assert.equal(await turn('question', async () => '', AbortSignal.timeout(1000)), 'Codex');
  await assert.rejects(turn('fail', async () => '', AbortSignal.timeout(1000)), /Stopped/);
  const off = await accounts.change({ action: 'disconnect', id });
  await assert.rejects(turn('question', async () => '', AbortSignal.timeout(1000)));
  assert.equal(off.selected, id);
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
  let active: string | null = null, signedIn = true, calls = 0;
  const puck = async () => { calls++; return 'Puck'; };
  const accounts = modelAccounts(() => 'one', {
    identity: undefined,
    codexAvailable: true, choices, get activeId() { return active; },
    resume(key) { active = String(key); return 'ChatGPT account 1'; },
    async discuss() { calls++; return 'Codex'; }, async disconnect() { return false; },
  }, async () => { throw Error(); }, async () => signedIn ? { email: 'a@example.org', identity: 'claude:a' } : 'signed-out');
  await accounts.change({ action: 'resume', id });
  const old = accounts.bind(puck);
  active = null;
  assert.equal(accounts.status().selected, id);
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
