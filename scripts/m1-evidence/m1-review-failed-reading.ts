// M1 review control (offline). From a checkout: pnpm exec tsx --test <this file>. Set CUE_ROOT to test another checkout.
// One failed Puck reading, then a successful one. Expect the provisional ask to be revised in place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
const root = path.resolve(process.env.CUE_ROOT ?? '.');
const { cueCatchUp } = await import(path.join(root, 'server/cue-producer.ts'));
const { CueService } = await import(path.join(root, 'server/cue-service.ts'));
const { CueStore } = await import(path.join(root, 'server/cue-store.ts'));

test('a provisional ask is revised by the next successful reading after one failed reading', async t => {
  fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
  const dir = fs.mkdtempSync('.amp/in/orb-backup/repro-');
  const scope = { ownerId: 'user_test', kind: 'personal' as const, helperId: 'cue-test-helper', base: '/' };
  const text = 'Please pick a cover color';
  const content = [{ type: 'text', text }];
  const service = new CueService(new CueStore(dir, scope), { check() {}, source: async () => JSON.stringify(content), visit: async () => false });
  t.after(() => { service.close(); fs.rmSync(dir, { recursive: true }); });
  let state: any = null;
  let calls = 0;
  let fail = true;
  const run = () => cueCatchUp(service, {
    gapMs: 0,
    state: { read: () => structuredClone(state), write: (v: any) => { state = structuredClone(v); } },
    work: async () => [{ thread: 'T-cover', project: null, title: 'Cover', signal: 'M-cover', updatedAt: new Date().toISOString(), asking: text }],
    report: async () => ({ message: 'M-cover', text, content }),
    interpret: async () => {
      calls++;
      if (fail) throw Object.assign(new Error("Amp didn't answer just now."), { status: 502 });
      return JSON.stringify({ asks: [{ report: 1, subject: 'Cover', question: 'Cover color: teal or gold?', summary: 'No deadline', blocking: null, dueAt: null }] });
    },
  });
  await assert.rejects(run(), /Amp didn't answer just now/);
  assert.equal(calls, 1);
  let read = await service.read();
  assert.equal(read.provisional.length, 1, 'provisional after the failed reading');
  const original = read.provisional[0];
  fail = false;
  state.lastReadAt = 0; // past any gap
  await run();
  await run();
  read = await service.read();
  assert.deepEqual(read.record.asks.map((ask: { id: string }) => ask.id), [original]);
  assert.equal(calls, 2, 'the successful reading should read the provisional ask again');
  assert.deepEqual(read.provisional, [], 'the ask should no longer be provisional');
  assert.equal(read.record.asks[0].question, 'Cover color: teal or gold?');
});
