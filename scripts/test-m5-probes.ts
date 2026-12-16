// Count the real history and token paths. Only the HTTP and WebSocket peers are synthetic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { mock, test } from 'node:test';

if (process.argv[2] === '--helper') await measure();
else test('three unchanged sidebar scans never reload busy histories', () => {
  const home = fs.mkdtempSync(`${process.cwd()}/.amp/in/orb-backup/probes-`);
  try {
    const child = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', import.meta.filename, '--helper'], {
      env: { HOME: home, CUE_HOME: home, CUE_LOCAL_AUTH: '1', CUE_AMP_BIN: `${home}/amp`, CUE_PK_KEY: 'fixture', CUE_SENDING: '0' },
      encoding: 'utf8', timeout: 20000,
    });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    const counts = JSON.parse(child.stdout);
    console.log('messagesPage, wsToken, peak:', child.stdout);
    for (const n of [6, 7, 32]) {
      const [pages, tokens, peak] = counts[n];
      assert.deepEqual(pages, n === 6 ? [12, 0, 0] : [0, 0, 0]);
      assert.deepEqual(tokens, n === 6 ? [6, 0, 0] : [n, n, n]);
      assert.equal(peak, 6);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

async function measure() {
  fs.writeFileSync(process.env.CUE_AMP_BIN!, '#!/bin/sh\necho "[]"\n', { mode: 0o700 });
  let pages = 0, tokens = 0, active = 0, peak = 0;
  let threads: any[] = [];
  globalThis.fetch = async (url, init) => {
    const { method, params } = JSON.parse(String(init?.body));
    if (url === 'https://ampcode.com/api/thread-actors') {
      tokens++;
      return Response.json({ wsToken: 'fixture' });
    }
    const ok = (result: object) => Response.json({ ok: true, result });
    if (method === 'getUserInfo') return ok({ id: 'user_fixture' });
    if (method === 'listThreads') return ok({ threads });
    if (method === 'listSidebarRecentThreads') return ok({ recentThreads: threads });
    if (method === 'getThreadMessagesPage') {
      pages++;
      const length = Math.min(params.limit, 60 - params.fromIndex);
      return ok({ messages: Array.from({ length }, (_, i) => ({ role: 'user', protocolMessageID: `m${params.fromIndex + i}`, content: [] })), nextMessageIndex: null });
    }
    throw Error(`Unexpected method ${method}`);
  };
  class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    id: string;
    constructor(url: string) {
      super();
      this.id = new URL(url).searchParams.get('rvt-key')!;
      peak = Math.max(peak, ++active);
      setImmediate(() => this.emit('open'));
    }
    send(raw: string) {
      const { method, id, params } = JSON.parse(raw);
      assert.equal(method, 'client_resume');
      assert.equal(params.version, 73);
      const requests = this.id.endsWith('-0') ? [{ requestId: 'a', status: 'pending' }] : [];
      this.emit('message', JSON.stringify({ method: 'plugin_message', params: { message: {
        event: 'plugin.ui.snapshot', data: this.id.endsWith('-1') ? {} : { requests },
      } } }));
      active--;
      this.emit('message', JSON.stringify({ id, result: {} }));
    }
    close() { this.emit('close', 1000); }
  }
  mock.module('ws', { defaultExport: Socket });
  const { initializeAccountAuth } = await import('../server/account-auth.ts');
  await initializeAccountAuth('fake');
  const { sidebar } = await import('../server/sidebar.ts');
  const { threadSocket } = await import('../server/amp/threadSocket.ts');
  const counts: Record<number, unknown> = {};
  for (const n of [6, 7, 32]) {
    threads = Array.from({ length: n }, (_, i) => ({ id: `T-${n}-${i}`, creatorUserID: 'user_fixture', created: 1,
      agentMode: 'gpt', v: 73, messageCount: 60, meta: { lastKnownAgentState: { state: 'tool_use' } } }));
    const history = [], auth = [];
    peak = 0;
    try {
      for (let scan = 0; scan < 3; scan++) {
        pages = tokens = 0;
        const { work } = await sidebar();
        assert.equal(work.length, n);
        for (const w of work) assert.equal(w.dialog, w.id.endsWith('-0') ? 'pending' : w.id.endsWith('-1') ? 'unknown' : undefined);
        history.push(pages);
        auth.push(tokens);
      }
      counts[n] = [history, auth, peak];
      if (n > 6) {
        // A disposable scan must not populate or evict the chat used for delivery.
        const chat = threadSocket(threads[2].id);
        pages = tokens = 0;
        await chat.call(async s => assert.equal(s.log.filter(e => e.method === 'message_added').length, 60));
        assert.deepEqual([pages, tokens], [2, 1]);
        delete threads[3].v;
        const { work } = await sidebar();
        assert.equal(work.find(w => w.id === threads[3].id)?.dialog, 'unknown');
        assert.equal(threadSocket(threads[2].id), chat);
        assert.equal(chat.resumed, true);
      }
    } finally { for (const t of threads) threadSocket(t.id).close(); }
  }
  console.log(JSON.stringify(counts));
}
