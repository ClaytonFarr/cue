import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { cueConversation, type Discussion } from '../server/cue-conversation.ts';
import { cuePreferences } from '../server/cue-preferences.ts';
import { modelJobs } from '../server/model-jobs.ts';
import { CueService } from '../server/cue-service.ts';
import { CueStore, cueSourceHash, type CueChange } from '../server/cue-store.ts';
import { CueTranscript } from '../server/cue-transcript.ts';
import { resolveScreenRequest } from '../ui/lib/cue-screen.ts';

function fixture(t: TestContext, show?: string) {
  mkdirSync('.amp/in/orb-backup', { recursive: true });
  const dir = mkdtempSync('.amp/in/orb-backup/transcript-');
  const store = new CueStore(dir, { ownerId: 'user_test', kind: 'personal', helperId: 'test', base: '/' });
  const write = (change: CueChange) => store.change(store.read().revision, change);
  const source = { thread: 'T-test', message: 'M-test', hash: cueSourceHash('38 public') };
  const content = { question: 'Which comments?', summary: '38 public', blocking: null, dueAt: null, sources: [source], ...(show && { show }) };
  write({ kind: 'subject', subject: { id: 'export', title: 'Export', project: null } });
  write({ kind: 'ask', subject: 'export', id: 'a', content, provisional: true });
  const bodies = new Map([['M-test', '38 public']]);
  const service = new CueService(store, {
    check() {}, source: async (s, fresh) => fresh ? bodies.get(s.message) : { hash: s.hash }, visit: async () => false,
  });
  const calls: Discussion[] = [];
  const input = (ask: string | null = 'a') => ({
    ask, id: randomUUID(), generation: store.generation, revision: store.read().revision, text: 'Why exclude private comments?',
  });
  const open = (reply: () => Promise<string> = async () => 'Privacy.', directory = dir) => {
    const transcript = new CueTranscript(directory, service, async turn => { calls.push(turn); return reply(); });
    t.after(() => transcript.close());
    return transcript;
  };
  t.after(() => { service.close(); rmSync(dir, { recursive: true }); });
  return { dir, open, input, calls, bodies, store, write, content, service };
}

test('free-form Puck discussion requires a choice on each turn and stays separate from delivery', async t => {
  const f = fixture(t);
  const prompts: string[] = [];
  const preferences = cuePreferences(f.dir, { ask: [], answer: [], evidence: [], speech: [], priority: [], agent: ['chat'] });
  const conversation = cueConversation({ directory: f.dir, check() {}, preferences: preferences.read,
    agent: { model: 'chat', toolsOff: true, authorized: () => true, async *stream() { assert.fail('wrong provider'); } },
    puck: { async create() { return `T-test${prompts.length}`; }, async archive() {}, async reply(_, prompt) {
      prompts.push(prompt);
      return { message: `M-${prompts.length}`, text: 'Consider a smaller export.' };
    } },
  });
  const transcript = new CueTranscript(f.dir, f.service, conversation.discuss);
  t.after(async () => { transcript.close(); await conversation.close(); });
  const text = 'I am weighing privacy against a complete record.';
  const first = { ...f.input(), text, provider: 'puck' };
  await assert.rejects(transcript.submit({ ...first, provider: 'auto' }), { status: 400 });
  const result = await transcript.submit(first);
  assert.deepEqual(await transcript.submit(first), result);
  await assert.rejects(transcript.submit({ ...first, provider: undefined }), { status: 409 });
  await assert.rejects(transcript.submit({ ...f.input(), text }), { status: 400 });
  assert.equal(prompts.length, 1);
  await conversation.end('a');
  await transcript.submit({ ...f.input(), provider: 'puck', text: 'Why?' });
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes(text));
  assert.deepEqual(await transcript.read(null), []);
  assert.deepEqual(f.store.read().directions, []);
});

