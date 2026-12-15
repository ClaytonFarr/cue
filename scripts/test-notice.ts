import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { CueClock } from '../server/cue-clock.ts';
import { cueCatchUp, type CueWatch } from '../server/cue-producer.ts';
import { cueOpenAsks, CUE_STOP_QUESTION } from '../server/cue-rank.ts';
import { CueService } from '../server/cue-service.ts';
import { CueStore, type CueAsk } from '../server/cue-store.ts';

test('N1: one helper clock follows the visible page, expires abandoned leases and keeps checking without a page', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const times: number[] = [];
  const clock = new CueClock(() => times.push(Date.now()));
  clock.tick();
  const advance = (seconds: number) => t.mock.timers.tick(seconds * 1000);
  advance(299);
  assert.deepEqual(times, [0]);
  advance(1);
  clock.page('Home', 30000);
  advance(20); clock.page('Home', 30000);
  advance(10);
  clock.page('Home', 0);
  for (let i = 0; i < 3; i++) { clock.page('Work', 60000); advance(20); }
  advance(299);
  assert.deepEqual(times, [0, 300000, 330000, 390000]);
  advance(1);
  assert.equal(times.at(-1), 690000);
  clock.stop();
});

for (const action of ['focus', 'open', 'discuss', 'answer']) test(`N2: provisional before interpretation, then ${action}`, async t => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/notice-');
  const scope = { ownerId: 'user_test', kind: 'personal' as const, helperId: 'cue-test-helper', base: '/' };
  const text = 'Please select the paper stock';
  const content = [{ type: 'text', text }];
  const service = new CueService(new CueStore(dir, scope), { check() {}, source: async () => JSON.stringify(content), visit: async () => false });
  t.after(() => { service.close(); fs.rmSync(dir, { recursive: true }); });
  // Include a delayed flag on a turn already read as progress, as well as completely new turns.
  const prior: Record<string, string> = action === 'focus' ? { 'T-paper': 'M-paper' } : {};
  let state: CueWatch | null = { cursor: { ...prior }, seen: { ...prior }, failures: 0, lastReadAt: Date.now() };
  const run = (gapMs: number) => cueCatchUp(service, {
    gapMs, state: { read: () => structuredClone(state), write: v => { state = structuredClone(v); } },
    work: async () => [{ thread: 'T-paper', project: null, title: 'Paper', signal: 'M-paper', updatedAt: new Date().toISOString(), asking: text }],
    report: async () => ({ message: 'M-paper', text, content, relay: true }),
    interpret: async () => {
      assert.equal(gapMs, 0);
      const { generation, record, provisional } = await service.read();
      const [ask] = record.asks;
      assert.deepEqual(provisional, [ask.id]);
      assert.equal(ask.question, text);
      if (action === 'open') service.opened(ask.id);
      if (action === 'discuss') await service.change(generation, record.revision, { kind: 'visit', id: 'v-paper', subject: ask.subject });
      if (action === 'answer') await service.change(generation, record.revision, { kind: 'direction', direction: { id: 'd-paper', ask: ask.id, text: 'Matte', question: text, corrects: null, legs: [{ operation: 'op-paper', destination: 'T-paper', text: 'Matte' }] } });
      return JSON.stringify({ asks: [{ report: 1, subject: 'Paper', question: 'Which paper?', summary: 'Matte or gloss', blocking: null, dueAt: null }] });
    },
  });
  await run(300000);
  const first = (await service.read()).record.asks[0];
  assert.equal(first.question, text);
  await run(0);
  await run(0);
  const { record, provisional } = await service.read();
  assert.deepEqual(provisional, []);
  assert.deepEqual(record.asks.map(a => a.id), [first.id]);
  assert.equal(record.asks[0].question, action === 'focus' ? 'Which paper?' : text);
  assert.equal(record.asks[0].summary, 'Matte or gloss');
  assert.equal(record.asks[0].pending, null);
});

test('N2: a failed batch retries both provisional asks in place after backoff, preserving only opened wording', async t => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/notice-');
  const scope = { ownerId: 'user_test', kind: 'personal' as const, helperId: 'cue-test-helper', base: '/' };
  const content = (thread: string) => [{ type: 'text', text: `Please choose ${thread}` }];
  const service = new CueService(new CueStore(dir, scope), { check() {}, source: async s => JSON.stringify(content(s.thread)), visit: async () => false });
  t.after(() => { service.close(); fs.rmSync(dir, { recursive: true }); });
  let state: CueWatch | null = null, calls = 0, now = Date.now();
  const work = ['T-cover', 'T-paper'].map(thread => ({ thread, project: null, title: thread, signal: `M-${thread}`, updatedAt: new Date(now).toISOString(), asking: content(thread)[0].text }));
  const run = () => cueCatchUp(service, {
    now: () => now, gapMs: 1000, work: async () => work,
    state: { read: () => structuredClone(state), write: v => { state = structuredClone(v); } },
    report: async thread => ({ message: `M-${thread}`, text: content(thread)[0].text, content: content(thread) }),
    interpret: async () => {
      if (++calls === 1) throw new Error('reading unavailable');
      return JSON.stringify({ asks: work.map((w, i) => ({ report: i + 1, subject: w.title, question: `Which ${w.title}?`, summary: `Details ${i}`, blocking: null, dueAt: null })) });
    },
  });
  await assert.rejects(run(), /reading unavailable/);
  const first = await service.read();
  const ids = first.record.asks.map(a => a.id);
  assert.equal(ids.length, 2);
  assert.deepEqual(first.provisional.sort(), [...ids].sort());
  service.opened(ids[0]);
  now += 1999;
  assert.equal((await run()).failures, 1);
  assert.equal(calls, 1);
  now++;
  assert.equal((await run()).read, 2);
  now += 3000;
  assert.equal((await run()).read, 0);
  assert.equal(calls, 2);
  const { record, provisional } = await service.read();
  assert.deepEqual(provisional, []);
  assert.deepEqual(record.asks.map(a => a.id), ids);
  assert.deepEqual(record.asks.map(a => a.question), ['Please choose T-cover', 'Which T-paper?']);
  assert.deepEqual(record.asks.map(a => a.summary), ['Details 0', 'Details 1']);
  assert(record.asks.every(a => !a.pending));
});

test('R: priority cannot cross bands, including exactly day three, stops and unequal waits', () => {
  const ask = (id: string, openedAt: number, fields: Partial<CueAsk> = {}): CueAsk => ({ id, subject: 'other', openedAt, updatedAt: openedAt, state: 'open', sources: [], summary: '', question: id, blocking: null, dueAt: null, outcome: null, returnAt: null, pending: null, ...fields });
  const asks = [ask('later', 2, { dueAt: 259200101 }), ask('old', 1), ask('priority', 99, { subject: 'a' }),
    ask('blocked', 7, { blocking: 'Print' }), ask('stop', 5, { question: CUE_STOP_QUESTION }), ask('boundary', 6, { dueAt: 259200100 }),
    ask('priority-new', 98, { blocking: 'Ship', subject: 'a' }), ask('priority-old', 42, { blocking: 'Mail', subject: 'a' })];
  const record = { asks, subjects: [{ id: 'a', project: { id: 'p', name: 'Paper' } }], priorities: [{ id: 'p1', origin: 'user' as const, projects: ['p'], text: 'Paper first', expiresAt: null, retiredAt: null }] };
  assert.deepEqual(cueOpenAsks(record, 100).map(a => a.id), ['priority-old', 'priority-new', 'stop', 'boundary', 'blocked', 'priority', 'old', 'later']);
});
