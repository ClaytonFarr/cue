/** Lane P. Each helper starts in a fresh process with only a synthetic profile and mocked transports. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { mock, test } from 'node:test';

const cases = ['chatgpt', 'chatgpt-lost', 'chatgpt-disconnected', 'claude', 'claude-signed-out', 'puck'];
if (process.argv[2] === '--helper') await helper(process.argv[3], process.argv[4], process.argv[5]);
else for (const scenario of cases) test(`background reading: ${scenario}`, () => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/reading-'));
  try {
    let id = '';
    for (const phase of ['fail', 'restart']) {
      const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx',
        import.meta.filename, '--helper', scenario, phase, id], {
        env: { HOME: home, CUE_HOME: home, CUE_SENDING: '0', CUE_RUNNER_ID: 'fixture' },
        encoding: 'utf8', timeout: 15_000,
      });
      assert.equal(child.status, 0, `${scenario}/${phase}: ${child.error ?? child.stderr}`);
      id = child.stdout.trim();
      assert.match(id, /^a-[a-f0-9]{24}$/);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

async function helper(scenario: string, phase: string, saved: string) {
  const retry = phase === 'restart';
  const owner = 'user_fixture', id = 'chatgpt:fixture', email = 'fixture@example.org';
  const direct: string[] = [], events: string[] = [];
  const unexpected = (method: string) => { direct.push(method); throw Error(method); };
  globalThis.fetch = async () => unexpected('fetch');
  const replace = (file: string, namedExports: Record<string, unknown>) =>
    mock.module(new URL(`../server/${file}.ts`, import.meta.url), { namedExports });
  replace('account-auth', { VERIFIED_AUTH: true, LOCAL_AUTH: true, accountUserId: () => owner,
    accountToken: () => 'fixture', onAccountAuthStop: () => {}, accountEnv: () => ({}),
    trackAccountChild: () => {}, ownLoginCurrent: async () => {}, confirmAccount: async () => {} });
  // Exercise the real CLI argument builder without launching any executable.
  const denyProcess = (bin: string) => unexpected(`process:${bin}`);
  const processes = {
    exec: denyProcess, execSync: denyProcess, execFile: denyProcess, execFileSync: denyProcess,
    spawnSync: denyProcess, fork: denyProcess,
    spawn(bin: string, args: string[] = []) {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      const search = JSON.stringify(args) === JSON.stringify(['threads', 'search', 'puck:true', '--json', '--limit', '100']);
      const archive = args.length === 3 && args[0] === 'threads' && args[1] === 'archive';
      if (bin !== 'amp' || !(search || archive)) direct.push(`process:${bin} ${args.join(' ')}`);
      if (archive) events.push(`archive:${args[2]}`);
      queueMicrotask(() => {
        if (search) child.stdout.emit('data', '[]');
        child.emit('close', archive && !retry && scenario.endsWith('lost') ? 1 : 0);
      });
      return child;
    },
  };
  mock.module('node:child_process', { namedExports: processes, defaultExport: processes });
  replace('deploy', { events: { emit() {} } });
  let active: string | null = null, signedIn = true;
  class ChatGPT {
    constructor(directory: string) { fs.mkdirSync(directory, { recursive: true }); }
    codexAvailable = true;
    choices = [{ id, name: email, saved: !(retry && scenario.endsWith('disconnected')) }];
    get identity() { return active ? 'codex:fixture' : undefined; }
    get activeId() { return active; }
    resume(key: string) { direct.push('resume'); active = key; }
    async disconnect() { direct.push('disconnect'); active = null; this.choices[0].saved = false; return true; }
    async discuss() { return unexpected('ChatGPT'); }
  }
  replace('chatgpt', { ChatGPT, RejectedGrant: class extends Error {} });
  replace('chatgpt-login', { login: async () => unexpected('login') });
  replace('claude-agent', { claudeLogin: async () => { direct.push('check'); return signedIn ? { email, identity: 'claude:fixture' } : 'signed-out'; },
    claudeTurn: async () => unexpected('Claude') });
  const question = 'Should we keep the annual price?', summary = 'Checkout still charges $249.';
  const reports = new Map(['Pricing is ready.\n\n' + question, 'The export passed validation.'].map((text, i) =>
    [`T-work${i}`, { message: `M-report${i}`, text, content: [{ type: 'text', text }] }]));
  const now = new Date().toISOString();
  const work = [...reports].map(([id, r], i) => ({ id, title: i ? 'Export' : 'Pricing', kind: 'chat', state: 'idle', archived: false,
    finished: r.message, finishedAt: now, updatedAt: now, asking: i ? null : 'Confirm price' }));
  let throttle = false, reads = 0;
  replace('sidebar', { CUE_BACKGROUND: 'Cue (background)', sidebar: async () => {
    reads++;
    if (throttle) throw Object.assign(Error('history limited'), { ampCode: 'rate-limit-exceeded' });
    return { work };
  }, puckConversation: async () => null,
    checkDialog: () => unexpected('dialog preflight'), dialogState: () => unexpected('dialog dispatch'),
    pendingDialog: () => unexpected('dialog recheck') });
  const reading = `T-${phase}`;
  const words = 'The export is ready for review.';
  let activity = 0;
  replace('token', { freshToken: () => 'fixture', tokenSource: () => 'fixture', authFetch: async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (init.method !== 'POST') return unexpected(url);
    if (url === 'https://ampcode.com/api/thread-actors') {
      assert.deepEqual(body, { executorType: 'virtual', agentMode: 'puck', usesThreadActors: true, features: [] }, 'wrong creation route');
      const thread = activity ? 'T-answer' : reading;
      events.push(`start:${thread}`);
      return Response.json({ threadId: thread });
    }
    if (url !== `https://ampcode.com/api/internal?${body.method}`) return unexpected(url);
    if (body.method === 'updateThread') {
      events.push(`title:${body.params.thread}:${body.params.title}`);
      return Response.json({ ok: true });
    }
    if (body.method !== 'listThreads') return unexpected(url);
    const threads = work.filter(w => !w.archived || body.params.includeArchived).map(w => ({ id: w.id,
      archived: w.archived, creatorUserID: owner, userLastInteractedAt: w.id === 'T-work1' ? activity : 0 }));
    return Response.json({ ok: true, result: { threads } });
  } });
  replace('amp/history', { findHistoryMessage: async () => null, ownWords: async () => [{ text: words, at: activity }],
    discoveryCount: () => undefined, discoveryHistory: async () => unexpected('discovery'),
    sourceAt: async (t: string, message: string) => reports.get(t)?.message === message ? { content: reports.get(t)?.content } : undefined,
    lastReply: async (t: string) => reports.get(t),
    allMessages: async (t: string) => {
      const state = { type: 'complete', stopReason: 'end_turn' };
      events.push(`reply:${t}`);
      const text = t === 'T-answer' ? '{"answered":[]}' : JSON.stringify({ asks: [{ report: 1, subject: 'Pricing',
        question: 'Keep $249?', summary, blocking: null, dueAt: null }] });
      return [{ role: 'assistant', state, protocolMessageID: `M-${t}`, content: [{ type: 'text', text }] }];
    } });
  const { localModels } = await import('../server/model-setup.ts');
  const accounts = localModels();
  const claude = scenario.startsWith('claude');
  assert.equal(accounts.status().selected, !retry || scenario === 'puck' ? 'puck' : claude ? 'claude' : id);
  if (claude) {
    if (!retry) {
      await accounts.change({ action: 'check' });
      await accounts.change({ action: 'claude', email });
    }
    if (scenario.endsWith('signed-out')) { signedIn = false; await accounts.change({ action: 'check' }); }
  } else if (scenario !== 'puck') {
    if (!retry) await accounts.change({ action: 'resume', id });
    if (scenario.endsWith('lost')) active = null;
    if (!retry && scenario.endsWith('disconnected')) await accounts.change({ action: 'disconnect', id });
  }
  assert.deepEqual(direct.splice(0), claude ? Array((retry ? 0 : 2) + Number(!signedIn)).fill('check') :
    scenario === 'puck' ? [] : scenario.endsWith('disconnected') ? (retry ? [] : ['resume', 'disconnect']) : ['resume']);
  const before = structuredClone(accounts.status());
  assert.equal(before.selected, claude ? 'claude' : scenario === 'puck' ? 'puck' : id);
  assert.equal(before.blocked, scenario.includes('-'));
  const sends: { text: string }[][] = [];
  replace('amp/threadSocket', { messageId: () => 'M-test', threadSocket: (t: string) => ({
    call: async (run: Function) => run({ sendPuck: async (text: string) => {
      events.push(`send:${t}:puck`);
      sends.push([{ text }]);
      if (!retry) {
        saved = await provisional();
        service.opened(saved);
        throw Error('reading refused');
      }
    } }),
  }) });
  const { cueCatchUpNow, cueKnowledge, cueProgress } = await import('../server/coordinator-service.ts');
  const service = cueKnowledge();
  async function provisional() {
    const { record, provisional } = await service.read();
    assert.equal(record.asks.length, 1);
    const ask = record.asks[0];
    assert.deepEqual(provisional, [ask.id]);
    assert.equal(ask.question, question);
    assert.deepEqual(ask.sources.map(s => [s.thread, s.message]), [['T-work0', 'M-report0']]);
    return ask.id;
  }
  const leftover = scenario.endsWith('lost');
  if (!retry) {
    // Existing work predates onboarding. Both reports arrive after that first empty read.
    const clock = Date.now() - 60000;
    mock.method(Date, 'now', () => clock);
    for (const item of work) item.finishedAt = new Date(clock - 1).toISOString();
    assert.equal((await cueCatchUpNow()).read, 0);
    assert.deepEqual((await service.read()).record.asks, []);
    for (const item of work) item.finishedAt = new Date(clock + 1).toISOString();
    throttle = true;
    await assert.rejects(cueCatchUpNow(), /history limited/);
    throttle = false;
    mock.method(Date, 'now', () => clock + 59999);
    await assert.rejects(cueCatchUpNow(true), { status: 429 });
    assert.equal(reads, 2);
    mock.method(Date, 'now', () => clock + 60000);
    await assert.rejects(cueCatchUpNow(), /reading refused/);
    assert.equal(cueProgress().sync?.ok, false);
    assert.equal(await provisional(), saved);
    assert.equal((await cueCatchUpNow()).failures, 1);
  } else {
    assert.equal(await provisional(), saved);
    const result = await cueCatchUpNow();
    assert.equal(result.read, 2, 'restart missed due reports');
    assert.equal(cueProgress().sync?.ok, true);
    const { record, provisional: remaining } = await service.read();
    assert.deepEqual(remaining, []);
    assert.deepEqual(record.asks.map(a => [a.id, a.question, a.summary]), [[saved, question, summary]]);
    // A later message elsewhere warrants an answer check, not another reading of the same reports.
    activity = Date.now();
    assert.equal((await cueCatchUpNow(true)).read, 0);
    assert.match(sends[1][0].text, /^Cue answer check\. Do not run tools/);
    assert.ok(sends[1][0].text.includes(words) && sends[1][0].text.includes(question));
    assert.notEqual((await service.read()).record.asks[0].state, 'resolved');
    assert.equal((await cueCatchUpNow(true)).read, 0);
    work[0].archived = true;
    assert.equal((await cueCatchUpNow(true)).read, 0);
    assert.equal((await service.read()).record.asks[0].state, 'resolved', 'archived work left the ask open');
  }
  assert.deepEqual(direct, [], 'direct provider request');
  assert.deepEqual(accounts.status(), before, 'selection changed');
  assert.deepEqual(events, [...(retry && leftover ? ['archive:T-fail'] : []), `start:${reading}`,
    `title:${reading}:Cue (background)`, `send:${reading}:puck`, ...(retry ? [`reply:${reading}`] : []), `archive:${reading}`,
    ...(retry ? ['start:T-answer', 'title:T-answer:Cue (background)', 'send:T-answer:puck', 'reply:T-answer', 'archive:T-answer'] : [])]);
  assert.equal(sends[0].length, 1);
  assert.ok(sends[0][0].text.includes(question));
  assert.match(sends[0][0].text, /export passed validation/);
  assert.match(sends[0][0].text, /Do not run tools, change anything, or message any thread/);
  const file = path.join(process.env.CUE_HOME!, 'state', `cue-producer-${owner}-readings.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), !retry && leftover ? ['T-fail'] : [], 'wrong archive backlog');
  process.stdout.write(saved);
}