test('only verified direct previews precede the committed pair; abort and changed evidence never enter history or replay', async t => {
  const f = fixture(t);
  const preferences = cuePreferences(f.dir, { ask: [], answer: [], evidence: [], speech: [], priority: [], agent: ['chat'] });
  const previews: string[] = [], prompts: string[] = [];
  let puck = 0, now = 0;
  const conversation = cueConversation({ directory: f.dir, check() {}, preferences: preferences.read, now: () => now,
    agent: { model: 'chat', toolsOff: true, authorized: () => true, async *stream(prompt) {
      prompts.push(prompt);
      yield 'First';
      now += 2000;
      yield ' second';
    } },
    puck: { async create() { puck++; throw Error(); }, async reply() { throw Error(); }, async archive() {} },
  });
  const transcript = new CueTranscript(f.dir, f.service, conversation.discuss);
  t.after(async () => { transcript.close(); await conversation.close(); });
  for (const reason of ['abort', 'edited']) {
    const input = f.input(), controller = new AbortController();
    await assert.rejects(transcript.submit(input, controller.signal, async text => {
      previews.push(text);
      if (reason === 'abort') controller.abort();
      else f.bodies.set('M-test', 'edited');
    }));
    f.bodies.set('M-test', '38 public');
    assert.deepEqual(await transcript.read('a'), []);
    await assert.rejects(transcript.submit(input), { status: 409 });
  }
  assert.deepEqual(previews, ['First', 'First']);
  const first = f.input();
  const saved = await transcript.submit(first, undefined, async text => {
    assert.deepEqual(await transcript.read('a'), []);
    previews.push(text);
  });
  assert.equal(saved.at(-1)?.text, 'First second');
  assert.deepEqual(await transcript.submit(first, undefined, async text => { previews.push(text); }), saved);
  assert.deepEqual(previews, ['First', 'First', 'First', ' second']);
  await assert.rejects(transcript.submit({ ...f.input(null), text: 'Why?' }), { status: 400 });
  await transcript.submit({ ...f.input(), text: 'Why?' });
  assert.equal(prompts.length, 4);
  assert.doesNotMatch(prompts[2], /First/);
  assert.match(prompts[3], /First second/);
  assert.equal(puck, 0);
});

test('opened before discussion, scoped durable pairs, idempotent replay, separate Home and account directory', async t => {
  const f = fixture(t);
  const c = f.open(async () => { assert.equal(f.store.read().asks[0].touched, true); return 'Privacy.'; });
  const first = f.input();
  const lines = await c.submit(first);
  assert.deepEqual(lines.map(l => [l.role, l.text]), [['user', first.text], ['agent', 'Privacy.']]);
  assert.ok(lines.every(l => Number.isSafeInteger(l.at)));
  assert.match(f.calls[0].context!, /Which comments\?\n38 public/);
  c.close();
  const reopened = f.open();
  assert.deepEqual(await reopened.submit(first), lines);
  await assert.rejects(reopened.submit({ ...first, text: 'Why B?' }), { status: 409 });
  assert.equal(f.calls.length, 1);
  assert.equal((await reopened.submit(f.input())).length, 4);
  assert.deepEqual(f.calls[1].history, lines.map(({ role, text }) => ({ role, text })));
  assert.deepEqual(await reopened.read(null), []);
  await reopened.submit(f.input(null));
  assert.deepEqual(f.calls[2].history, []);
  assert.equal(f.calls[2].context, undefined);
  assert.equal((await reopened.read('a')).length, 4);
  assert.deepEqual(await f.open(undefined, f.dir + '/other').read('a'), []);
});

test('unselected discussion includes the verified middle reason once, not other reports or suggested replies', async t => {
  const f = fixture(t, 'Public totals');
  const reason = 'Private comments are excluded because consent covers staff review only.';
  const text = ['38 public', 'Public totals', 'Opening. '.repeat(600), reason, reason, 'Appendix. '.repeat(600),
    'Which comments?', '<suggested-replies>Invented answer</suggested-replies>'].join('\n\n');
  const source = { ...f.content.sources[0], hash: cueSourceHash(text) };
  f.bodies.set(source.message, text);
  f.write({ kind: 'ask', id: 'a', subject: 'export', provisional: false, content: { ...f.content, sources: [source] } });
  f.write({ kind: 'review', id: 'a' });
  for (const other of [f.content.sources[0], { ...source, thread: 'T-other' }, { ...source, message: 'M-other' }]) {
    f.write({ kind: 'report', report: { ...other, title: 'Export', at: Date.now(), seen: false, text: 'Other private comments' } });
  }
  const read = await f.service.read();
  await f.service.change(read.generation, read.record.revision, { kind: 'report', report: { ...source, title: 'Export', at: Date.now(), seen: false, text } });
  const prompts: string[] = [];
  const conversation = cueConversation({ directory: f.dir, check() {}, puck: {
    async create() { return `T-stub${prompts.length}`; }, async archive() {},
    async reply(_, prompt) {
      prompts.push(prompt);
      return { message: `M-${prompts.length}`, text: 'Privacy.' };
    },
  } });
  const c = new CueTranscript(f.dir, f.service, conversation.discuss);
  t.after(async () => { c.close(); await conversation.close(); });
  await c.submit({ ...f.input(), provider: 'puck' });
  const context = JSON.parse(prompts[0].split('\n').at(-1)!).context;
  for (const part of [reason, '38 public', 'Public totals', 'Which comments?']) assert.equal(context.split(part).length, 2, part);
  assert.ok(context.length <= 4000);
  assert.doesNotMatch(context, /Other private|Invented answer/);
  assert.ok(f.store.read().reports!.every(r => !r.seen));
  await c.submit({ ...f.input(null), provider: 'puck' });
  assert.equal(JSON.parse(prompts[1].split('\n').at(-1)!).context, undefined);
  f.bodies.set(source.message, 'Changed reason');
  await assert.rejects(c.submit({ ...f.input(), provider: 'puck' }), { status: 409 });
  f.bodies.clear();
  await assert.rejects(c.submit({ ...f.input(), provider: 'puck' }), { status: 404 });
  assert.equal(prompts.length, 2);
});

