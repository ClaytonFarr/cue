/** pnpm exec tsx --test scripts/test-cue-integrated.ts — the normal verified helper, no live account. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { CueRecord } from '../server/cue-store.ts';
import { receiptFor, receiptQuery } from '../ui/lib/coordinator.ts';
import { resolveScreenRequest } from '../ui/lib/cue-screen.ts';
import { preflight, snapshotDigest } from './cue-restore.ts';

const start = String(Date.now());
async function run<T>(home: string, exercise: (api: (route?: string, body?: unknown, expected?: number) => Promise<any>, origin: string) => Promise<T>, inspection: boolean | string = false) {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  // Do not inherit the developer's PATH (security, amp), login, proxy, env files or Node hooks.
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', './scripts/fixtures/cue-amp.ts', inspection ? 'server/inspection.ts' : 'server/main.ts'], {
    env: { HOME: home, PATH: home, TMPDIR: home, PORT: String(port), CUE_UI_DIR: home, FIXTURE_START: start,
      CUE_INSPECTION_SCOPE: inspection === true ? 'recent' : inspection || undefined,
      CUE_LOCAL_AUTH: '1', CUE_KEYCHAIN_SERVICE: 'cue-test-only', AMP_API_KEY: 'fake-cue-only',
      CUE_AMP_BIN: path.join(home, 'amp'), CUE_RUNNER_ID: 'fake-runner', CUE_PK_KEY: 'fake-publishable' },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000,
  });
  const exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', d => logs += d);
  child.stderr.on('data', d => logs += d);
  try {
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; !logs.includes(`Cue ${inspection ? 'inspection' : 'dev'} on ${origin}/`); i++) {
      assert(i < 200 && child.exitCode === null && child.signalCode === null, 'helper failed to start');
      await wait(50);
    }
    return await exercise(async (route = '', body, expected = 200) => {
      const response = await fetch(`${origin}/api/cue${route}`, { redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json', Origin: origin },
        method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body) });
      const value = await response.json();
      assert.equal(response.status, expected, `/cue${route}: ${JSON.stringify(value)}`);
      assert.deepEqual(JSON.parse(response.headers.get('x-cue-recovery-scope')!).slice(0, 2), ['user_fixture', 'personal']);
      return value;
    }, origin);
  } catch (e) {
    console.error(logs);
    throw e;
  } finally {
    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null], logs);
  }
}

const thread = 'T-comments';
function source(message: string, text: string) {
  const hash = createHash('sha256').update(JSON.stringify([{ type: 'text', text }])).digest('hex');
  return { thread, message, hash };
}

function fixture(t: TestContext) {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const home = fs.mkdtempSync(path.join(parent, 'cue-integrated-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'index.html'), '<title>Test</title>'); // Static mode, no Vite.
  fs.writeFileSync(path.join(home, 'amp'), `#!/bin/sh
case "$*" in
  'projects list --json'|'threads search puck:true --json --limit 100') echo '[]' ;;
  'threads archive T-reading-'*) exit 0 ;;
  *) echo "$*" >> "$0.unexpected"; exit 2 ;;
esac
`, { mode: 0o700 });
  return home;
}

test('inspection accepts only work status with an existing login and never starts a chat', async t => {
  const home = fixture(t);
  for (const name of ['linked', 'space', 'inspection']) fs.writeFileSync(path.join(home, name), '');
  const secrets = path.join(home, '.local/share/amp');
  fs.mkdirSync(secrets, { recursive: true });
  for (const signedIn of [false, true]) {
    if (signedIn) fs.writeFileSync(path.join(secrets, 'secrets.json'), JSON.stringify({ 'apiKey@https://ampcode.com/': 'fake-cue-only' }));
    await run(home, async (_, origin) => {
      const get = (url: string) => fetch(origin + '/api/' + url);
      assert.equal((await (await get('health')).json()).inspection, true);
      for (const url of ['events', 'coordinator', 'coordinator?workOnly=1&workOnly=0', 'cue', 'cue/discussion', 'sign-in']) {
        assert.equal((await get(url)).status, 403);
      }
      for (const url of ['cue/worker/confirm', 'cue/direction', 'cue/catch-up', 'chats/T-comments/send', 'coordinator?workOnly=1']) {
        assert.equal((await fetch(`${origin}/api/${url}`, { method: 'POST' })).status, 403);
      }
      const { host, port } = new URL(origin);
      const socket = net.connect(Number(port), '127.0.0.1');
      await once(socket, 'connect');
      socket.setTimeout(2000, () => socket.destroy(new Error('Upgrade stayed open')));
      socket.write(`GET /ws?thread=T-comments HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
      socket.resume();
      await once(socket, 'close');
      assert.equal(socket.bytesRead, 0, 'inspection must drop the upgrade without a handshake');
      const response = await get('coordinator?workOnly=1');
      assert.equal(response.status, signedIn ? 200 : 503);
      if (signedIn) {
        const row = (await response.json()).work.find((w: any) => w.id === thread);
        assert.equal(row.asking, 'Which comments should I export?');
        assert.equal(row.standalone, false);
      }
    }, true);
    assert.equal(fs.readFileSync(path.join(home, 'inspection'), 'utf8'), signedIn ? 'getUserInfo\nlistThreads\nlistSidebarRecentThreads\n' : '');
    assert(!fs.existsSync(path.join(home, 'amp.unexpected')));
  }
});

test('pinned inspection reads only its target, reopens the same relay and never infers a waiting flag', async t => {
  const home = fixture(t);
  const secrets = path.join(home, '.local/share/amp');
  fs.mkdirSync(secrets, { recursive: true });
  fs.writeFileSync(path.join(secrets, 'secrets.json'), JSON.stringify({ 'apiKey@https://ampcode.com/': 'fake-cue-only' }));
  fs.writeFileSync(path.join(home, 'trigger.json'), JSON.stringify({ fromExecutorThreadID: 'T-parent', fromToolUseID: 'tool' }));
  for (const scenario of ['open', 'reopen', 'foreign', 'different', 'archived', 'unfinished', 'invalid']) {
    fs.writeFileSync(path.join(home, 'inspection'), '');
    fs.writeFileSync(path.join(home, 'pinned'), scenario);
    const valid = ['open', 'reopen'].includes(scenario);
    await run(home, async (_, origin) => {
      const url = `${origin}/api/coordinator?workOnly=1`;
      assert.equal((await fetch(`${url}&thread=T-other`)).status, 403);
      for (const response of await Promise.all([fetch(url), fetch(url)])) {
        assert.equal(response.status, valid ? 200 : 503);
        if (valid) assert.deepEqual(await response.json(), { report: { title: 'Comments export', message: 'M-counts',
          text: '38 public comments and 12 private comments.\n\nWhich comments should I export?', relayedOpening: true } });
      }
    }, scenario === 'invalid' ? ' ' : thread);
    assert.equal(fs.readFileSync(path.join(home, 'inspection'), 'utf8'), scenario === 'invalid' ? '' :
      'getUserInfo\nlistThreads\n' + (valid || scenario === 'unfinished' ? 'getThreadMessagesPage\n' : ''));
  }
});

test('verified helper: unopened working chat needs a current owner-triggered dialog; context is read-only', async t => {
  const request = { requestId: 'r1', status: 'pending', method: 'ui.select', params: { options: {
    title: 'Export now?', message: 'Public comments only.', requireHuman: true, options: ['Export CSV', 'Wait'],
  } } };
  const event = (name: string, data: unknown) => ({ method: 'plugin_message', params: { message: { event: `plugin.ui.${name}`, data } } });
  const added = event('request_added', { request });
  for (const [scenario, events] of Object.entries({
    open: [added], snapshot: [event('snapshot', { requests: [request] })], missing: [],
    closed: [added, event('request_settled', { requestId: 'r1' })],
    conflicting: [added, event('request_removed', { requestId: 'r2', request })],
    stale: [added, { method: 'thread_truncated', params: { truncateFromMessage: 'M-counts' } }],
    relay: [added],
  })) {
    const home = fixture(t);
    fs.writeFileSync(path.join(home, 'sidebar.json'), JSON.stringify({ meta: { lastKnownAgentState: { state: 'running_tools' } } }));
    fs.writeFileSync(path.join(home, 'dialog.json'), JSON.stringify(events));
    if (scenario === 'relay') fs.writeFileSync(path.join(home, 'trigger.json'), JSON.stringify({ fromExecutorThreadID: 'T-parent' }));
    await run(home, async (api, origin) => {
      await api('/catch-up', {});
      await api('/catch-up', {});
      const { record, dialogs }: Awaited<ReturnType<typeof import('../server/coordinator-service.ts').cueDeck>> = await api();
      assert.equal(record.asks.length, scenario === 'open' ? 1 : 0, scenario);
      assert.equal(dialogs.length, scenario === 'open' ? 1 : 0, scenario);
      if (scenario === 'open') {
        const [ask] = record.asks;
        assert.deepEqual(dialogs[0], { ask: ask.id, requestId: 'r1', hash: ask.sources[0].hash, question: 'Export now?',
          spokenDetail: 'Public comments only. Choices: “Export CSV”, “Wait”', revision: JSON.stringify([request.method, request.params.options]),
          detail: 'Public comments only.\nChoices: “Export CSV”, “Wait”\nBefore the dialog: The export has 38 public comments.' });
        assert.equal(ask.question, 'Export now?');
        assert.equal(ask.summary, 'Answer in the original chat.\nPublic comments only.\nChoices: “Export CSV”, “Wait”\nBefore the dialog: The export has 38 public comments.');
        assert.deepEqual(ask.sources.map(s => [s.thread, s.message, s.dialog]), [[thread, '', 'r1']]);
        assert.equal(ask.provisional, true);
        const answer = async (result: unknown, options = request.params.options, requestId = 'r1', clicked: unknown = true) =>
          (await fetch(`${origin}/api/chats/${thread}/dialog`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestId, revision: JSON.stringify([request.method, options]), result, clicked }) })).status;
        assert.equal(await answer('Wait', { ...request.params.options, title: 'Publish now?' }), 409);
        assert.equal(await answer('Wait', request.params.options, 'r2'), 409);
        assert.equal(await answer('Wait', request.params.options, 'r1', 'true'), 400);
        assert.equal(await answer('wait'), 400);
        assert.equal(await answer(false), 400);
        assert(!fs.existsSync(path.join(home, 'dialog-replies')));
        assert.equal(await answer('Wait'), 200);
        assert.equal(await answer('Wait'), 409);
        assert.deepEqual((await api()).dialogs, [], 'a closed question cannot be spoken while settlement is still pending');
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'dialog-replies'), 'utf8')), { requestId: 'r1', result: 'Wait' });
        await api('/catch-up', {});
        const after = (await api()).record;
        assert.equal(after.asks[0].state, 'resolved');
        assert.equal(after.directions.length, 0, 'dialog closure is not a delivery receipt');
      }
      assert.equal(record.directions.length, 0);
      assert.equal(record.reports?.length ?? 0, 0);
      assert.equal(fs.readFileSync(path.join(home, 'resumes.log'), 'utf8'), 'resume\n');
      for (const log of ['worker.jsonl', 'puck.log']) assert.equal(fs.existsSync(path.join(home, log)), false);
    });
  }
});

test('original chat requires a click assertion for human answers, not ordinary input', async t => {
  const home = fixture(t);
  const requests = [
    ['ui.confirm', { requireHuman: true }],
    ['ui.select', { requireHuman: true, options: ['Wait'], allowOther: true }],
    ['ui.input', { requireHuman: true }],
    ['ui.input', {}],
    ['ui.select', { options: ['Wait', 'Ship '] }],
    ['ui.confirm', undefined],
  ].map(([method, options], i) => ({ requestId: `r${i}`, method, status: 'pending', params: { options } }));
  fs.writeFileSync(path.join(home, 'dialog.json'), JSON.stringify([{ method: 'plugin_message', params: {
    message: { event: 'plugin.ui.snapshot', data: { requests } },
  } }]));
  await run(home, async (_, origin) => {
    const expected = [];
    for (const [i, result] of [false, 'Later', '  exact text  ', '', 'Wait', true].entries()) {
      const { requestId, method, params } = requests[i];
      const revision = JSON.stringify([method, params.options]);
      const send = async (clicked?: boolean) => (await fetch(`${origin}/api/chats/${thread}/dialog`, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, revision, result, clicked }),
      })).status;
      if (i < 3) {
        assert.equal(await send(), 400);
        assert.equal(await send(false), 400);
        assert.equal(await send(true), 200);
      } else assert.equal(await send(), 200);
      expected.push({ requestId, result });
    }
    const log = fs.readFileSync(path.join(home, 'dialog-replies'), 'utf8');
    assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line)), expected);
  });
});

test('verified helper: import a legacy interval once, then keep the explicit setting across windows and restart', async t => {
  const home = fixture(t);
  await run(home, async api => {
    assert.deepEqual(await api('/interval', { interval: 300000, migrate: true }), { interval: 300000 });
    assert.deepEqual(await api('/interval', { interval: 30000, migrate: true }), { interval: 300000 });
    assert.deepEqual(await api('/interval', { interval: 60000, migrate: false }), { interval: 60000 });
    await api('/interval', { interval: 1000, migrate: false }, 400);
  });
  await run(home, async api => {
    assert.deepEqual(await api('/interval', { interval: 300000, migrate: true }), { interval: 60000 });
  });
});

test('verified helper: visits and delivery changes invalidate both windows without disclosing content in events', async t => {
  const home = fixture(t);
  await run(home, async (api, origin) => {
    await api('/catch-up', {});
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
    try {
      async function connect() {
        const response = await fetch(`${origin}/api/events?visible=1`, { headers: { Origin: origin }, signal });
        assert.equal(response.status, 200);
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        return async (name: string) => {
          for (;;) {
            while (!buffer.includes('\n\n')) {
              const { done, value } = await reader.read();
              assert(!done);
              buffer += value;
            }
            const end = buffer.indexOf('\n\n');
            const event = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (event.startsWith(`event: ${name}\n`)) return event;
          }
        };
      }
      const first = await connect();
      await first('hello');
      // The first visible window runs a check. Drain its invalidation before testing the edit.
      await first('cue');
      const second = await connect();
      await second('hello');
      const { generation, record } = await api();
      const ask = record.asks[0];
      assert(!ask.touched);
      await api('', { generation, revision: record.revision, change: { kind: 'opened', id: ask.id } });
      for (const next of [first, second]) {
        assert.equal(await next('cue'), 'event: cue\ndata: {}');
        assert.equal((await api()).record.asks[0].touched, true);
      }
      assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
      const request = { generation, revision: (await api()).record.revision, ask: ask.id, text: 'Why exclude private comments?' };
      const { legs, evidence } = await api('/direction/plan', request);
      const id = `d-${randomUUID()}`;
      await api('/direction', { ...request, id, legs, evidence, questionOnly: true, corrects: null });
      for (const next of [first, second]) {
        // The reservation and the transport result can land on either side of a window read.
        assert.equal(await next('cue'), 'event: cue\ndata: {}');
        assert.equal(await next('cue'), 'event: cue\ndata: {}');
        assert.equal((await api('/directions')).directions[0].legs[0].state, 'received');
      }
      await api(`/direction/legs/${id}-1/cancel`, {}, 409);
      assert.equal((await api('/directions')).directions[0].legs[0].state, 'received');
    } finally { stop.abort(); }
  });
});

test('verified helper: both private waits surface but only the attributed prompt queues a reading', async t => {
  const ids = [`T-${randomUUID()}`, `T-${randomUUID()}`];
  for (const attributed of ids) {
    const home = fixture(t);
    fs.writeFileSync(path.join(home, 'paired.json'), JSON.stringify({ ids, attributed }));
    await run(home, async (api, origin) => {
      // Home needs the waiting rows even when the Puck conversation search is unavailable.
      const response = await fetch(`${origin}/api/coordinator?workOnly=1`, { headers: { Origin: origin } });
      assert.equal(response.status, 200);
      const { work, conversations } = await response.json();
      assert.deepEqual(work.filter((w: any) => w.standalone && w.asking).map((w: any) => w.id).sort(), [...ids].sort());
      assert.deepEqual(conversations, []);
      assert(!fs.existsSync(path.join(home, 'amp.unexpected')));
      const status = await api('/catch-up', {});
      assert.equal(status.checked, 2);
      assert.equal(status.waiting, 1);
      const { record }: { record: CueRecord } = await api();
      assert.deepEqual(record.reports?.map(r => r.thread).sort(), [...ids].sort());
      assert.deepEqual(record.asks.map(a => a.sources[0].thread).sort(), [...ids].sort());
      const watch = JSON.parse(fs.readFileSync(path.join(home, '.cue/state/cue-producer-user_fixture-watch.json'), 'utf8'));
      assert.deepEqual(watch.pending.map((r: any) => r.thread), [attributed]);
      assert(!fs.existsSync(path.join(home, 'puck.log')));
      assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
    });
  }
});

test('verified helper: only a current flag on the matching finished turn raises an immediate ask', async t => {
  const home = fixture(t);
  const at = Number(start) - 120000;
  const updatedAt = new Date(at + 30000).toISOString();
  const statusMessage = { waitingOnInput: true, updatedAt, text: 'Waiting for input' };
  const meta = { lastUserMessageBy: 'user_fixture', lastUserMessageAt: new Date(at).toISOString(),
    lastKnownAgentState: { state: 'idle', messageID: 'M-counts', updatedAt } };
  const sidebar = (row: object) => fs.writeFileSync(path.join(home, 'sidebar.json'), JSON.stringify(row));
  sidebar({ statusMessage: null });
  await run(home, async api => {
    for (const row of [
      { statusMessage: null },
      { statusMessage: { ...statusMessage, waitingOnInput: false } },
      { statusMessage: { ...statusMessage, updatedAt: meta.lastUserMessageAt } },
      { statusMessage, meta: { ...meta, lastUserMessageAt: 'invalid' } },
      { statusMessage, meta: { ...meta, lastKnownAgentState: { ...meta.lastKnownAgentState, messageID: 'M-not-loaded' } } },
    ]) {
      sidebar(row);
      await api('/catch-up', {});
      assert.equal((await api()).record.asks.length, 0, JSON.stringify(row));
    }
    sidebar({ statusMessage: { ...statusMessage, text: '' } });
    await api('/catch-up', {});
    const { record } = await api();
    assert.deepEqual(record.asks.map((a: any) => a.question), ['Which comments should I export?']);
    assert.equal(record.reports.length, 1);
    assert(!fs.existsSync(path.join(home, 'puck.log')));
    assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
  });
});

test('verified helper: the sidebar author cannot override a mismatched time, foreign, relayed or scheduled prompt', async t => {
  const triggers = [{ fromUserID: 'someone-else' }, { sentAt: Number(start) - 120001 }, { fromUserID: 'user_fixture', fromExecutorThreadID: 'T-parent' },
    { fromUserID: 'user_fixture', fromAutomation: true, automationType: 'schedule' }];
  for (const trigger of triggers) for (const deferred of [false, true]) {
    const home = fixture(t);
    if (deferred) await run(home, async api => {
      await api('/catch-up', {});
      assert.equal((await api()).record.asks.length, 1);
      assert(!fs.existsSync(path.join(home, 'puck.log')));
    });
    fs.writeFileSync(path.join(home, 'trigger.json'), JSON.stringify(trigger));
    await run(home, async api => {
      const result = await api('/catch-up', { now: true });
      assert.equal(result.read, 0);
      assert.equal(result.waiting, 0);
      const { record } = await api();
      assert.equal(record.reports[0].message, 'M-counts');
      assert.equal(record.asks.length, deferred ? 1 : 0, 'no new ask or destructive rewrite of saved decisions');
      assert(!fs.existsSync(path.join(home, 'puck.log')));
      assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
    });
  }
});

test('verified helper: a queued report cannot reach the model after the work acquires a parent or audience', async t => {
  for (const row of [{ parentThreadID: 'T-new-parent' }, { sharedUserIDs: ['user_other'] }]) {
    const home = fixture(t);
    await run(home, async api => {
      assert.equal((await api('/catch-up', {})).waiting, 1);
    });
    fs.writeFileSync(path.join(home, 'sidebar.json'), JSON.stringify(row));
    await run(home, async api => {
      const result = await api('/catch-up', { now: true });
      assert.equal(result.checked, 0);
      assert.equal(result.read, 0);
      assert(!fs.existsSync(path.join(home, 'puck.log')));
      assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
    });
  }
});

test('verified helper: temporary Space membership failure retains the unflagged batch across restart', async t => {
  const home = fixture(t);
  fs.writeFileSync(path.join(home, 'sidebar.json'), JSON.stringify({ statusMessage: null }));
  await run(home, async api => {
    assert.equal((await api('/catch-up', {})).waiting, 1);
    assert.equal((await api()).record.asks.length, 0);
  });
  fs.writeFileSync(path.join(home, 'space'), '');
  fs.writeFileSync(path.join(home, 'missing-members'), '');
  await run(home, async (api, origin) => {
    const response = await fetch(`${origin}/api/coordinator?workOnly=1`, { headers: { Origin: origin } });
    const space = (await response.json()).work.find((w: any) => w.id === 'T-space');
    assert.equal(space.sharing, true);
    assert.deepEqual(space.related, ['T-hub']);
    assert.equal(space.standalone, false);
    await api('/catch-up', { now: true }, 503);
    assert.equal((await api()).check.ok, false);
    assert(!fs.existsSync(path.join(home, 'puck.log')));
    fs.unlinkSync(path.join(home, 'missing-members'));
    assert.equal((await api('/catch-up', { now: true })).read, 1);
    assert.equal((await api('/catch-up', { now: true })).read, 0);
    assert.equal(fs.readFileSync(path.join(home, 'puck.log'), 'utf8'), 'reading\n');
  });
});

test('verified helper: unavailable readings retain a provisional ask, evidence and the warning across restart', async t => {
  const home = fixture(t);
  fs.writeFileSync(path.join(home, 'no-model'), '');
  for (const first of [true, false]) {
    await run(home, async api => {
      await api('/catch-up', {});
      if (first) assert(!fs.existsSync(path.join(home, 'refused.log')));
      await api('/catch-up', { now: true }, first ? 500 : 200);
      const { modelNotice, record, deck } = await api();
      assert.match(modelNotice, /unavailable/);
      assert.equal(deck.length, 1);
      assert.equal(record.asks[0].question, 'Which comments should I export?');
      assert.match(record.reports[0].text, /12 private comments/);
      assert.equal(fs.readFileSync(path.join(home, 'refused.log'), 'utf8'), 'refused\n');
      assert(!fs.existsSync(path.join(home, 'puck.log')));
    });
  }
});

test('verified helper: an edit during Puck socket resume prevents append even with a warm history cache', async t => {
  const home = fixture(t);
  await run(home, async api => {
    await api('/catch-up', { now: true });
    const { generation, record } = await api();
    const ask = record.asks[0].id;
    assert.deepEqual(await api(`/discussion?ask=${ask}`), []);
    fs.writeFileSync(path.join(home, 'edit-on-resume'), '');
    try {
      await api('/discussion', { id: randomUUID(), provider: 'puck', ask, text: 'Why exclude private comments?', generation, revision: record.revision }, 503);
    } finally {
      assert(fs.existsSync(path.join(home, 'edited')));
      assert.equal(fs.readFileSync(path.join(home, 'puck.log'), 'utf8'), 'reading\n');
      assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
    }
  });
});

test('verified helper: review a newer reply before answering the other decision from the same worker', async t => {
  const home = fixture(t);
  fs.writeFileSync(path.join(home, 'sibling'), '');
  const log = path.join(home, 'worker.jsonl');
  const writes = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(row => JSON.parse(row).content[0].text);
  for (const [index, text] of ['Export public comments only.', 'Use CSV for the export.'].entries()) {
    await run(home, async api => {
      await api('/catch-up', { now: true });
      const { generation, record } = await api();
      const ask = record.asks.find((a: { question: string }) => a.question === (index ? 'Format: CSV or JSON?' : 'Which comments should I export?'));
      const request = { generation, revision: record.revision, ask: ask.id, text };
      if (!index) {
        assert.equal(record.asks.length, 2);
        await api('/direction/plan', { ...request, ask: record.asks.find((a: { id: string }) => a.id !== ask.id).id, text: 'CSV' }, 409);
      } else {
        assert.match(ask.pending.summary, /Exported 38/);
        assert.deepEqual(ask.pending.sources.map((s: { message: string }) => s.message), ['M-counts', 'M-file']);
        await api('/direction/plan', request, 409);
        await api('', { generation, revision: record.revision, change: { kind: 'review', id: ask.id } });
        request.revision = (await api()).record.revision;
        await api('/direction/plan', { ...request, text: 'CSV' }, 409);
        assert.deepEqual(writes(), ['Export public comments only.']);
      }
      const { legs, evidence } = await api('/direction/plan', request);
      const id = `d-${randomUUID()}`;
      await api('/direction', { ...request, id, legs, evidence, corrects: null });
      for (let i = 0; (await api('/directions')).directions.at(-1).legs[0].state !== 'received'; i++) {
        assert(i < 40, 'the current worker must accept the reviewed decision');
        await wait(100);
      }
    });
  }
  assert.deepEqual(writes(), ['Export public comments only.', 'Use CSV for the export.']);
});

for (const [reason, echo] of Object.entries({
  'altered words': { text: 'Different instruction.' },
  'another author': { meta: { fromUserID: 'user_other' } },
  'a relay': { meta: { fromExecutorThreadID: 'T-parent' } },
  'automation': { meta: { fromAutomation: true } },
  'a scheduled trigger': { meta: { automationType: 'schedule' } },
  'an owner-labelled event': { meta: { fromUserID: 'user_fixture', automationType: 'event' } },
})) test(`a claimed ID with ${reason} cannot trigger a new personal ask after restart`, async t => {
  const home = fixture(t);
  fs.writeFileSync(path.join(home, 'missing-sender'), '');
  fs.writeFileSync(path.join(home, 'answer.json'), JSON.stringify(echo));
  await run(home, async api => {
    await api('/catch-up', {});
    const { generation, record } = await api();
    const request = { generation, revision: record.revision, ask: record.asks[0].id, text: 'Export public comments only.' };
    const { legs, evidence } = await api('/direction/plan', request);
    await api('/direction', { ...request, id: `d-${randomUUID()}`, legs, evidence, corrects: null });
    for (let i = 0; !fs.existsSync(path.join(home, 'worker.jsonl')); i++) {
      assert(i < 40);
      await wait(100);
    }
  });
  await run(home, async api => {
    await api('/catch-up', { now: true });
    const { record } = await api();
    assert.deepEqual(record.asks.map((a: any) => a.state), ['open']);
    assert.equal((await api('/directions')).directions[0].legs[0].state, 'unconfirmed');
    assert(!record.reports.find((r: any) => r.message === 'M-file').ask);
    assert.equal(fs.readFileSync(path.join(home, 'worker.jsonl'), 'utf8').trim().split('\n').length, 1);
  });
});

for (const meta of [{}, { agentMode: 'smart' }]) test(`missing sender (${JSON.stringify(meta)}): exact claimed direction proves delivery, next decision survives restart and accepts a separate answer`, async t => {
  const home = fixture(t);
  fs.writeFileSync(path.join(home, 'missing-sender'), '');
  fs.writeFileSync(path.join(home, 'answer.json'), JSON.stringify({ meta }));
  fs.writeFileSync(path.join(home, 'trigger.json'), '{}');
  await run(home, async api => {
    await api('/catch-up', { now: true });
    assert(!fs.existsSync(path.join(home, 'puck.log')), 'a local flag does not authorize model reading');
    const { generation, record } = await api();
    const request = { generation, revision: record.revision, ask: record.asks[0].id, text: 'Export public comments only.' };
    const { legs, evidence } = await api('/direction/plan', request);
    await api('/direction', { ...request, id: `d-${randomUUID()}`, legs, evidence, corrects: null });
    for (let i = 0; (await api('/directions')).directions[0].legs[0].state !== 'received'; i++) {
      assert(i < 80, 'the scoped random ID and exact words must match');
      await wait(100);
    }
  });
  await run(home, async (api, origin) => {
    await api('/catch-up', { now: true });
    const { record, generation } = await api();
    const [leg] = (await api('/directions')).directions[0].legs;
    assert.equal(leg.state, 'received');
    assert.equal(leg.unattributed, false);
    assert.deepEqual(record.asks.map((a: any) => a.state), ['resolved', 'open']);
    const report = record.reports.find((r: any) => r.message === 'M-file');
    assert.equal(report.ask, record.asks[0].id);
    assert.equal(report.seen, false);
    assert.match(report.text, /Should I send the file\?/);
    const { work } = await (await fetch(`${origin}/api/coordinator?workOnly=1`, { headers: { Origin: origin } })).json();
    assert.equal(work.find((w: any) => w.id === thread).asking, 'Should I send the file?');
    assert.equal(record.asks[1].question, 'Should I send the file?');
    const request = { generation, revision: record.revision, ask: record.asks[1].id, text: 'Keep the file private.' };
    const { legs, evidence } = await api('/direction/plan', request);
    await api('/direction', { ...request, id: `d-${randomUUID()}`, legs, evidence, corrects: null });
    for (let i = 0; (await api('/directions')).directions[1].legs[0].state !== 'received'; i++) {
      assert(i < 50, 'new, independent direction should reach the same worker');
      await wait(100);
    }
  });
  assert.deepEqual(fs.readFileSync(path.join(home, 'worker.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).content[0].text),
    ['Export public comments only.', 'Keep the file private.']);
});

test('verified helper: discuss without sending, give one answer, recover transcript, receipt and attributed follow-up', async t => {
  const home = fixture(t);
  const log = path.join(home, 'worker.jsonl');
  const puck = () => fs.readFileSync(path.join(home, 'puck.log'), 'utf8');
  const text = 'Export public comments only';
  const question = 'Which comments should I export?';
  const summary = '38 public comments and 12 private comments.';
  const id = 'd-comments-0000000001';
  const saved = await run(home, async api => {
    // Startup can already have discovered the flag. Force the pending reading now.
    const check = await api('/catch-up', { now: true });
    assert.equal(check.checked, 1);
    assert.equal(check.read, 1);
    assert.deepEqual(check.skipped, []);
    assert.equal((await api('/catch-up', { now: true })).read, 0);
    assert.equal(puck(), 'reading\n');
    const { generation, record, staleSources, check: health } = await api();
    assert.equal(health.ok, true);
    assert.equal(health.waiting, false);
    assert.deepEqual(staleSources, []);
    assert.equal(record.asks.length, 1);
    const [ask] = record.asks;
    assert.equal(ask.state, 'open');
    assert.equal(ask.question, question);
    assert.equal(ask.summary, summary);
    assert.deepEqual(ask.sources, [source('M-counts', `${summary}\n\n${question}`)]);
    const discussion = `/discussion?ask=${encodeURIComponent(ask.id)}`;
    assert.deepEqual(await api(discussion), []);
    const why = 'Why exclude private comments?';
    const report = record.reports!.find(r => r.message === 'M-counts')!;
    const shown = resolveScreenRequest({ ...report, revision: report.hash }, 'highlight "12 private comments"');
    assert.ok(shown);
    const command = { generation, revision: record.revision, ask: ask.id, source: ask.sources[0], text: 'highlight "12 private comments"' };
    assert.deepEqual((await api()).assistance, { evidence: false, priority: false });
    await api('/suggest', { generation, revision: record.revision, source: ask.sources[0] }, 409);
    await api('/suggest', { generation, revision: record.revision, request: 'Atlas first' }, 409);
    assert.deepEqual(await api('/screen', command), shown);
    const nav = { generation, revision: record.revision, ask: null, choice: null, text: 'show me' };
    assert.deepEqual(await api('/screen', nav), { action: 'ask', ask: ask.id });
    assert.deepEqual(await api('/screen', { ...nav, text: 'next' }), { action: 'ask', ask: ask.id });
    assert.deepEqual(await api('/screen', { ...nav, ask: ask.id, text: 'open details' }), { action: 'drawer', drawer: 'evidence', ask: ask.id });
    assert.deepEqual(await api('/screen', { ...nav, text: "open what's in play" }), { action: 'drawer', drawer: 'overview', ask: null });
    assert.deepEqual(await api('/screen', { ...nav, text: 'What’s waiting on me?' }), { action: 'drawer', drawer: 'overview', ask: null, waiting: 'all' });
    assert.deepEqual(await api('/screen', { ...nav, ask: ask.id, text: 'What else is waiting?' }), { action: 'drawer', drawer: 'overview', ask: ask.id, waiting: 'others' });
    await api('/screen', { ...nav, text: 'What is waiting on me? Send it.' }, 409);
    for (const invalid of [{ text: 'open details' }, { text: 'approve' }, { ask: 'missing' }, { revision: record.revision - 1 },
      { choice: { mode: 'only', project: 'missing', name: 'Missing' } }, { ask: ask.id, text: 'next' }]) {
      await api('/screen', { ...nav, ...invalid }, 409);
    }
    await api('/screen', { ...nav, selector: 'button' }, 400);
    await api('/screen', { ...nav, choice: { mode: 'send' } }, 400);
    for (const invalid of [{ revision: record.revision - 1 }, { generation: randomUUID() }, { ask: 'other' },
      { source: { ...command.source, hash: 'old' } }, { text: 'show option 1' }, { text: 'highlight "missing"' }]) {
      await api('/screen', { ...command, ...invalid }, 409);
    }
    await api('/screen', { ...command, selector: 'button' }, 400);
    assert.equal((await api()).record.revision, record.revision);
    assert.equal(puck(), 'reading\n');
    const lines = await api('/discussion', { id: randomUUID(), provider: 'puck', ask: ask.id, text: why, shown, generation, revision: record.revision });
    assert.deepEqual(lines[0].shown, shown);
    assert.deepEqual(lines.map(({ role, text }: { role: string; text: string }) => ({ role, text })), [
      { role: 'user', text: why },
      { role: 'agent', text: 'The 12 private comments are not for public distribution.' },
    ]);
    assert.deepEqual(await api(discussion), lines);
    assert.deepEqual((await api('/directions')).directions, []);
    assert(!fs.existsSync(log), 'discussion must not message the worker');
    // Opening the ask for discussion changes the visible revision, even though the evidence is identical.
    const visible = await api();
    assert.equal(visible.generation, generation);
    assert(visible.record.revision > record.revision);
    const request = { ask: ask.id, text, generation: visible.generation, revision: visible.record.revision };
    const plan = await api('/direction/plan', request);
    assert.deepEqual(plan.legs, [{ destination: thread, text }]);
    assert.match(plan.evidence, /^[a-f0-9]{64}$/);
    const send = { ...request, id, corrects: null, legs: plan.legs, evidence: plan.evidence };
    for (const stale of [{ revision: record.revision }, { generation: randomUUID() }]) {
      await api('/direction/plan', { ...request, ...stale }, 409);
      await api('/direction', { ...send, ...stale }, 409);
    }
    assert.deepEqual((await api('/directions')).directions, []);
    assert.deepEqual((await api()).record, visible.record);
    assert(!fs.existsSync(log), 'planning and stale requests must not message the worker');
    fs.writeFileSync(path.join(home, 'linked'), '');
    await api('/direction', send, 409);
    assert(!fs.existsSync(log), 'an unlisted parent still disqualifies the recipient');
    assert.deepEqual((await api('/directions')).directions, []);
    fs.unlinkSync(path.join(home, 'linked'));
    assert.equal(puck(), 'reading\ndiscussion\n');
    let view = await api('/direction', send);
    for (let i = 0; view.directions[0]?.legs[0]?.state !== 'received'; i++) {
      assert(i < 60, JSON.stringify(view));
      await wait(250);
      view = await api('/directions');
    }
    assert.equal(view.directions.length, 1);
    const [direction] = view.directions;
    assert.equal(direction.id, id);
    assert.equal(direction.ask, ask.id);
    assert.equal(direction.question, question);
    assert.equal(direction.text, text);
    assert.equal(direction.legs.length, 1);
    const [leg] = direction.legs;
    assert.equal(leg.destination, thread);
    assert.equal(leg.text, text);
    assert.match(leg.messageId, /^M-[a-zA-Z0-9]{22}$/);
    const history = fs.readFileSync(log, 'utf8');
    const { sentAt, ...append } = JSON.parse(history);
    assert.deepEqual(append, { thread, messageId: leg.messageId, agentMode: 'smart', content: [{ type: 'text', text }] });
    // An actor ACK alone isn't a receipt. The helper must have read this user message back from history.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'receipt.json'), 'utf8')), {
      role: 'user', protocolMessageID: leg.messageId, content: append.content, state: { type: 'complete' },
      createdAt: new Date(sentAt).toISOString(), meta: { fromUserID: 'user_fixture', sentAt },
    });
    return { history, view, record: (await api()).record, ask: ask.id, discussion, lines };
  });
  const after = await run(home, async api => {
    // Startup may have attributed the new report already, changing the original ask's state.
    assert.deepEqual((await api()).record.directions, saved.record.directions);
    const recovered = await api('/directions');
    assert.deepEqual(recovered, saved.view);
    const name = () => ({ title: 'Comment export', project: { name: 'Field Notes' } });
    const [answer] = recovered.directions;
    const arrival = receiptQuery('Did it arrive?')!;
    assert.equal(receiptFor(arrival, saved.ask, recovered.directions, name), answer);
    assert.equal(receiptFor(arrival, 'different', recovered.directions, name), undefined);
    const named = receiptQuery('What did I tell Field Notes?')!;
    assert.equal(receiptFor(named, null, recovered.directions, name), answer);
    const other = { ...answer, legs: [{ ...answer.legs[0], destination: 'T-other' }] };
    assert.equal(receiptFor(named, null, [answer, other], name), 'ambiguous');
    const updated = { ...answer.legs[0], text: 'Updated scope', state: 'unconfirmed' };
    const split = { ...answer, id: 'split', legs: [other.legs[0], updated] };
    assert.equal(receiptFor(arrival, saved.ask, [answer, split], name), 'ambiguous');
    assert.deepEqual(receiptFor(named, null, [answer, split], id => id === thread ? name() : { title: 'Other', project: null }),
      { ...split, text: updated.text, legs: [updated] });
    assert.equal(receiptQuery('Why exclude private comments?'), undefined);
    assert.deepEqual(await api(saved.discussion), saved.lines);
    // Try Now still checks the flag immediately, but the two-minute reading floor survives restart.
    const check = await api('/catch-up', { now: true });
    assert.equal(check.checked, 1);
    assert.equal(check.read, 0);
    assert.equal(check.waiting, 1);
    assert.deepEqual(check.skipped, []);
    const record: CueRecord = (await api()).record;
    const reply = 'Exported 38 public comments. Should I send the file?';
    const ref = source('M-file', reply);
    const report = record.reports?.find(r => r.message === ref.message);
    assert(report && !report.seen);
    assert.equal(report.text, reply);
    assert.equal(report.hash, ref.hash);
    assert.equal(report.thread, ref.thread);
    assert.equal(report.ask, saved.ask, 'the reply follows the exact user message in worker history');
    const original = record.asks.find(a => a.id === saved.ask);
    assert.equal(original?.state, 'resolved');
    assert.deepEqual(original.sources, saved.record.asks[0].sources);
    const fresh = record.asks.filter(a => a.id !== saved.ask && a.state === 'open');
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].question, 'Should I send the file?');
    assert.deepEqual(fresh[0].sources, [ref]);
    const followUp = { generation: (await api()).generation, revision: record.revision, ask: saved.ask, source: ref, text: 'show block 1' };
    assert.deepEqual(await api('/screen', followUp), resolveScreenRequest({ ...report, revision: ref.hash }, followUp.text));
    await api('/screen', { ...followUp, ask: fresh[0].id, source: original.sources[0] }, 409);
    assert.deepEqual(await api(`/discussion?ask=${encodeURIComponent(fresh[0].id)}`), [], 'do not carry discussion into the new ask');
    const repeated = await api('/catch-up', { now: true });
    assert.equal(repeated.read, 0);
    assert.equal(repeated.waiting, 1);
    assert.deepEqual((await api()).record, record);
    return record;
  });
  await run(home, async api => {
    assert.deepEqual((await api()).record, after);
    assert.deepEqual(await api(saved.discussion), saved.lines);
    assert.deepEqual(await api('/directions'), saved.view);
    assert.equal((await api('/catch-up', { now: true })).read, 0);
    assert.deepEqual((await api()).record, after);
  });
  assert.equal(fs.readFileSync(log, 'utf8'), saved.history, 'no replay on restart or catch-up');
  assert.equal(puck(), 'reading\ndiscussion\n', 'repeated Try Now must not start another Puck reading');
  assert(!fs.existsSync(path.join(home, 'amp.unexpected')));
  // Check the actual worker journal after shutdown, not the separate opt-in Puck journal.
  const state = path.join(home, '.cue', 'state');
  const snapshot = path.join(home, 'snapshot'), current = path.join(home, 'current');
  fs.mkdirSync(snapshot);
  for (const name of ['cue-record-v1.json', 'cue-record-v1.sqlite', 'cue-directions']) {
    fs.cpSync(path.join(state, name), path.join(snapshot, name), { recursive: true });
  }
  fs.cpSync(snapshot, current, { recursive: true });
  assert.equal(preflight(snapshot, current, snapshotDigest(snapshot)), 1);
});
