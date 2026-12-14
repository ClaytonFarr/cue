import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { CueService } from '../server/cue-service.ts';
import { CueStore, cueSourceHash, type CueChange } from '../server/cue-store.ts';

test('helper binds and retires chats by evidence, recovers exclusions before first submit and fences auth stop', async t => {
  mkdirSync('.amp/in/orb-backup', { recursive: true });
  const state = mkdtempSync(resolve('.amp/in/orb-backup/discussions-'));
  const store = new CueStore(state, { ownerId: 'user_test', kind: 'personal', helperId: 'test', base: '/' });
  const write = (change: CueChange) => store.change(store.read().revision, change);
  const content = (message: string) => ({ question: 'Which comments?', summary: '38 public', blocking: null, dueAt: null,
    sources: [{ thread: 'T-source', message, hash: cueSourceHash('38 public') }] });
  write({ kind: 'subject', subject: { id: 'export', title: 'Export', project: null } });
  write({ kind: 'ask', subject: 'export', id: 'a', content: content('M-first') });
  let afterReply: { number: number; run(): void } | undefined;
  let revoked = false;
  const service = new CueService(store, { check() {}, source: async source => {
    fixture.onInspect?.();
    if (revoked && source.message === 'M-first') return undefined;
    if (afterReply && fixture.replied === afterReply.number) {
      const { run } = afterReply;
      afterReply = undefined;
      run();
    }
    return '38 public';
  }, visit: async () => false });
  t.after(() => { service.close(); rmSync(state, { recursive: true }); });
  const turn = () => ({ id: randomUUID(), generation: store.generation, revision: store.read().revision, ask: 'a', provider: 'puck', text: 'Why exclude private comments?' });

  // Real transcript, lifecycle and Puck adapter. Replace every account/network boundary at bundle time.
  const outfile = join(state, 'fixture.mjs');
  await build({ entryPoints: ['server/cue-discussion-service.ts'], bundle: true, platform: 'node', format: 'esm', outfile,
    external: ['better-sqlite3'], plugins: [{ name: 'offline', setup(b) {
      b.onLoad({ filter: /\/server\/(account-auth|config|amp\/\w+)\.ts$/ }, () => ({ contents: `
        export const PATHS = {state: ${JSON.stringify(state)}}, BASE = '/', VERIFIED_AUTH = true;
        export const MODE = 'dev', PORTAL_CHECK = false, LOCAL_AUTH = true, ACCOUNT_AUTH = false;
        export const accountUserId = () => { if (!fixture.owner) throw Error('stopped'); return fixture.owner; };
        export const onAccountAuthStop = fn => fixture.stop = fn;
        export const startPuck = async () => 'T-' + ++fixture.created;
        export const privateOrbStart = () => { throw Error('Discussion cannot start work'); };
        export const workerSubmission = () => { throw Error('Discussion cannot accept a worker submission'); };
        export const threadCommands = {archive: async id => fixture.archives.push(id)};
        export const observeThreadEvents = () => { throw Error('Discussion cannot start delivery recovery'); };
        export const threadSocket = id => ({call: fn => { fixture.onOpen?.(); return fn({sendBlocks: blocks => {
          fixture.prompts.push(JSON.parse(blocks[0].text.split('\\n')[1])); fixture.sent.push(id);
        }}); }});
        export const messageId = () => 'M-local';
        export const plainTurn = () => { throw Error('Discussion cannot authorize worker delivery'); };
        export const amp = { messagesPage: async () => {
          if (++fixture.reads === 1) throw Object.assign(Error(), {ampCode:'rate-limit-exceeded'});
          return {messages:[],nextMessageIndex:null};
        }};
        export const puckReply = () => ({message:'M-' + ++fixture.replied, text:'Reply ' + fixture.replied});
      ` }));
      b.onResolve({ filter: /^node:timers\/promises$/ }, () => ({ path: 'wait', namespace: 'offline' }));
      b.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents: 'export async function setTimeout(ms) { fixture.waits.push(ms); }' }));
    } }] });
  const fixture = { owner: 'user_test', created: 0, replied: 0, prompts: [] as { history?: unknown[] }[], archives: [] as string[], sent: [] as string[], stop() {},
    reads: 0, waits: [] as number[],
    onOpen: undefined as (() => void) | undefined, onInspect: undefined as (() => void) | undefined };
  Object.assign(globalThis, { fixture });
  t.after(() => Reflect.deleteProperty(globalThis, 'fixture'));
  const load = (n: number): Promise<typeof import('../server/cue-discussion-service.ts')> => import(`${outfile}?${n}`);
  const first = await load(1);
  const transcript = first.cueDiscussion(service);
  assert.equal(transcript, first.cueDiscussion(service));
  first.bindReading('T-renamed-reading');
  assert.throws(() => first.bindReading('T-renamed-reading'));
  await assert.rejects(transcript.submit({ ...turn(), provider: undefined }), /Choose Discuss with Puck/);
  assert.equal(fixture.created, 0);
  await transcript.submit(turn());
  assert.equal(fixture.reads, 2);
  assert.ok(fixture.waits[1] > fixture.waits[0]);
  assert.deepEqual(fixture.sent, ['T-1']);
  assert.throws(() => first.bindReading('T-1'), 'a reading cannot take over an active discussion');
  const controller = new AbortController();
  afterReply = { number: 2, run: () => controller.abort() };
  await assert.rejects(transcript.submit({ ...turn(), text: 'What is next?' }, controller.signal), { name: 'AbortError' });
  await transcript.submit(turn());
  assert.deepEqual(fixture.sent, ['T-1', 'T-1', 'T-2']);
  assert.deepEqual(fixture.prompts[2].history, [{ role: 'user', text: turn().text }, { role: 'agent', text: 'Reply 1' }]);
  write({ kind: 'ask', subject: 'export', id: 'a', content: content('M-other') });
  write({ kind: 'review', id: 'a' });
  await transcript.submit(turn());
  assert.deepEqual(fixture.sent, ['T-1', 'T-1', 'T-2', 'T-3']);
  assert.equal(fixture.prompts[3].history?.length, 4);
  assert.deepEqual(fixture.archives, ['T-1', 'T-2']);
  afterReply = { number: 5, run() { throw new Error('inspection failed'); } };
  await assert.rejects(transcript.submit(turn()), /inspection failed/);
  await transcript.submit(turn());
  assert.deepEqual(fixture.sent.slice(-2), ['T-3', 'T-4']);
  assert.equal(fixture.prompts[5].history?.length, 6);
  assert.deepEqual(fixture.archives, ['T-1', 'T-2', 'T-3']);
  revoked = true;
  assert.deepEqual(await transcript.read('a'), [], 'dependent replies could quote the now revoked source');
  await transcript.submit(turn());
  assert.equal(fixture.sent.at(-1), 'T-5');
  assert.deepEqual(fixture.prompts.at(-1)?.history, []);
  assert.equal((await transcript.read('a')).length, 2);
  const interrupt = new AbortController();
  fixture.onOpen = () => { fixture.onInspect = () => interrupt.abort(); };
  const sent = fixture.sent.length;
  await assert.rejects(transcript.submit(turn(), interrupt.signal), { name: 'AbortError' });
  assert.equal(fixture.sent.length, sent, 'cancel during post-open verification must prevent append');
  fixture.onInspect = fixture.onOpen = undefined;
  fixture.owner = '';
  fixture.stop();
  await assert.rejects(transcript.read('a'), { name: 'AbortError' });
  assert.throws(() => first.excludedDiscussion('T-1'), /stopped/);
  fixture.owner = 'user_other';
  const other = await load(2);
  assert.equal(other.excludedDiscussion('T-2'), false);
  assert.equal(other.excludedDiscussion('T-renamed-reading'), false);
  fixture.stop();
  fixture.owner = 'user_test';
  const legacy = join(state, 'cue-producer-user_test-readings.json');
  writeFileSync(legacy, JSON.stringify(['T-legacy', 'T-renamed-reading']));
  const restarted = await load(3);
  restarted.discussionStatus();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(existsSync(legacy), false);
  assert.ok(restarted.excludedDiscussion('T-legacy'));
  assert.ok(restarted.excludedDiscussion('T-renamed-reading'));
  assert.equal(restarted.discussionStatus(), 0, 'Home cleans interrupted readings and discussions before the first question');
  assert.ok(restarted.excludedDiscussion('T-1'));
  assert.ok(restarted.excludedDiscussion('T-2'));
  assert.ok(restarted.excludedDiscussion('T-3'));
  assert.ok(restarted.excludedDiscussion('T-4'));
  assert.ok(restarted.excludedDiscussion('T-5'));
  assert.equal(restarted.excludedDiscussion('T-source'), false);
  assert.deepEqual([...fixture.archives].sort(), ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-legacy', 'T-renamed-reading']);
  fixture.onOpen = () => {
    fixture.onInspect = () => {
      fixture.onInspect = undefined;
      write({ kind: 'resolve', id: 'a', outcome: 'Already handled' });
    };
  };
  await assert.rejects(restarted.cueDiscussion(service).submit(turn()), { status: 503 });
  assert.equal(store.read().asks[0].state, 'resolved');
  assert.equal(fixture.sent.length, sent, 'a resolution during source inspection must prevent append');
  assert.equal(fixture.archives.at(-1), 'T-6');
  fixture.stop();
});