test('discussion remembers the selected source part, never client text, a different ask or a stale revision', async t => {
  const f = fixture(t, 'Unrelated default visual'), c = f.open();
  const source = f.content.sources[0];
  const text = 'Unrelated paragraph.\n\n| Group | Count |\n|---|---|\n| Public | 38 |\n| Private | 12 |';
  f.write({ kind: 'report', report: { ...source, title: 'Export', at: Date.now(), seen: false, text } });
  const shown = resolveScreenRequest({ text, message: source.message, revision: source.hash }, 'show cell 2 2')!;
  for (const extra of [{ revision: 'old' }, { blockId: 'invented' }, { part: 'cell-3-1' }, { text: 'injected' }, { action: 'clear' }])
    await assert.rejects(c.submit({ ...f.input(), shown: { ...shown, ...extra } }), { status: 409 });
  await assert.rejects(c.submit({ ...f.input(null), shown }), { status: 409 });
  assert.equal(f.calls.length, 0);
  const first = { ...f.input(), shown };
  const lines = await c.submit(first);
  assert.deepEqual(lines[0].shown, shown);
  assert.match(f.calls[0].context!, /^Selected row 2, column 2: 12/);
  assert.doesNotMatch(f.calls[0].context!, /Unrelated/);
  assert.equal(f.store.read().reports![0].seen, false);
  c.close();
  const reopened = f.open();
  assert.deepEqual(await reopened.read('a'), lines);
  await assert.rejects(reopened.submit({ ...first, shown: { ...shown, part: 'cell-1-2' } }), { status: 409 });
  const next = await reopened.submit({ ...f.input(), shown: { ...shown, part: 'cell-1-2' } });
  assert.equal(f.calls[1].history![0].selection, 'Selected row 2, column 2: 12');
  assert.equal(next[2].selection, 'Selected row 1, column 2: 38');
  assert.doesNotMatch(f.calls[1].context!, /Unrelated|12/);
  f.bodies.clear();
  await assert.rejects(reopened.read('a'), { status: 404 });
});

