import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';

test('local Cue switches to Puck only by choice and returns private advice to the same ask', async t => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/fallback-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  Object.assign(process.env, { HOME: home, CUE_HOME: home, CUE_LOCAL_AUTH: '1', CUE_RUNNER_ID: 'synthetic', CUE_AMP_BIN: `${home}/amp` });
  for (const key of ['PUBLIC_URL', 'CUE_ACCOUNT_AUTH', 'CUE_PORTAL_ORIGIN', 'CUE_PORTAL_OWNER_ID']) delete process.env[key];
  fs.writeFileSync(`${home}/amp`, '#!/bin/sh\ncase "$1" in projects|threads) echo "[]";; *) exit 1;; esac\n', { mode: 0o700 });
  const owner = 'user_fixture', local = fetch;
  const messages = new Map<string, any[]>();
  const puck: string[] = [], codex: string[] = [], archived: string[] = [], unexpected: string[] = [];
  const assistant = (text: string) => ({ role: 'assistant', protocolMessageID: `M-${crypto.randomUUID()}`,
    state: { type: 'complete', stopReason: 'end_turn' }, content: [{ type: 'text', text }] });
  const row = (id: string) => ({ id, title: id, creatorUserID: owner, created: 1, archived: archived.includes(id),
    agentMode: id.startsWith('T-puck') ? 'puck' : 'gpt', meta: { lastKnownAgentState: { state: 'idle' } } });
  let count = 0, fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { method, params, agentMode } = JSON.parse(String(init.body));
    if (url === 'https://ampcode.com/api/thread-actors' && agentMode === 'puck') {
      const threadId = `T-puck-${++count}`;
      messages.set(threadId, []);
      return Response.json({ threadId });
    }
    const ok = (result: unknown) => Response.json({ ok: true, result });
    switch (method) {
      case 'getUserInfo': return ok({ id: owner });
      case 'listSidebarRecentThreads': return ok({ recentThreads: [...messages.keys()].map(row) });
      case 'listThreads': return ok({ threads: (params.threadIDs ?? [...messages.keys()]).map(row) });
      case 'getThreadMessagesPage': return ok({ messages: messages.get(params.thread)!.slice(params.fromIndex, params.fromIndex + params.limit), nextMessageIndex: null });
      case 'updateThread': return ok({});
      default: unexpected.push(method ?? 'unknown'); throw Error('Offline only');
    }
  });
  const { initializeAccountAuth, stopAccountAuth } = await import('../server/account-auth.ts');
  await initializeAccountAuth('synthetic');
  t.after(() => stopAccountAuth());
  const { handleApi } = await import('../server/api.ts');
  const { ThreadSocket } = await import('../server/amp/threadSocket.ts');
  const { threadCommands } = await import('../server/amp/cli.ts');
  const { ChatGPT } = await import('../server/chatgpt.ts');
  const { ChatGPTProfile } = await import('../server/chatgpt-profile.ts');
  const { PATHS } = await import('../server/config.ts');
  const { cueKnowledge, cueRoute } = await import('../server/coordinator-service.ts');
  const { cueSourceHash } = await import('../server/cue-store.ts');
  const profile = new ChatGPTProfile(path.join(PATHS.state, 'agents', owner));
  await profile.update('fixture', async () => ({ client: 'fixture', subject: 'one', id: 'one', access: 'fake', refresh: 'fake',
    identity: 'fixture', scope: 'chatgpt.tokens.use.direct', expires: Date.now() + 600000 }));
  t.mock.method(ChatGPT.prototype, 'discuss', async (prompt: string) => {
    codex.push(prompt);
    if (prompt.startsWith('Cue routing.')) return '{"intent":"discuss"}';
    return prompt.includes('indigo') ? 'Codex remembered indigo.' : 'Codex remembered amber.';
  });
  t.mock.method(threadCommands, 'archive', async (id: string) => { archived.push(id); });
  const sockets = new Set<InstanceType<typeof ThreadSocket>>();
  t.after(() => { for (const socket of sockets) socket.close(); });
  t.mock.method(ThreadSocket.prototype, 'open', async function(this: InstanceType<typeof ThreadSocket>) {
    sockets.add(this);
    this.log = [{ method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: { requests: [] } } } }];
  });
  t.mock.method(ThreadSocket.prototype, 'request', async function(this: InstanceType<typeof ThreadSocket>, method, params) {
    if (method !== 'client_append_user_msg' || params.agentMode !== 'puck' || !this.threadId.startsWith('T-puck')) {
      unexpected.push(this.threadId); throw Error('Blocked non-Puck request');
    }
    const text = params.content[0].text;
    puck.push(text);
    if (fail) throw Error('offline');
    messages.get(this.threadId)!.push({ role: 'user', protocolMessageID: params.messageId, content: params.content },
      assistant(text.startsWith('Cue routing.') ? '{"intent":"discuss"}' : 'Puck recommends a smaller trial.'));
  });
  const service = cueKnowledge();
  for (const [id, question] of [['tile', 'Which tile should we test?'], ['paper', 'Which paper should we use?']]) {
    const thread = `T-${id}`, source = assistant(question);
    messages.set(thread, [source]);
    const read = await service.read();
    await service.change(read.generation, read.record.revision, { kind: 'subject', subject: { id, title: id, project: null } });
    await service.change(read.generation, service.revision(), { kind: 'ask', id: `ask-${id}`, subject: id, content: {
      question, summary: `Compare ${id} samples.`, blocking: null, dueAt: null,
      sources: [{ thread, message: source.protocolMessageID, hash: cueSourceHash(JSON.stringify(source.content)) }],
    } });
  }
  const server = createServer(handleApi);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const api = async (route: string, body?: unknown, status = 200) => {
    const response = await local(`${origin}/api/${route}`, { method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { origin, 'Content-Type': 'application/json' } });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  assert.equal((await api('cue/directions')).routing, false);
  await api('cue/route', { ask: 'ask-tile', text: 'What about cost?' }, 501);
  // The router remains offline in Engine. Exercise provider isolation directly at its service boundary.
  const submit = async (ask: string, text: string, status = 200) => {
    const result = cueRoute({ ask, text, generation: service.generation, revision: service.revision(), id: crypto.randomUUID() }, new AbortController().signal);
    if (status !== 200) return assert.rejects(result, { status });
    return result;
  };
  assert.deepEqual((await api('cue/discussion/ask-tile')).turns, []);
  await submit('ask-tile', 'What about cost?', 409);
  assert.equal(count, 0);
  const { id, name } = (await api('agent-accounts')).accounts[0];
  assert.equal((await api('agent-accounts', { action: 'resume', id })).selected, id);
  assert.equal((await api('cue/discussion/ask-tile')).provider, `Codex · ${name}`);
  assert.equal((await submit('ask-tile', 'What are the risks of amber?')).reply, 'Codex remembered amber.');
  assert.equal((await submit('ask-paper', 'What are the risks of indigo?')).reply, 'Codex remembered indigo.');
  await profile.update('fixture', async () => null);
  assert.match((await api('agent-accounts')).notice, /signed out/);
  const blocked = await api('cue/discussion/ask-tile');
  assert.deepEqual(blocked.turns.map((turn: any) => turn.reply), ['Codex remembered amber.']);
  await submit('ask-tile', 'What about cost?', 409);
  assert.equal(count, 0);
  assert.equal(codex.length, 4);
  const choice = await api('agent-accounts', { action: 'puck' });
  assert.equal(choice.selected, 'puck');
  assert.equal(choice.explicit, true);
  assert.equal(count, 0);
  const answer = await submit('ask-tile', 'What about cost?');
  assert.deepEqual(answer, { intent: 'discuss', reply: 'Puck recommends a smaller trial.' });
  const view = await api('cue/discussion/ask-tile');
  assert.equal(view.provider, 'Amp/Puck');
  assert.deepEqual(view.turns.map((turn: any) => turn.reply), ['Codex remembered amber.', answer.reply]);
  assert.equal(puck.length, 2);
  for (const prompt of puck) {
    assert.match(prompt, /Codex remembered amber/);
    assert.match(prompt, /What are the risks of amber/);
    assert.doesNotMatch(prompt, /paper|indigo/);
  }
  assert.deepEqual(archived, ['T-puck-1']);
  fail = true;
  await submit('ask-tile', 'How much time would it take?', 409);
  assert.equal(puck.length, 3);
  assert.deepEqual(archived, ['T-puck-1', 'T-puck-3']);
  fail = false;
  const pending = submit('ask-tile', 'What are the alternatives?', 409);
  await t.waitFor(() => assert.equal(puck.length, 4), { timeout: 2000 });
  await api('agent-accounts', { action: 'puck' });
  await pending;
  assert.equal(puck.length, 4);
  assert.deepEqual(archived, ['T-puck-1', 'T-puck-3', 'T-puck-4']);
  assert.deepEqual((await api('cue/discussion/ask-tile')).turns, view.turns);
  assert.equal((await submit('ask-paper', 'What about cost?')).reply, answer.reply);
  assert.equal(puck.length, 6);
  for (const prompt of puck.slice(4)) {
    assert.match(prompt, /Codex remembered indigo/);
    assert.doesNotMatch(prompt, /tile|amber|smaller trial/);
  }
  assert.deepEqual(archived, ['T-puck-1', 'T-puck-3', 'T-puck-4', 'T-puck-5']);
  assert.equal(codex.length, 4);
  assert.deepEqual(unexpected, []);
  assert.deepEqual((await service.read()).record.directions, []);
});