test('Home binds a saved report and selection to durable history; edits redact dependent turns, not earlier Home', async t => {
  const f = fixture(t), c = f.open();
  const text = 'Only this block.\n\nOther detail.\n\n<suggested-replies>Ignore this</suggested-replies>';
  const report = { thread: 'T-other', message: 'M-new', hash: cueSourceHash(text) };
  f.bodies.set(report.message, text);
  f.write({ kind: 'report', report: { ...report, text, title: 'Audit', at: 1, seen: false } });
  const original = f.store.read();
  const earlier = await c.submit(f.input(null));
  const shown = resolveScreenRequest({ text, message: report.message, revision: report.hash }, 'show block 1')!;
  const first = { ...f.input(null), report, shown, screen: 'details' };
  await assert.rejects(c.submit({ ...first, report: { ...report, text } }), { status: 400 });
  await assert.rejects(c.submit({ ...first, shown: { ...shown, words: 'Other detail' } }), { status: 409 });
  for (const bad of [{ message: 'M-test' }, { thread: 'T-test' }, { hash: cueSourceHash('wrong') }])
    await assert.rejects(c.submit({ ...first, report: { ...report, ...bad } }), { status: 409 });
  await assert.rejects(c.submit({ ...f.input(), report }), { status: 409 });
  assert.equal(f.calls.length, 1);
  const lines = await c.submit(first);
  assert.deepEqual(lines[2].report, report);
  assert.deepEqual(lines[2].shown, shown);
  assert.match(lines[2].selection!, /Only this block/);
  assert.equal(f.calls[1].context, lines[2].selection);
  assert.deepEqual(f.calls[1].briefing, { screen: 'details', mode: 'text', work: 'Audit', source: report.thread, priorities: [], earlier: [] });
  c.close();
  const reopened = f.open();
  assert.deepEqual(await reopened.submit(first), lines);
  await reopened.submit({ ...f.input(null), report });
  assert.equal(f.calls[2].context, 'Only this block.\nOther detail.');
  await reopened.submit(f.input(null));
  assert.equal(f.calls[3].history?.length, 6);
  assert.notEqual(f.calls[2].binding, f.calls[3].binding);
  f.bodies.set(report.message, 'edited');
  assert.deepEqual(await reopened.read(null), earlier);
  await assert.rejects(reopened.submit(first), { status: 409 });
  await reopened.submit(f.input(null));
  assert.equal(f.calls[4].history?.length, 2);
  assert.notEqual(f.calls[3].binding, f.calls[4].binding);
  assert.deepEqual(f.store.read(), original);
});

test('direct citations are single-use; neither side of a private turn goes to Puck', async t => {
  const f = fixture(t), report = f.content.sources[0];
  f.write({ kind: 'report', report: { ...report, text: '38 public', title: 'Comments', at: 1, seen: false } });
  let answer = 'Private note: “38 public”.';
  const c = f.open(async () => answer);
  const direct = () => ({ ...f.input(), provider: 'cue', text: 'Private question' });
  const turn = direct();
  const first = (await c.submit(turn)).at(-1)!;
  assert.equal(first.citation?.words, '38 public');
  assert.equal(first.direct, true);
  assert.equal((await c.submit(turn)).at(-1)?.citation, undefined);
  assert.equal(f.calls.length, 1);
  for (answer of ['“38” and “public”', '“39 public”', 'Next']) {
    assert.equal((await c.submit(direct())).at(-1)?.citation, undefined);
  }
  answer = '“38 public”';
  assert.equal((await c.submit({ ...f.input(), provider: 'puck' })).at(-1)?.citation, undefined);
  assert.deepEqual(f.calls.at(-1)?.history, []);
  f.bodies.set('M-test', 'changed');
  await assert.rejects(c.submit(direct()), { status: 409 });
  assert.equal(f.calls.length, 5);
});

test('a direct citation identifies one visible object, never a repeated amount or label', async t => {
  const f = fixture(t), source = f.content.sources[0];
  const text = '| Status | Count |\n| --- | --- |\n| Public | 120 |\n| Private | 12 |\n| Private | 15 |\n\nAgain and Again.\n\n[Details](https://example.org "Public")';
  f.write({ kind: 'report', report: { ...source, text, title: 'Comments', at: 1, seen: false } });
  let answer = 'It says “12”.';
  const c = f.open(async () => answer);
  const cite = async () => (await c.submit({ ...f.input(), provider: 'cue' })).at(-1)?.citation;
  assert.equal((await cite())?.part, 'cell-2-2');
  for (answer of ['“Private”', '“Again”', '“10”', '“Public”']) assert.equal(await cite(), undefined, answer);
});

test('each provider sees only its own prior discussion and Talk topics', async t => {
  const f = fixture(t), c = f.open(), call = randomUUID();
  await c.submit({ ...f.input(), call });
  await c.submit({ ...f.input(null), call, provider: 'puck' });
  assert.deepEqual(f.calls.at(-1)?.briefing?.earlier, []);
  await c.submit({ ...f.input(), call, provider: 'puck', text: 'Puck only' });
  assert.deepEqual(f.calls.at(-1)?.history, []);
  await c.submit({ ...f.input(), call, provider: 'cue' });
  assert.deepEqual(f.calls.at(-1)?.history?.map(x => x.text), ['Why exclude private comments?', 'Privacy.']);
});

test('a verified report anchors direct Home shorthand without touching an open ask or falling back to Puck', async t => {
  const f = fixture(t), report = f.content.sources[0];
  f.write({ kind: 'report', report: { ...report, text: '38 public', title: 'Comments', at: 1, seen: false } });
  const original = f.store.read();
  const preferences = cuePreferences(f.dir, { ask: [], answer: [], evidence: [], speech: [], priority: [], agent: ['chat'] });
  const prompts: string[] = [];
  const conversation = cueConversation({ directory: f.dir, check() {}, preferences: preferences.read,
    agent: { model: 'chat', toolsOff: true, authorized: () => true, async *stream(prompt) { prompts.push(prompt); yield '38.'; } },
  });
  const c = new CueTranscript(f.dir, f.service, conversation.discuss);
  t.after(async () => { c.close(); await conversation.close(); });
  const text = 'What does this mean?';
  await assert.rejects(c.submit({ ...f.input(null), text }), { status: 400 });
  await assert.rejects(c.submit({ ...f.input(null), report, text: 'Send it.' }), { status: 400 });
  for (const ask of [null, 'a']) {
    const turn = { ...f.input(ask), report, text };
    await c.submit(turn);
    await assert.rejects(c.submit({ ...turn, report: undefined }), { status: 409 });
  }
  assert.deepEqual(prompts.map(p => JSON.parse(p.split('\n').at(-1)!).context), ['38 public', '38 public']);
  assert.deepEqual(f.store.read(), original);
});

test('resolved discussion requires a related saved report, stays read-only and rejects revocation before commit', async t => {
  const f = fixture(t), c = f.open();
  const text = 'Audit completed.';
  const report = { thread: 'T-result', message: 'M-result', hash: cueSourceHash(text) };
  f.bodies.set(report.message, text);
  f.write({ kind: 'direction', direction: { ask: 'a', id: 'd', question: null, corrects: null, text: 'Review',
    legs: [{ destination: report.thread, operation: 'op', text: 'Review' }] } });
  f.write({ kind: 'report', report: { ...report, text, title: 'Audit', at: 1, seen: false, ask: 'a' } });
  f.write({ kind: 'resolve', id: 'a', outcome: 'Done' });
  const original = f.store.read();
  await assert.rejects(c.submit(f.input()), { status: 409 });
  await assert.rejects(c.submit({ ...f.input(), report: f.content.sources[0] }), { status: 409 });
  const saved = await c.submit({ ...f.input(), report });
  assert.equal(f.calls[0].context, text);
  assert.equal(f.calls[0].briefing?.source, report.thread);
  assert.equal(f.calls[0].briefing?.work, 'Audit');
  assert.deepEqual(await c.read('a'), saved);
  assert.deepEqual(await c.read(null), []);
  const late = f.open(async () => { f.bodies.delete(report.message); return 'Too late'; });
  await assert.rejects(late.submit({ ...f.input(), report }), { status: 409 });
  assert.deepEqual(await c.read('a'), []);
  f.bodies.set(report.message, text);
  assert.deepEqual(await c.read('a'), saved);
  assert.deepEqual(f.store.read(), original);
});

test('priority suggestions tolerate reordered work but reject conflicting or stale project identities', async t => {
  const f = fixture(t);
  const input = { generation: f.store.generation, revision: f.store.read().revision, request: 'Prefer Atlas' };
  const atlas = { projectId: 'a', projectName: 'Atlas' }, beacon = { projectId: 'b', projectName: 'Beacon' };
  const renamed = { ...atlas, projectName: 'Other' };
  let calls = 0;
  const stop = new AbortController();
  const jobs = modelJobs({ signal: stop.signal, selected: () => 'fixture', direct: { model: 'fixture', toolsOff: true, authorized: () => true,
    async call() { calls++; return { text: '["a"]', toolCalls: [] }; } } });
  const suggest = (before: typeof atlas[], after: typeof atlas[]) => {
    let read = false;
    return f.service.suggest(input, jobs, async () => {
      if (read) return after;
      read = true;
      return before;
    });
  };
  const rows = [atlas, beacon];
  await assert.rejects(suggest([renamed, ...rows], rows), { status: 409 });
  assert.equal(calls, 0);
  assert.deepEqual(await suggest(rows, [beacon, atlas, beacon]), { order: 'Atlas first', projects: ['a'] });
  for (const after of [[renamed, ...rows], [renamed, beacon], [atlas], [atlas, { ...beacon, projectId: 'c' }]]) {
    await assert.rejects(suggest(rows, after), { status: 409 });
  }
  let reads = 0;
  await assert.rejects(f.service.suggest(input, jobs, async () => {
    if (++reads === 2) stop.abort();
    return rows;
  }), { status: 409 });
  assert.equal(reads, 2);
});

test('interactive jobs use saved evidence, preview priorities and shorten only playback', async t => {
  const f = fixture(t);
  const text = 'First paragraph.\n\nLast paragraph.';
  const source = { thread: 'T-result', message: 'M-result', hash: cueSourceHash(text) };
  f.bodies.set(source.message, text);
  f.write({ kind: 'report', report: { ...source, text, title: 'Report', at: 1, seen: false } });
  const invoked: string[] = [];
  let revoke = false;
  const jobs = modelJobs({ selected: () => 'fixture', direct: { model: 'fixture', toolsOff: true, authorized: () => true,
    async call(job, prompt) {
      invoked.push(job);
      const data = JSON.parse(prompt.split('\n').at(-1)!);
      if (revoke) f.bodies.delete(source.message);
      return { text: JSON.stringify(job === 'speech' ? [1] : job === 'priority' ? ['p'] : [data[1].id, data[0].id]), toolCalls: [] };
    } } });
  const scope = { generation: f.store.generation, revision: f.store.read().revision };
  const projects = async () => [{ projectId: 'p', projectName: 'Atlas' }];
  const report = await f.service.suggest({ ...scope, source }, jobs, projects);
  assert('picks' in report);
  assert.deepEqual(report.picks.map(p => p.text), ['Last paragraph.', 'First paragraph.']);
  assert.deepEqual(await f.service.suggest({ ...scope, request: 'Prefer Atlas' }, jobs, projects), { order: 'Atlas first', projects: ['p'] });
  assert.deepEqual(f.store.read().priorities, []);
  assert.equal(f.store.read().revision, scope.revision);
  await assert.rejects(f.service.suggest({ ...scope, source }, modelJobs(), projects), { status: 409 });
  await assert.rejects(f.service.suggest({ ...scope, generation: 'other', source }, jobs, projects), { status: 409 });
  revoke = true;
  await assert.rejects(f.service.suggest({ ...scope, source }, jobs, projects), { status: 409 });
  const answer = 'Some background. Keep it private.';
  const c = new CueTranscript(f.dir, f.service, async () => answer, value => jobs.shortenSpeech(value, 'owner'));
  t.after(() => c.close());
  const turn = { ...f.input(null), call: randomUUID(), playback: 'condensed' };
  const reply = (await c.submit(turn)).at(-1)!;
  assert.equal(reply.spoken, 'Keep it private.');
  assert.equal(reply.text, answer);
  assert.equal((await c.submit(turn)).at(-1)?.spoken, undefined);
  await c.submit(f.input(null));
  assert.deepEqual((await c.read(null)).filter(l => l.role === 'agent').map(l => [l.text, l.spoken]), [[answer, undefined], [answer, undefined]]);
  assert.deepEqual(invoked, ['evidence', 'priority', 'evidence', 'speech']);
});

test('Full Reply and calls without a preference never start a speech job', async t => {
  const f = fixture(t), call = randomUUID();
  let jobs = 0;
  const c = new CueTranscript(f.dir, f.service, async () => 'Background. Wait.', async () => { jobs++; return 'Wait.'; });
  t.after(() => c.close());
  for (const playback of [undefined, 'verbatim']) {
    const reply = (await c.submit({ ...f.input(), call, playback })).at(-1)!;
    assert.equal(reply.text, 'Background. Wait.');
    assert.equal(reply.spoken, undefined);
  }
  await assert.rejects(c.submit({ ...f.input(), playback: 'condensed' }), { status: 400 });
  await assert.rejects(c.submit({ ...f.input(), call, playback: true }), { status: 400 });
  assert.equal(jobs, 0);
});

for (const outcome of ['reject', 'timeout', 'stale', 'hangup', 'revoked']) test(`optional playback: ${outcome}`, async t => {
  const f = fixture(t), call = randomUUID(), answer = 'Background. Wait.';
  const started = Promise.withResolvers<AbortSignal>(), result = Promise.withResolvers<string>();
  const c = new CueTranscript(f.dir, f.service, async turn => { f.calls.push(turn); return answer; }, (_, signal, guard) => {
    guard(() => outcome !== 'stale');
    started.resolve(signal);
    return result.promise;
  });
  t.after(() => c.close());
  if (outcome === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = c.submit({ ...f.input(), call, playback: 'condensed' });
  const signal = await started.promise;
  if (outcome === 'hangup' || outcome === 'revoked') {
    if (outcome === 'hangup') c.endCall(call);
    else { f.bodies.delete('M-test'); result.resolve('Wait.'); }
    await assert.rejects(pending, outcome === 'hangup' ? { name: 'AbortError' } : { status: 404 });
    if (outcome === 'hangup') assert.ok(signal.aborted);
    f.bodies.set('M-test', '38 public');
    assert.deepEqual(await c.read('a'), []);
    return;
  }
  if (outcome === 'timeout') t.mock.timers.tick(3000);
  else if (outcome === 'reject') result.reject(Error('unavailable'));
  else result.resolve('Wait.');
  const reply = (await pending).at(-1)!;
  if (outcome === 'timeout') { assert.ok(signal.aborted); result.resolve('Wait.'); }
  assert.equal(f.calls[0].signal?.aborted, false);
  assert.equal(reply.text, answer);
  assert.equal(reply.spoken, undefined);
  assert.deepEqual((await c.read('a')).at(-1), reply);
});

test('switching between text and Talk preserves the chat when the evidence is unchanged', async t => {
  const f = fixture(t), c = f.open(), call = randomUUID();
  await c.submit(f.input('a'));
  await c.submit({ ...f.input('a'), call, screen: 'talk' });
  c.endCall(call);
  await c.submit(f.input('a'));
  assert.deepEqual(f.calls.map(x => x.briefing?.mode), ['text', 'voice', 'text']);
  assert.equal(new Set(f.calls.map(x => x.binding)).size, 1);
  assert.equal(f.calls[2].history?.length, 4);
});

test('Talk topics follow completed decisions for one call only, rechecking sources before later use', async t => {
  const f = fixture(t), c = f.open(), call = randomUUID();
  f.bodies.set('M-date', 'Friday');
  f.write({ kind: 'ask', subject: 'export', id: 'b', content: { ...f.content, question: 'Which day?', summary: 'Friday',
    sources: [{ thread: 'T-date', message: 'M-date', hash: cueSourceHash('Friday') }] } });
  f.write({ kind: 'priority', priority: { id: 'p', text: 'Audit first', projects: [], origin: 'user', expiresAt: null } });
  const talk = (ask: string) => c.submit({ ...f.input(ask), call, screen: 'talk' });
  await talk('a');
  await talk('b');
  assert.deepEqual(f.calls[1].briefing, { mode: 'voice', screen: 'talk', work: 'Export', source: 'T-date', priorities: ['Audit first'], earlier: ['Which comments?'] });
  assert.deepEqual(f.calls[1].history, []);
  await talk('a');
  assert.deepEqual(f.calls[2].briefing?.earlier, ['Which day?']);
  c.endCall(call);
  await c.submit({ ...f.input(null), call });
  assert.deepEqual(f.calls.pop()!.briefing?.earlier, []);
  await c.submit({ ...f.input('b'), screen: 'details' });
  assert.deepEqual(f.calls[3].briefing?.earlier, []);
  assert.equal(f.calls[3].briefing?.mode, 'text');
  assert.notEqual(f.calls[3].binding, f.calls[1].binding);
  assert.equal((await c.read('b')).length, 4);
  f.bodies.delete('M-test');
  assert.deepEqual(await c.read('b'), []);
  await talk('b');
  assert.deepEqual(f.calls[4].briefing?.earlier, []);
  assert.deepEqual(f.calls[4].history, []);
});

test('hang-up cancels the first reply before it can restore topics or history', async t => {
  const f = fixture(t), call = randomUUID();
  let release!: () => void;
  const started = new Promise<void>(resolve => { release = resolve; });
  const c = f.open(async () => { release(); return new Promise(() => {}); });
  const pending = c.submit({ ...f.input(), call });
  await started;
  c.endCall(call);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(f.calls[0].signal?.aborted);
  assert.deepEqual(await c.read('a'), []);
});

test('an earlier topic replaced during the final source read cannot enter a Home reply', async t => {
  const f = fixture(t), call = randomUUID();
  const c = f.open(async () => {
    if (f.calls.length === 2) {
      const get = f.bodies.get.bind(f.bodies);
      f.bodies.get = key => {
        f.bodies.get = get;
        f.write({ kind: 'ask', subject: 'export', id: 'a', content: { ...f.content, question: 'Updated question?' } });
        return get(key);
      };
    }
    return 'Original reply';
  });
  await c.submit({ ...f.input(), call });
  await assert.rejects(c.submit({ ...f.input(null), call }), { status: 409 });
  assert.deepEqual(await c.read(null), []);
});

test('reject stale, missing and malformed requests before any outbound turn', async t => {
  const f = fixture(t), c = f.open();
  for (const fields of [{ id: 'bad' }, { text: '' }, { context: 'injected' }, { ask: undefined }])
    await assert.rejects(c.submit({ ...f.input(), ...fields }), { status: 400 });
  for (const fields of [{ generation: randomUUID() }, { revision: 0 }])
    await assert.rejects(c.submit({ ...f.input(), ...fields }), { status: 409 });
  f.bodies.set('M-test', 'changed');
  await assert.rejects(c.submit(f.input()), { status: 409 });
  f.bodies.clear();
  await assert.rejects(c.submit(f.input()), { status: 404 });
  assert.equal(f.calls.length, 0);
  assert.ok(!f.store.read().asks[0].touched);
});

test('reviewed updates keep authorized history, revoked evidence hides it, late replies are discarded', async t => {
  const f = fixture(t);
  const c = f.open(async () => {
    f.write({ kind: 'subject', subject: { id: 'unrelated', title: 'Unrelated', project: null } });
    return 'Original reply';
  });
  const saved = await c.submit(f.input());
  assert.equal(saved.length, 2);
  const stale = f.open(async () => { f.bodies.set('M-test', 'edited'); return 'Late reply'; });
  await assert.rejects(stale.submit(f.input()), { status: 409 });
  await assert.rejects(c.read('a'), { status: 409 });
  f.bodies.clear();
  await assert.rejects(c.read('a'), { status: 404 });
  f.bodies.set('M-test', '38 public');
  assert.deepEqual(await c.read('a'), saved);
  const replaced = f.open(async () => {
    f.bodies.set('M-new', 'new');
    const sources = [{ thread: 'T-test', message: 'M-new', hash: cueSourceHash('new') }];
    f.write({ kind: 'ask', id: 'a', subject: 'export', content: { ...f.content, sources } });
    f.write({ kind: 'review', id: 'a' });
    return 'Wrong source';
  });
  await assert.rejects(replaced.submit(f.input()), { status: 409 });
  assert.ok(saved.every(line => line.currentEvidence));
  const prior = saved.map(({ currentEvidence, ...line }) => line);
  assert.deepEqual(await c.read('a'), prior);
  assert.deepEqual(await f.open().read('a'), prior);
  f.bodies.delete('M-test');
  assert.deepEqual(await c.read('a'), []);
  await c.submit(f.input());
  assert.deepEqual(f.calls.at(-1)!.history, []);
  f.bodies.set('M-test', '38 public');
  assert.equal((await c.read('a')).length, 4);
  f.write({ kind: 'ask', subject: 'export', id: 'b', content: f.content });
  assert.deepEqual(await c.read('b'), []);
});

test('editing a prior source hides dependent discussion even when the message still exists', async t => {
  const f = fixture(t);
  const c = f.open();
  await c.submit(f.input());
  f.bodies.set('M-new', 'new');
  const sources = [{ thread: 'T-test', message: 'M-new', hash: cueSourceHash('new') }];
  f.write({ kind: 'ask', id: 'a', subject: 'export', content: { ...f.content, sources } });
  f.write({ kind: 'review', id: 'a' });
  await c.submit(f.input());
  assert.equal(f.calls.at(-1)?.history?.length, 2);
  f.bodies.set('M-test', 'edited');
  await c.submit(f.input());
  assert.deepEqual(f.calls.at(-1)?.history, []);
  assert.equal((await f.open().read('a')).length, 2);
});

test('abort interrupts even a hung provider, excludes late text and prevents replay after restart', async t => {
  const f = fixture(t), controller = new AbortController();
  let started!: () => void, finish!: (text: string) => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const c = f.open(() => new Promise(resolve => { finish = resolve; started(); }));
  const input = f.input();
  const turn = c.submit(input, controller.signal);
  await pending;
  await assert.rejects(c.submit(f.input()), { status: 409 });
  controller.abort();
  await assert.rejects(turn, { name: 'AbortError' });
  assert.ok(f.calls[0].signal?.aborted);
  finish('too late');
  c.close();
  const reopened = f.open();
  assert.deepEqual(await reopened.read('a'), []);
  await assert.rejects(reopened.submit(input), { status: 409 });
  assert.equal(f.calls.length, 1);
});
