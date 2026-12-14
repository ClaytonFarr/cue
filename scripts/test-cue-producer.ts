/** Cue's ask producer (Amp's flag first, then a Puck reading) on the real store and service; reports and Puck's reply are fakes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { CueStore, cueOpenAsks } from '../server/cue-store.ts';
import { amp } from '../server/amp/internal.ts';
import { cueReply, lastReply, ownerDialog, ownerPrompted, puckReply } from '../server/amp/history.ts';
import { CueService } from '../server/cue-service.ts';
import { ambiguousAnswer } from '../server/cue-options.ts';
import { cueDialogReports, cueDialogSource, cueDialogs, discoverDialogs, type Item } from '../server/sidebar.ts';
import { cueBlocks, cueCatchUp, cueClosingQuestion, cueHeard, CUE_SAID_CHARS, cueProduce, cueProducerPrompt, cueSettle, cueStale, type CueWorkNow, CUE_GAP_MS, CUE_READ_CHARS, CUE_REPORT_CHARS, type CueReport, type CueWatch, type CueWork } from '../server/cue-producer.ts';

const scope = { ownerId: 'user_testA', kind: 'personal' as const, helperId: 'cue-producer-test', base: '/' };
test('temporary Puck sessions wait through tool text and bind the final answer to the exact prompt', () => {
  const prompt = { role: 'user', messageId: 'M-prompt', meta: { fromUserID: scope.ownerId }, content: [{ type: 'text', text: 'Why?' }] };
  const answer = { role: 'assistant', messageId: 'M-end', state: { type: 'complete' }, content: [{ type: 'text', text: 'Final' }] };
  const tool = { ...answer, messageId: 'M-tool', content: [{ type: 'text', text: 'Checking' }, { type: 'tool_use' }] };
  const result = { role: 'user', messageId: 'M-result', content: [{ type: 'tool_result' }] };
  const read = (...turn: unknown[]) => puckReply([prompt, ...turn], 'M-prompt', scope.ownerId);
  assert.equal(read(tool), undefined);
  assert.equal(read(tool, result), undefined);
  assert.equal(read(tool, result, answer)?.text, 'Final');
  assert.equal(read({ ...prompt, messageId: 'M-other' }, answer), undefined);
  assert.equal(puckReply([prompt, answer], 'M-next', scope.ownerId), undefined);
  assert.equal(puckReply([prompt, answer], 'M-prompt', 'user_someone'), undefined);
  const echoed = { ...prompt, protocolMessageID: 'M-local', messageId: 42, meta: { sentAt: 123 } };
  const discussion = (message: unknown) => puckReply([message, answer], 'M-local', scope.ownerId, 'Why?');
  assert.equal(discussion(echoed)?.text, 'Final');
  assert.equal(puckReply([echoed, answer], 'M-local', scope.ownerId), undefined);
  assert.equal(ownerPrompted(scope.ownerId, [echoed, answer], 'M-end'), false);
  assert.equal(discussion({ ...echoed, protocolMessageID: 'M-other' }), undefined);
  assert.equal(discussion({ ...echoed, content: [{ type: 'text', text: 'Changed' }] }), undefined);
  assert.equal(discussion({ ...echoed, content: [...echoed.content, ...echoed.content] }), undefined);
  for (const meta of [{ fromUserID: 'user_other' }, { fromAutomation: true }, { fromToolUseID: 'tool' }])
    assert.equal(discussion({ ...echoed, meta }), undefined);
});

const report = (thread: string, message: string, text: string): CueReport =>
  ({ thread, title: `Thread ${thread}`, project: { id: 'p1', name: 'Product' }, message, content: [{ type: 'text', text }], text });

function setup(reports: CueReport[]) {
  const live = new Map(reports.map(r => [`${r.thread}/${r.message}`, JSON.stringify(r.content)]));
  const directory = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-producer-test-'));
  const open = () => new CueService(new CueStore(directory, scope), {
    check: () => {}, source: async s => live.get(`${s.thread}/${s.message}`), visit: async () => false,
  });
  let saved: Record<string, string> = {};
  const prompts: string[] = [];
  let reply = '{"asks":[]}';
  const ports = {
    reports: async () => reports,
    interpret: async (p: string) => { prompts.push(p); return reply; },
    cursor: { read: () => ({ ...saved }), write: (n: Record<string, string>) => { saved = n; } },
  };
  return { service: open(), open, ports, prompts, live, reply: () => reply, cursor: () => saved, answer: (v: unknown) => { reply = typeof v === 'string' ? v : JSON.stringify(v); } };
}
const ask = (n: number, extra: Record<string, unknown> = {}) => ({ report: n, subject: 'Annual Pricing', question: 'Change checkout before the launch?', summary: 'Checkout charges $249; the draft says $290.', blocking: 'Launch verification', dueAt: null, ...extra });

test('a grounded ask is saved with its exact source, and a progress report adds nothing', async () => {
  const t = setup([report('T-a', 'M-a1', 'Due 2026-12-09. Change the price?'), report('T-b', 'M-b1', 'Tests pass; done.')]);
  t.answer({ asks: [ask(1, { dueAt: '2026-12-09' })] });
  const r = await cueProduce(t.service, t.ports);
  assert.equal(r.read, 2);
  const rec = (await t.service.read()).record;
  assert.equal(rec.asks.length, 1);
  assert.deepEqual(rec.asks[0].sources.map(s => [s.thread, s.message]), [['T-a', 'M-a1']]);
  assert.equal(rec.asks[0].dueAt, Date.parse('2026-12-09T23:59:59Z'));
  assert.equal(rec.subjects[0].project?.name, 'Product');
  assert.deepEqual(t.cursor(), Object.fromEntries(rec.reports!.map(r => [r.thread, `${r.message}:${r.hash}`])));
  assert.deepEqual(rec.reports?.map(r => r.seen), [false, false]);
  assert.match(t.prompts[0], /Do not run tools, change anything, or message any thread/);
});

test('reports already read are not sent to Puck again', async () => {
  const t = setup([report('T-a', 'M-a1', 'Question?')]);
  t.answer({ asks: [] });
  await cueProduce(t.service, t.ports);
  const again = await cueProduce(t.service, t.ports);
  assert.equal(again.read, 0);
  assert.equal(t.prompts.length, 1);
});

test('a due date the report does not state is dropped, so age never makes an ask pressing', async () => {
  const t = setup([report('T-a', 'M-a1', 'Question with no date?')]);
  t.answer({ asks: [ask(1, { dueAt: '2026-12-08' })] });
  await cueProduce(t.service, t.ports);
  assert.equal((await t.service.read()).record.asks[0].dueAt, null);
});

for (const [name, reply] of [
  ['an invented report number', { asks: [ask(3)] }],
  ['a repeated identical ask for one report', { asks: [ask(1), ask(1)] }],
  ['an unexpected field', { asks: [ask(1, { owner: 'user_x' })] }],
  ['a missing question', { asks: [ask(1, { question: ' ' })] }],
  ['text that is not JSON', 'I think there is one ask.'],
] as const) {
  test(`${name} is refused without writing asks or losing the report`, async () => {
    const t = setup([report('T-a', 'M-a1', 'Question?')]);
    t.answer(reply);
    await assert.rejects(cueProduce(t.service, t.ports), (e: any) => e.status === 502);
    const rec = (await t.service.read()).record;
    assert.deepEqual(rec.asks, []);
    assert.deepEqual(rec.reports?.map(r => [r.text, r.seen]), [['Question?', false]]);
    assert.deepEqual(t.cursor(), {});
  });
}

test('a different decision in the same thread leaves the first question intact', async () => {
  const reports = [report('T-a', 'M-a1', 'First question?')];
  const t = setup(reports);
  t.answer({ asks: [ask(1)] });
  await cueProduce(t.service, t.ports);
  reports[0] = report('T-a', 'M-a2', 'Billing found tax is excluded. Verify tax first?');
  t.live.set('T-a/M-a2', JSON.stringify(reports[0].content));
  t.answer({ asks: [ask(1, { question: 'Verify tax before changing the price?' })] });
  const r = await cueProduce(t.service, t.ports);
  assert.equal(r.asks[0].revision, false);
  assert.match(t.prompts[1], /<already-open-ask>Change checkout before the launch\?<\/already-open-ask>/);
  const rec = (await t.service.read()).record;
  assert.equal(rec.asks.length, 2);
  assert.equal(rec.asks[0].question, 'Change checkout before the launch?');
  assert.equal(rec.asks[0].pending, null);
  assert.equal(rec.asks[1].question, 'Verify tax before changing the price?');
});

test('a report that changed after it was read is skipped and read again next time', async () => {
  const t = setup([report('T-a', 'M-a1', 'Question?')]);
  t.live.set('T-a/M-a1', 'edited since');
  t.answer({ asks: [ask(1)] });
  const r = await cueProduce(t.service, t.ports);
  assert.equal(r.skipped.length, 1);
  assert.equal((await t.service.read()).record.asks.length, 0);
  assert.deepEqual(t.cursor(), {});
});

const DAY = 86_400_000, NOW = Date.parse('2026-12-07T12:00:00Z');
function watcher(threads: { id: string; daysAgo: number; text: string }[]) {
  const t = setup([]);
  const msg = new Map(threads.map(w => [w.id, `M-${w.id}-1`]));
  const text = new Map(threads.map(w => [w.id, w.text]));
  let saved: CueWatch | null = null, clock = NOW, puck = 0, reportCalls = 0;
  const sync = () => { for (const [id, m] of msg) t.live.set(`${id}/${m}`, JSON.stringify([{ type: 'text', text: text.get(id) }])); };
  sync();
  const asking = new Map<string, string | null>();
  const work = (): CueWork[] => threads.map(w => ({ thread: w.id, title: w.id, project: null, signal: msg.get(w.id)!, updatedAt: new Date(NOW - w.daysAgo * DAY).toISOString(), asking: asking.get(w.id) ?? null }));
  const ports = {
    work: async () => work(),
    report: async (id: string) => { reportCalls++; return { message: msg.get(id)!, content: [{ type: 'text', text: text.get(id) }], text: text.get(id)! }; },
    interpret: async (p: string) => { puck++; t.prompts.push(p); return t.reply(); },
    state: { read: () => structuredClone(saved), write: (s: CueWatch) => { saved = structuredClone(s); } },
    now: () => clock,
  };
  let replyText = '{"asks":[]}';
  (t as any).reply = () => replyText;
  return { ...t, ports, run: () => cueCatchUp(t.service, ports), puck: () => puck, reports: () => reportCalls,
    flag: (id: string, status: string | null) => { asking.set(id, status); },
    later: (ms: number) => { clock += ms; }, answer: (v: unknown) => { replyText = typeof v === 'string' ? v : JSON.stringify(v); },
    finish: (id: string, n: string, body: string) => { msg.set(id, `M-${id}-${n}`); text.set(id, body); sync(); } };
}

test('resumed owned chats hand off distinct pending requests without reading a report, calling a model or sending', async () => {
  const event = (name: string, data: unknown) => ({ method: 'plugin_message', params: { message: { event: `plugin.ui.${name}`, data } } });
  const request = (requestId: string) => ({ requestId, status: 'pending', method: 'ui.select', params: { options: { title: 'Which version?', options: ['A', 'B'], requireHuman: true } } });
  const socket = { threadId: 'T-a', resumed: true, log: [event('snapshot', { requests: [request('one'), request(' ')] }), event('request_added', { request: request('two') })] };
  const item = { id: 'T-a', title: 'Release', kind: 'chat', model: 'smart', state: 'running', ownerId: scope.ownerId, standalone: true } as Item;
  const dialogs = async () => cueDialogReports([item], scope.ownerId, () => socket);
  assert.deepEqual(cueDialogReports([{ ...item, standalone: false }], scope.ownerId, () => assert.fail('unknown relationship')), []);
  assert.deepEqual(cueDialogReports([item], 'other', () => assert.fail('wrong owner')), []);
  assert.deepEqual(cueDialogReports([{ ...item, startedBy: 'T-parent' }], scope.ownerId, () => assert.fail('child')), []);
  socket.resumed = false;
  assert.deepEqual(await dialogs(), []);
  socket.resumed = true;
  const directory = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/cue-dialog-test-'));
  const open = () => new CueService(new CueStore(directory, scope), {
    check: () => {}, source: async (s, fresh) => cueDialogSource(socket, s, fresh), visit: async () => false,
  });
  let service = open();
  const w = watcher([]);
  const run = () => cueCatchUp(service, { ...w.ports, dialogs, statusOnly: true,
    look: async () => new Map([[item.id, { gone: false, answeredAt: null, latest: null, closedDialogs: cueDialogs(socket).closedDialogs }]]) });
  assert.equal((await run()).asks.length, 2);
  service.close();
  service = open();
  assert.equal((await run()).asks.length, 0);
  const { record } = await service.read();
  assert.deepEqual(record.asks.map(a => [a.question, a.provisional, a.sources[0].message, a.sources[0].dialog]),
    [['Which version?', true, '', 'one'], ['Which version?', true, '', 'two']]);
  const first = record.asks[0].sources[0];
  assert.equal(cueDialogSource({ ...socket, threadId: 'T-b' }, first), undefined);
  assert.doesNotMatch(cueProducerPrompt([report(item.id, 'M-next', 'Finished.')], record), /Which version/);
  const changed = request('one');
  changed.params.options.title = 'Which region?';
  socket.log.push(event('request_added', { request: changed }));
  assert.deepEqual((await run()).asks.map(a => a.id), [record.asks[0].id]);
  assert.match((await service.read()).record.asks[0].pending!.summary, /Which region/);
  assert.equal((await run()).asks.length, 0);
  for (const conflict of [
    [event('snapshot', { requests: [changed, changed] })],
    [event('snapshot', { requests: [changed, changed] }), event('snapshot', { requests: [null] })],
    [event('snapshot', { requests: [request('one')] }), event('snapshot', { requests: [null] }), event('request_added', { request: changed })],
    [event('snapshot', { requests: [changed, changed] }), event('snapshot', { requests: [request('two'), request('two')] })],
    [event('snapshot', { requests: [changed] }), event('request_added', { request: changed })],
    [event('request_removed', { requestId: 'one', request: request('two') })],
  ]) {
    socket.log.push(...conflict, event('request_settled', { requestId: 'one' }));
    assert.deepEqual(cueDialogs(socket).closedDialogs, []);
    assert.equal(cueDialogSource(socket, first), undefined);
    await run();
    assert.ok((await service.read()).unavailable.asks.includes(record.asks[0].id));
    socket.log.push(event('snapshot', { requests: [changed, request('two')] }));
    assert.equal((await service.read()).record.asks[0].state, 'open');
  }
  socket.log.push(event('snapshot', { requests: [] }));
  assert.deepEqual(cueDialogs(socket).closedDialogs, []);
  assert.equal(cueDialogSource(socket, first), undefined);
  socket.log.push(event('request_settled', { requestId: 'one' }), event('request_added', { request: request('two') }));
  assert.equal(cueDialogSource(socket, first, true), undefined);
  await run();
  const settled = (await service.read()).record;
  assert.deepEqual(settled.asks.map(a => a.state), ['resolved', 'open']);
  assert.equal(settled.directions.length, 0);
  assert.equal(w.puck() + w.reports(), 0);
  service.close();
  w.service.close();
});

test('first visit reads only the last week, newest first, and marks older work seen without reading it', async () => {
  const w = watcher([{ id: 'T-old', daysAgo: 20, text: 'Old question?' }, { id: 'T-new', daysAgo: 1, text: 'New question?' }]);
  const r = await w.run();
  assert.equal(r.first, true);
  assert.equal(w.puck(), 1);
  assert.match(w.prompts[0], /New question\?/);
  assert.doesNotMatch(w.prompts[0], /Old question\?/);
  const again = await w.run();
  assert.equal(again.read, 0);
  assert.equal(w.puck(), 1, 'nothing changed, so no Puck call');
});

test('the cheap check makes no Puck call and reads no thread until something finishes', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Q?' }]);
  await w.run();
  const before = w.reports();
  w.later(CUE_GAP_MS * 3);
  await w.run();
  assert.equal(w.puck(), 1);
  assert.equal(w.reports(), before, 'unchanged threads are not even fetched');
  w.finish('T-a', '2', 'Billing found tax excluded. Show VAT?');
  w.answer({ asks: [ask(1, { question: 'Show VAT?' })] });
  const r = await w.run();
  assert.equal(w.puck(), 2);
  assert.equal(r.asks.length, 1);
  assert.doesNotMatch(w.prompts[1], /<report n="2"/, 'only the newly finished thread is sent');
});

test('newly finished work within the gap waits and is batched into the next reading', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'A?' }, { id: 'T-b', daysAgo: 1, text: 'B?' }]);
  await w.run();
  w.finish('T-a', '2', 'A done?'); w.later(60_000);
  const waiting = await w.run();
  assert.equal(waiting.waiting, 1);
  assert.equal(w.puck(), 1);
  w.finish('T-b', '2', 'B done?'); w.later(CUE_GAP_MS);
  await w.run();
  assert.equal(w.puck(), 2, 'both finished threads in one reading');
  assert.match(w.prompts[1], /A done[\s\S]*B done|B done[\s\S]*A done/);
});

test('a failed reading backs off instead of calling Puck every few minutes, and nothing is marked seen', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Q?' }]);
  w.answer('not json');
  await assert.rejects(w.run());
  w.later(CUE_GAP_MS + 1);
  // The page keeps saying it couldn't check: a quiet answer during the longer gap is not a success.
  assert.equal((await w.run()).failures, 1);
  assert.equal(w.puck(), 1, 'after one failure the gap is doubled');
  w.later(CUE_GAP_MS);
  w.answer({ asks: [] });
  assert.equal((await w.run()).failures, 0, 'a reading that works clears the failure');
  assert.equal(w.puck(), 2, 'the same thread is read again once the longer gap passes');
});

test('a thread falling off the listing does not archive it or clear its pending reading', async () => {
  const threads = [{ id: 'T-a', daysAgo: 1, text: 'Q?' }];
  const w = watcher(threads);
  w.answer('not json');
  await assert.rejects(w.run());
  assert.equal((await w.run()).failures, 1, 'still failing while the work waits to be read');
  threads.length = 0;
  assert.equal((await w.run()).failures, 1);
  assert.equal(w.puck(), 1);
});

test('a signal change with the same reply (for example a rename) costs no Puck call', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Q?' }]);
  await w.run();
  w.later(CUE_GAP_MS * 2);
  const work = w.ports.work;
  w.ports.work = async () => (await work()).map(x => ({ ...x, signal: 'renamed' }));
  await w.run();
  assert.equal(w.puck(), 1);
});

test('a catch-up reads every new report, in consecutive calls that each stay within the size budget', async () => {
  const long = (n: number) => `${'x'.repeat(CUE_READ_CHARS / 5)}\n\nReport ${n}. Go ahead?`;
  const w = watcher(Array.from({ length: 20 }, (_, i) => ({ id: `T-${i}`, daysAgo: 1, text: long(i) })));
  const r = await w.run();
  assert.equal(r.read, 20, 'nothing waits for a later catch-up');
  assert.equal(r.waiting, 0);
  assert.ok(w.puck() > 1, 'more than one budget of text needs more than one call');
  for (const p of w.prompts) assert.ok(p.length < CUE_READ_CHARS + 4000, `prompt of ${p.length} characters is over budget`);
  for (let i = 0; i < 20; i++) assert.equal(w.prompts.filter(p => p.includes(`Report ${i}. `)).length, 1, `report ${i} is read exactly once`);
  const calls = w.puck();
  w.later(CUE_GAP_MS * 2);
  await w.run();
  assert.equal(w.puck(), calls, 'every report was marked read');
});

test('Puck gets the opening of a long report, clipped, and its end from a paragraph start', async () => {
  const opening = `I recommend the installer. ${'y'.repeat(CUE_READ_CHARS)}`;
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: `${opening}\n\n${'x'.repeat(CUE_REPORT_CHARS)}\n\n${'z'.repeat(CUE_REPORT_CHARS / 2)}\n\nShip it on Friday?` }]);
  await w.run();
  assert.match(w.prompts[0], /I recommend the installer\./, 'the recommendation leads the report');
  assert.match(w.prompts[0], /\[middle omitted\]\nz/, 'the kept end starts at a paragraph');
  assert.doesNotMatch(w.prompts[0], /x{10}/);
  assert.match(w.prompts[0], /Ship it on Friday\?/);
  assert.doesNotMatch(w.prompts[0], new RegExp(`y{${CUE_REPORT_CHARS / 5}}`), 'the opening is clipped');
  assert.ok(w.prompts[0].length < CUE_REPORT_CHARS + 4000);
});

test("a report's suggested replies never reach Puck or use up its budget", async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: `Ship it on Friday?\n\n<suggested-replies>\n${'Yes, ship it on Friday\n'.repeat(400)}</suggested-replies>` }]);
  await w.run();
  assert.match(w.prompts[0], /Ship it on Friday\?/);
  assert.doesNotMatch(w.prompts[0], /suggested-replies|Yes, ship it/);
});

test('a short report reaches Puck whole', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Context first.\n\nShip it on Friday?' }]);
  await w.run();
  assert.match(w.prompts[0], /Context first\.\n\nShip it on Friday\?/);
  assert.doesNotMatch(w.prompts[0], /omitted/);
});

test('a reply the person already answered in its work costs no reading and raises no ask', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Ship it?' }, { id: 'T-b', daysAgo: 1, text: 'Merge it?' }]);
  const work = w.ports.work;
  const finished = new Date(NOW - DAY).toISOString();
  w.ports.work = async () => (await work()).map(x => x.thread === 'T-a' ? { ...x, finishedAt: finished, answeredAt: new Date(NOW - DAY + 60_000).toISOString() } : { ...x, finishedAt: finished, answeredAt: new Date(NOW - 2 * DAY).toISOString() });
  w.answer({ asks: [ask(1)] });
  await w.run();
  assert.equal(w.puck(), 1);
  assert.doesNotMatch(w.prompts[0], /Ship it\?/);
  assert.match(w.prompts[0], /Merge it\?/);
  w.later(CUE_GAP_MS * 2);
  await w.run();
  assert.equal(w.puck(), 1, 'the answered reply is marked seen, not read later');
});

test('after a direction, Puck sees what that work was told, so a reply that still asks is an ask again', () => {
  const asks = [{ id: 'a', subject: 's', state: 'open', question: 'Option 1 or 2?', sources: [{ thread: 'T-a', message: 'M-1', hash: 'h' }] },
    { id: 'b', subject: 't', state: 'open', question: 'Ship it?', sources: [{ thread: 'T-b', message: 'M-2', hash: 'h' }] }] as any;
  const directions = [{ id: 'd', ask: 'a', question: 'Option 1 or 2?', text: 'Use 1 here and hold the other.', corrects: null,
    legs: [{ operation: 'd-1', destination: 'T-a', text: 'Use option 1.' }, { operation: 'd-2', destination: 'T-c', text: 'Hold.' }] }] as any;
  const report = (thread: string) => ({ thread, title: thread, project: null, message: 'M-9', content: [], text: 'Option 1 or 2?' });
  const prompt = cueProducerPrompt([report('T-a'), report('T-b')], { asks, directions }, new Set(['d-1', 'd-2']));
  // A leg the work never received (cancelled or still queued) is never shown as sent.
  assert.doesNotMatch(cueProducerPrompt([report('T-a')], { asks, directions }, new Set(['d-2'])), /my-direction-to-it/);
  // Only the leg that work received, never the whole direction or another work's leg.
  assert.match(prompt, /<report n="1"[\s\S]*<my-direction-to-it>Use option 1\.<\/my-direction-to-it>[\s\S]*<\/report>\n\n<report n="2"/);
  assert.equal(prompt.match(/<my-direction-to-it>/g)?.length, 1, 'work with no direction gets none');
  assert.doesNotMatch(prompt, /Hold\.|hold the other/);
});

test('catch-up passes received legs through, so Puck sees the direction that work got', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Option 1 or 2?' }]);
  w.answer({ asks: [ask(1, { question: 'Option 1 or 2?' })] });
  const first = await w.run();
  let r = await w.service.read();
  await w.service.change(r.generation, r.record.revision, { kind: 'direction', direction: { id: 'd-producer-000000000001', ask: first.asks[0].id, question: 'Option 1 or 2?', text: 'Use option 1.', corrects: null,
    legs: [{ operation: 'd-producer-000000000001-1', destination: 'T-a', text: 'Use option 1.' }] } } as any);
  (w.ports as any).delivered = async () => new Set(['d-producer-000000000001-1']);
  w.finish('T-a', '2', 'Option 1 or 2?'); w.later(CUE_GAP_MS);
  w.answer({ asks: [] });
  await w.run();
  assert.match(w.prompts[1], /<my-direction-to-it>Use option 1\.<\/my-direction-to-it>/);
});

test('without a reading, flagged work still becomes an ask: its closing question, its opening, its title', async () => {
  const text = '**Result:** the export leaks 2 private comments.\n\nI checked all 40 threads.\n\nShould I drop private comments from the export?\n\n<suggested-replies>\nYes, drop them\n</suggested-replies>';
  const t = setup([{ ...report('T-a', 'M-a1', text), asking: 'Drop private comments?' }, { ...report('T-b', 'M-b1', 'Done. Nothing else needed.'), asking: 'Approve the export?' }]);
  t.answer('not JSON');
  await assert.rejects(cueProduce(t.service, t.ports));
  const asks = (await t.service.read()).record.asks;
  const a = asks.find(x => x.sources[0].thread === 'T-a')!, b = asks.find(x => x.sources[0].thread === 'T-b')!;
  assert.equal(a.question, 'Should I drop private comments from the export?');
  assert.equal(a.summary, 'Result: the export leaks 2 private comments.');
  assert.equal(b.question, 'Approve the export?', 'without a closing question, the status Amp shows is the question');
  assert.equal(a.blocking, null); assert.equal(a.dueAt, null);
  assert.deepEqual((await t.service.read()).record.subjects.map(s => s.title).sort(), ['Thread T-a', 'Thread T-b']);
  assert.equal(asks.length, 2);
  assert.deepEqual(t.cursor(), {}, 'both readings remain pending');
});

test('one reading writes every ask, flagged ones too; a flagged report the reading leaves out still becomes an ask', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'I recommend the installer (option D below). Which option should I build: D, A or C?'), asking: 'Which download option?' }, report('T-b', 'M-b1', 'Unflagged. Which buyer group next?'), report('T-c', 'M-c1', 'Progress: 3 of 5 done.'), { ...report('T-d', 'M-d1', 'Ready. Tag it?'), asking: 'Tag it?' }]);
  t.answer({ asks: [ask(1, { question: 'Which Mac download: one-line installer, signed DMG or notarized DMG?', summary: 'It recommends the one-line installer: free and no macOS prompt.\n- One-line installer: one Terminal line; the script is not written yet.\n\n2) Notarized DMG: opens normally; 99 dollars a year.' }), ask(2)] });
  await cueProduce(t.service, t.ports);
  assert.equal(t.prompts.length, 1);
  assert.match(t.prompts[0], /waiting-on-me="Which download option\?"/, 'the reading knows the work waits, so it always gives that ask');
  assert.match(t.prompts[0], /Never write \\?"below\\?"/);
  assert.match(t.prompts[0], /3 of 5 done/, 'a reply without a question mark is still read: it may ask for a decision in plain words');
  assert.match(t.prompts[0], /"Work recommends: <name>\. [\s\S]*"Puck suggests: <name>\./, 'whose recommendation it is, in words the page can show');
  assert.match(t.prompts[0], /letters or numbers only when they run in order with none skipped/);
  const asks = (await t.service.read()).record.asks, of = (th: string) => asks.find(a => a.sources[0].thread === th);
  assert.equal(of('T-a')!.question, 'Which Mac download: one-line installer, signed DMG or notarized DMG?');
  assert.equal(of('T-a')!.summary, 'It recommends the one-line installer: free and no macOS prompt.\nOne-line installer: one Terminal line; the script is not written yet.\nNotarized DMG: opens normally; 99 dollars a year.', 'lines kept, list marks and blank lines gone');
  assert.equal(of('T-b')!.question, 'Change checkout before the launch?');
  assert.equal(of('T-c'), undefined);
  assert.equal(of('T-d')!.question, 'Tag it?', 'left out by the reading, the flag still makes it an ask without a model');
  assert.deepEqual(t.cursor(), Object.fromEntries((await t.service.read()).record.reports!.map(r => [r.thread, `${r.message}:${r.hash}`])));
});

test('the closing question is the last sentence of the reply, without list or quote marks', () => {
  assert.equal(cueClosingQuestion('Should I? I checked and went ahead.\n\nDone.'), null);
  assert.equal(cueClosingQuestion('Done.\n\nThe tests pass. Do you want me to push it?'), 'Do you want me to push it?');
  assert.equal(cueClosingQuestion('Done.\n\n**Push it now?**\n\n<suggested-replies>\nYes\n</suggested-replies>'), 'Push it now?');
  assert.equal(cueClosingQuestion(''), null);
  assert.equal(cueClosingQuestion('Two options:\n- A\n- Should I ship?'), null, 'a list item is not the whole question');
  assert.equal(cueClosingQuestion('Want me to:\n- push it, or\n- open a PR?'), null);
  assert.equal(cueClosingQuestion('Pick one:\n\n- A\n- B?'), null);
  assert.equal(cueClosingQuestion('Do you want me to push\nthe branch now?'), 'Do you want me to push the branch now?');
  assert.equal(cueClosingQuestion('- Should I ship?'), 'Should I ship?');
  assert.equal(cueClosingQuestion('> Proceed with the merge?'), 'Proceed with the merge?');
  assert.equal(cueClosingQuestion('Ready? Want me to merge?'), 'Want me to merge?');
  assert.equal(cueClosingQuestion('Done.\n\nOne question: Should I merge?'), 'Should I merge?');
  assert.equal(cueClosingQuestion('I recommend Harbor.\n\nNext lead to follow up: Harbor or Ostrander?'), 'Next lead to follow up: Harbor or Ostrander?', 'a choice keeps its lead-in');
  assert.equal(cueClosingQuestion('Question for you: is it OK to merge?'), 'Question for you: is it OK to merge?');
  assert.equal(cueClosingQuestion('Run `pnpm test`?'), 'Run pnpm test?');
  assert.equal(cueClosingQuestion('Done.\n\nShall I open the [Preview](https://x.dev "amp-portal") for `main`?'), 'Shall I open the Preview for main?');
});

test('same wording on distinct artifacts never folds a new decision into an engaged one', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Annual report ready. Publish now?' }]);
  w.flag('T-a', 'Publish now?');
  w.answer({ asks: [ask(1, { question: 'Publish now?', summary: 'Annual report' })] });
  const r = await w.run();
  assert.equal(w.puck(), 1, 'one reading writes it');
  assert.equal(r.asks.length, 1);
  const first = await w.service.read();
  const engaged = await w.service.change(first.generation, first.record.revision, { kind: 'opened', id: r.asks[0].id });
  w.finish('T-a', '2', 'Press release ready. Publish now?'); w.later(CUE_GAP_MS);
  w.answer({ asks: [ask(1, { question: 'Publish now?', summary: 'Press release' })] });
  await w.run();
  const { record } = await w.service.read();
  assert.equal(record.asks.length, 2);
  assert.deepEqual(record.asks[0], engaged.record.asks[0]);
  assert.notEqual(record.asks[1].id, r.asks[0].id);
  assert.equal(record.asks[1].summary, 'Press release');
  assert.deepEqual(record.asks[1].sources.map(s => s.message), ['M-T-a-2']);
});

test('work that stopped with an error is an ask with no Puck call, even on a reply read before', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Halfway through the import.' }]);
  await w.run();
  assert.equal(w.puck(), 1);
  assert.equal((await w.service.read()).record.asks.length, 0, 'a progress report is not an ask');
  const before = w.ports.work;
  w.ports.work = async () => (await before()).map(x => ({ ...x, signal: 'error:2026-12-07T13:00:00Z', stopped: true, asking: 'Rate limited by the provider' }));
  w.later(CUE_GAP_MS);
  await w.run();
  assert.equal(w.puck(), 1, 'a stop costs no reading');
  const [ask] = (await w.service.read()).record.asks;
  assert.equal(ask?.question, 'It stopped with an error. Retry it, or give it new direction?');
  assert.equal(ask.summary, 'Rate limited by the provider');
  w.later(CUE_GAP_MS);
  await w.run();
  assert.equal((await w.service.read()).record.asks.length, 1, 'the same stop does not ask twice');
  // He settles it, and the work stops again on the same reply: a new stop is a new ask, not the settled one.
  const read = await w.service.read();
  await w.service.change(read.generation, read.record.revision, { kind: 'settle', id: ask.id, outcome: 'Settled: you replied in its work.' });
  w.ports.work = async () => (await before()).map(x => ({ ...x, signal: 'error:2026-12-07T15:00:00Z', stopped: true, finishedAt: '2026-12-07T15:00:00Z', asking: 'Rate limited again' }));
  w.later(CUE_GAP_MS);
  await w.run();
  const open = (await w.service.read()).record.asks.filter(a => a.state === 'open');
  assert.equal(open.length, 1, 'the second stop asks again');
  assert.equal(open[0].summary, 'Rate limited again');
  // Once the work finishes a new reply after the ask, the stop ask settles and that reply is read afresh.
  const stale = cueStale({ asks: open, directions: [] }, new Map([['T-a', { gone: false, answeredAt: null, latest: { message: 'M-T-a-2', at: new Date(open[0].openedAt + 1000).toISOString() } }]]));
  assert.deepEqual(stale.map(s => [s.outcome, s.reread]), [['Settled: it ran again.', true]]);
  assert.deepEqual(cueStale({ asks: open, directions: [] }, new Map([['T-a', { gone: false, answeredAt: null, latest: { message: open[0].sources[0].message, at: new Date(open[0].openedAt + 1000).toISOString() } }]])), [], 'the same reply is not a new run');
});

test('a failed reading does not hold back flagged asks', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'Ready. Ship it?'), asking: 'Ship it?' }, report('T-b', 'M-b1', 'Four decisions wait on you.')]);
  t.ports.interpret = async () => { throw Object.assign(new Error('Puck did not answer'), { status: 504 }); };
  await assert.rejects(cueProduce(t.service, t.ports), (e: any) => e.status === 504);
  assert.deepEqual((await t.service.read()).record.asks.map(a => a.question), ['Ship it?']);
  assert.deepEqual(t.cursor(), {}, 'the provisional ask is durable but the writing pass still needs to run');
});

test('catch-up: a failed reading does not hold back flagged work, even behind a full batch', async () => {
  const long = (n: number) => `Report ${n}. ${'x'.repeat(CUE_READ_CHARS / 5)}`;
  const w = watcher([...Array.from({ length: 8 }, (_, i) => ({ id: `T-${i}`, daysAgo: 1, text: long(i) })), { id: 'T-flag', daysAgo: 2, text: 'Ready. Publish now?' }]);
  w.flag('T-flag', 'Publish now?');
  w.answer('not json');
  await assert.rejects(w.run());
  assert.deepEqual((await w.service.read()).record.asks.map(a => a.sources[0].thread), ['T-flag']);
});

const iso = (t: number) => new Date(t).toISOString();
test('archive settles; a user timestamp cannot establish an answer', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'Ship it?'), asking: 'Ship it?' }, { ...report('T-b', 'M-b1', 'Merge it?'), asking: 'Merge it?' }, { ...report('T-c', 'M-c1', 'Deploy it?'), asking: 'Deploy it?' }, { ...report('T-d', 'M-d1', 'Tag it?'), asking: 'Tag it?' }]);
  await cueProduce(t.service, t.ports);
  const rec = (await t.service.read()).record, opened = rec.asks[0].openedAt;
  const now = new Map<string, CueWorkNow>([
    ['T-a', { gone: true, answeredAt: null, latest: null }],
    // Last user timestamp after the ask, and the work has said nothing since.
    ['T-b', { gone: false, answeredAt: iso(opened + 60_000), latest: { message: 'M-b1', at: iso(opened - 1) } }],
    // Answered before Cue raised the ask: still open.
    ['T-c', { gone: false, answeredAt: iso(opened - 60_000), latest: null }],
    // A newer reply without attribution does not settle either.
    ['T-d', { gone: false, answeredAt: iso(opened + 60_000), latest: { message: 'M-d2', at: iso(opened + 120_000) } }],
  ]);
  const stale = cueStale(rec, now);
  assert.deepEqual(stale.map(s => [s.thread, s.reread]), [['T-a', false]]);
  // The ask's own source is the newest reply, finished after the person's message: current, it stays.
  assert.deepEqual(cueStale(rec, new Map([['T-d', { gone: false, answeredAt: iso(opened + 60_000), latest: { message: 'M-d1', at: iso(opened + 120_000) } }]])), []);
  // Unknown work never settles.
  assert.deepEqual(cueStale(rec, new Map()), []);
  assert.deepEqual(cueStale(rec, new Map([['T-c', { gone: false, answeredAt: iso(opened - 60_000), latest: { message: 'M-c1', at: iso(opened - 120_000) } }]])), []);
  // Answered before that reply finished: the reply is newer than the answer, so the ask stays.
  assert.deepEqual(cueStale(rec, new Map([['T-c', { gone: false, answeredAt: iso(opened - 180_000), latest: { message: 'M-c1', at: iso(opened - 120_000) } }]])), []);
  const again = await cueSettle(t.service, now);
  assert.deepEqual(again, []);
  const after = (await t.service.read()).record.asks;
  assert.deepEqual(after.filter(a => a.state !== 'resolved').map(a => a.sources[0].thread), ['T-b', 'T-c', 'T-d']);
  assert.match(after.find(a => a.sources[0].thread === 'T-a')!.outcome!, /archived/);
  const r = await t.service.read();
  await assert.rejects(t.service.update({ generation: r.generation, revision: r.record.revision, change: { kind: 'settle', id: after[2].id, outcome: 'x' } }), (e: any) => e.status === 400, 'the browser cannot settle an ask');
});

test('a direction leg still on its way keeps its ask; an unreviewed update settles with it', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'Ship it?'), asking: 'Ship it?' }]);
  await cueProduce(t.service, t.ports);
  let rec = (await t.service.read()).record;
  const ask = rec.asks[0];
  const answered = new Map([['T-a', { gone: false, answeredAt: iso(ask.openedAt + 1000), latest: null }]]);
  const withLeg = { ...rec, directions: [{ id: 'd-1', ask: ask.id, question: ask.question, text: 'Yes', legs: [{ operation: 'op-1', destination: 'T-a', text: 'Yes' }], corrects: null, createdAt: 0 }] } as any;
  assert.deepEqual(cueStale(withLeg, answered, new Set(['op-1'])), []);
  assert.deepEqual(cueStale(withLeg, answered, new Set()), [], 'a received direction alone keeps the ask, with Send a Correction');
  const replied = new Map([['T-a', { gone: false, answeredAt: iso(ask.openedAt + 1000), latest: { message: 'M-a9', at: iso(ask.openedAt + 2000) } }]]);
  assert.deepEqual(cueStale(withLeg, replied, new Set(), new Set(['op-1'])), [], 'Received alone and a later reply do not prove association');
  const gone = new Map([['T-a', { gone: true, answeredAt: null, latest: null }]]);
  assert.equal(cueStale(withLeg, gone, new Set(['op-1'])).length, 1, 'archived work settles even with a queued leg');
  const fromOther = { ...rec, directions: [{ id: 'd-2', ask: 'a-other', question: 'q', text: 'Yes', legs: [{ operation: 'op-2', destination: 'T-a', text: 'Yes' }], corrects: null, createdAt: ask.openedAt + 500 }] } as any;
  assert.deepEqual(cueStale(fromOther, answered, new Set()), [], 'a leg from Send to More Work also waits for the work to reply');
  // An older direction to the same work answered an earlier reply: it neither holds this ask nor names its outcome.
  const older = { ...rec, directions: [{ ...fromOther.directions[0], createdAt: ask.openedAt - 5 * 60_000 }] } as any;
  assert.deepEqual(cueStale(older, answered, new Set(['op-2'])), []);
  // Once engaged, an edited report waits for review; settling clears it rather than refusing.
  const read = await t.service.read();
  await t.service.change(read.generation, read.record.revision, { kind: 'opened', id: ask.id });
  const newer = { ...report('T-a', 'M-a1', 'Ready today. Ship it?'), asking: 'Ship it?' };
  t.live.set('T-a/M-a1', JSON.stringify(newer.content));
  t.ports.reports = async () => [newer];
  await cueProduce(t.service, t.ports);
  rec = (await t.service.read()).record;
  assert.ok(rec.asks[0].pending);
  await cueSettle(t.service, gone);
  const a = (await t.service.read()).record.asks[0];
  assert.equal(a.state, 'resolved'); assert.equal(a.pending, null);
});

test('a distinct follow-up stays separate and a timestamp cannot settle or recharge either', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Ready. Publish now?' }]);
  w.flag('T-a', 'Publish now?');
  await w.run();
  const first = (await w.service.read()).record.asks[0];
  w.finish('T-a', '2', 'Published. Announce it too?'); w.flag('T-a', 'Announce it too?'); w.later(CUE_GAP_MS);
  await w.run();
  assert.equal((await w.service.read()).record.asks[0].pending, null);
  w.later(CUE_GAP_MS);
  (w.ports as any).look = async () => new Map([['T-a', { gone: false, answeredAt: iso(first.openedAt + 20), latest: { message: 'M-T-a-2', at: iso(first.openedAt + 30) } }]]);
  await w.run();
  const asks = (await w.service.read()).record.asks;
  assert.deepEqual(asks.map(a => [a.state, a.question]), [['open', 'Publish now?'], ['open', 'Announce it too?']]);
  assert.equal(w.puck(), 2);
});

test('re-reading a reply that was already a settled ask raises nothing and is not read again', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Which group next?' }]);
  w.answer({ asks: [ask(1)] });
  await w.run();
  const first = (await w.service.read()).record.asks[0];
  const read = await w.service.read();
  await w.service.change(read.generation, read.record.revision, { kind: 'resolve', id: first.id, outcome: 'Already handled' });
  (w.ports as any).look = async () => new Map([['T-a', { gone: false, answeredAt: iso(first.openedAt + 20), latest: { message: 'M-other', at: iso(first.openedAt + 30) } }]]);
  w.later(CUE_GAP_MS); await w.run();
  const after = w.puck();
  assert.deepEqual((await w.service.read()).record.asks.map(a => a.state), ['resolved']);
  w.later(CUE_GAP_MS * 2); await w.run();
  w.later(CUE_GAP_MS * 2); await w.run();
  assert.equal(w.puck(), after, 'no reading on every check');
  assert.deepEqual((await w.service.read()).record.asks.map(a => a.state), ['resolved']);
});

test('a failed look skips settling and still produces flagged asks', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Publish now?' }, { id: 'T-b', daysAgo: 1, text: 'Started.' }]);
  w.flag('T-a', 'Publish now?');
  await w.run();
  (w.ports as any).look = async () => { throw new Error('listThreads: 500'); };
  w.finish('T-b', '2', 'Tag the release?'); w.flag('T-b', 'Tag the release?'); w.later(CUE_GAP_MS);
  const r = await w.run();
  assert.equal(r.asks.length, 1, 'the open ask on T-a means settling ran, failed, and was skipped');
});

test('an ask answered in another thread settles, quoting the words; earlier, ungrounded or old words never settle it', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'One new contract role: Larkspur UX Researcher. It needs your interest decision.' }]);
  w.answer({ asks: [ask(1, { subject: 'Larkspur contract', question: 'Are you interested in the Larkspur UX Researcher contract?' })] });
  const heard: string[] = [];
  let check = '{"answered":[]}';
  const reading = w.ports.interpret;
  (w.ports as any).interpret = async (p: string) => p.startsWith('Cue answer check') ? (heard.push(p), check) : reading(p);
  let said: { thread: string; title: string; message: string; at: number; text: string }[] = [];
  const asked: number[] = [];
  (w.ports as any).said = async (since: number) => { asked.push(since); return said.filter(s => s.at > since); };
  await w.run();
  assert.equal(heard.length, 0, 'no open ask before the reading, so no check');
  const a = (await w.service.read()).record.asks[0];
  // As with the contract-role ask seen live: the reply finished an hour before Cue raised the ask, and he declined in a Puck chat in between.
  const replied = a.openedAt - 3_600_000;
  (w.ports as any).look = async () => new Map([['T-a', { gone: false, answeredAt: null, latest: { message: a.sources[0].message, at: iso(replied) } }]]);
  said = [
    { thread: 'T-p', title: 'Leads roundup', message: 'M-p0', at: replied - 60_000, text: 'Skip the Larkspur-style roles from last week.' },
    { thread: 'T-p', title: 'Leads roundup', message: 'M-p1', at: replied + 60_000, text: "Okay, let's pass on the Larkspar one for the reason you mentioned." },
  ];
  // A quote that is not his words is dropped, so the ask stays.
  check = JSON.stringify({ answered: [{ ask: 1, said: 1, quote: 'I decline the Larkspur contract' }] });
  w.later(60_000); await w.run();
  assert.equal(heard.length, 1, 'a new ask is checked at once');
  assert.equal(asked[0], replied, 'only words after the reply the ask came from');
  assert.doesNotMatch(heard[0], /Larkspur-style/, 'words from before the question are never shown');
  assert.match(heard[0], /pass on the Larkspar one/);
  assert.equal((await w.service.read()).record.asks[0].state, 'open');
  // Nothing new said: no reading, however often it checks.
  w.later(CUE_GAP_MS); await w.run();
  w.later(CUE_GAP_MS); await w.run();
  assert.equal(heard.length, 1);
  // A failed check waits for the gap instead of calling Puck on every check.
  said.push({ thread: 'T-q', title: 'SORT THE BUDGET', message: 'M-q0', at: replied + 90_000, text: 'Hello?' });
  check = 'not JSON';
  w.later(CUE_GAP_MS); await w.run();
  w.later(60_000); await w.run();
  assert.equal(heard.length, 2);
  assert.equal((await w.service.read()).record.asks[0].state, 'open');
  // He says it again, and Puck quotes his own words.
  said.push({ thread: 'T-q', title: 'SORT THE BUDGET', message: 'M-q1', at: replied + 120_000, text: 'No, I already passed on the Larkspur one.' });
  check = JSON.stringify({ answered: [{ ask: 1, said: 3, quote: '“I already passed on the larkspur one”' }] });
  w.later(CUE_GAP_MS); await w.run();
  assert.equal(heard.length, 2, 'after a failure the next check waits two gaps');
  w.later(CUE_GAP_MS); await w.run();
  assert.equal(heard.length, 3);
  assert.match(heard[2], /Larkspar[\s\S]*Hello\?/, 'after a failed check, the words it missed are read again');
  const done = (await w.service.read()).record.asks[0];
  assert.equal(done.state, 'resolved');
  assert.equal(done.outcome, 'Settled: you answered it in SORT THE BUDGET: "I already passed on the larkspur one"');
  w.later(CUE_GAP_MS); await w.run();
  assert.equal(heard.length, 3, 'no open asks, no check');
});

test('many words go to consecutive answer checks within the size budget; a settled ask leaves the later ones', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Pick a theme?' }, { id: 'T-b', daysAgo: 1, text: 'Ship Friday?' }]);
  w.flag('T-a', 'Pick a theme?'); w.flag('T-b', 'Ship Friday?');
  await w.run();
  const opened = Math.max(...(await w.service.read()).record.asks.map(a => a.openedAt));
  const said = Array.from({ length: 60 }, (_, i) => ({ thread: 'T-s', title: 'Space', message: `M-${i}`, at: opened + 1000 + i, text: `${i === 0 ? 'Use the dark theme. ' : ''}${'word '.repeat(400)}` }));
  const heard: string[] = [];
  (w.ports as any).look = async () => new Map();
  (w.ports as any).said = async (since: number) => said.filter(s => s.at > since);
  (w.ports as any).interpret = async (p: string) => { heard.push(p); return JSON.stringify({ answered: heard.length === 1 ? [{ ask: 1, said: 1, quote: 'Use the dark theme' }] : [] }); };
  w.later(60_000); await w.run();
  assert.equal(heard.length, 3, '60 messages of 1,500 characters need three checks of at most 40,000');
  assert.ok(heard.every(p => p.length < CUE_SAID_CHARS + 2_000));
  assert.match(heard[0], /Pick a theme\?[\s\S]*Ship Friday\?/);
  assert.doesNotMatch(heard[1], /Pick a theme\?/, 'the settled ask is not checked again');
  assert.deepEqual((await w.service.read()).record.asks.map(a => [a.question, a.state]), [['Pick a theme?', 'resolved'], ['Ship Friday?', 'open']]);
});

test('the answer check needs whole words, including in the original work, and excludes directed asks', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'Ship it?'), asking: 'Ship it?' }, { ...report('T-b', 'M-b1', 'Merge it?'), asking: 'Merge it?' }, { ...report('T-c', 'M-c1', 'Tag it?'), asking: 'Tag it?' }, { ...report('T-d', 'M-d1', 'Deploy it?'), asking: 'Deploy it?' }]);
  await cueProduce(t.service, t.ports);
  const rec = (await t.service.read()).record, at = Math.max(...rec.asks.map(a => a.openedAt)) + 1000;
  const id = (thread: string) => rec.asks.find(a => a.sources[0].thread === thread)!.id;
  const said = [
    { thread: 'T-a', title: 'Thread T-a', message: 'M-1', at, text: 'Yes, ship it today.' },
    { thread: 'T-p', title: 'Puck', message: 'M-2', at, text: 'I know the merge looks risky, but I want more tests first.' },
    { thread: 'T-p', title: 'Puck', message: 'M-3', at, text: 'No.' },
    { thread: 'T-p', title: 'Puck', message: 'M-4', at, text: 'Go ahead and deploy it to production now.' },
  ];
  // T-d has a Cue direction: it waits for its work's reply, so it is not even shown.
  (rec.directions as any[]).push({ ask: id('T-d'), createdAt: at, legs: [{ destination: 'T-d', operation: 'op-1' }] });
  const store = t.service.read.bind(t.service);
  (t.service as any).read = async () => { const r = await store(); return { ...r, record: { ...r.record, directions: rec.directions } }; };
  let prompt = '';
  const reply = { answered: [{ ask: 1, said: 1, quote: 'Yes, ship it today' }, { ask: 2, said: 2, quote: 'no' }, { ask: 3, said: 3, quote: 'No' }, { ask: 3, said: 4, quote: 'deploy it to production now' }] };
  const state = await cueHeard(t.service, { said: async () => said, interpret: async p => { prompt = p; return JSON.stringify(reply); } }, undefined, at + 1000, CUE_GAP_MS, a => a.openedAt);
  assert.doesNotMatch(prompt, /Deploy it\?/);
  const asks = (await t.service.read()).record.asks;
  const state1 = (thread: string) => asks.find(a => a.sources[0].thread === thread)!.state;
  assert.equal(state1('T-a'), 'resolved', 'a grounded answer in its own work counts');
  assert.equal(state1('T-b'), 'open', '"no" inside "know" is not an answer');
  assert.equal(state1('T-c'), 'resolved', 'a short quote that is the whole message counts');
  assert.equal(asks.find(a => a.sources[0].thread === 'T-c')!.outcome, 'Settled: you answered it in Puck: "No"');
  assert.equal(state?.checked[id('T-d')], undefined);
});

test('a flagged reply with an open ask still gets its ask from the reading, never the bare fallback over it', async () => {
  const t = setup([{ ...report('T-a', 'M-a1', 'Which should I build: D, A or C?'), asking: 'Which option?' }]);
  t.answer({ asks: [ask(1, { question: 'Which Mac download: installer, signed DMG or notarized DMG?' })] });
  await cueProduce(t.service, t.ports);
  t.live.set('T-a/M-a2', JSON.stringify([{ type: 'text', text: 'Still waiting. Which should I build: D, A or C?' }]));
  (t.ports as any).reports = async () => [{ ...report('T-a', 'M-a2', 'Still waiting. Which should I build: D, A or C?'), asking: 'Which option?' }];
  await cueProduce(t.service, t.ports);
  assert.match(t.prompts[1], /even when an already-open ask is shown and the report leaves it unchanged/);
  assert.match(t.prompts[1], /<already-open-ask>Which Mac download/);
});

test('on a first look, an ask the person already answered elsewhere settles in the same catch-up, dated from its reply', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'One new contract role: Larkspur. It needs your interest decision.' }]);
  const replied = NOW - DAY;
  const heard: string[] = [];
  let reading = '';
  (w.ports as any).interpret = async (p: string) => {
    if (p.startsWith('Cue answer check')) { heard.push(p); return JSON.stringify({ answered: [{ ask: 1, said: 1, quote: "let's pass on the Larkspar one" }] }); }
    reading = p; return JSON.stringify({ asks: [ask(1, { question: 'Are you interested in the Larkspur contract?' })] });
  };
  (w.ports as any).look = async (threads: string[]) => new Map(threads.map(t => [t, { gone: false, answeredAt: null, latest: { message: 'M-T-a-1', at: iso(replied) } }]));
  (w.ports as any).said = async (since: number) => [{ thread: 'T-p', title: 'Leads roundup', message: 'M-p1', at: replied + 3_600_000, text: "Okay, let's pass on the Larkspar one." }].filter(s => s.at > since);
  await w.run();
  assert.ok(reading, 'the reading made the ask');
  assert.equal(heard.length, 1, 'and the answer check ran in the same catch-up');
  const [a] = (await w.service.read()).record.asks;
  assert.equal(a.state, 'resolved');
  assert.match(a.outcome!, /Leads roundup/);
});

test('a new decision after a settled ask gets its own subject and title; the settled one keeps its own', async () => {
  const reports = [report('T-a', 'M-a1', 'Which runner should Cue use?')];
  const t = setup(reports);
  t.answer({ asks: [ask(1, { subject: 'Cue runner choice', question: 'Which runner should Cue use?' })] });
  await cueProduce(t.service, t.ports);
  let r = await t.service.read();
  await t.service.change(r.generation, r.record.revision, { kind: 'resolve', id: r.record.asks[0].id, outcome: 'You replied in its work.' });
  reports[0] = report('T-a', 'M-a2', 'Keep the old bundle ID or rename it?');
  t.live.set('T-a/M-a2', JSON.stringify(reports[0].content));
  t.answer({ asks: [ask(1, { subject: 'Mac app bundle ID', question: 'Keep the old bundle ID or rename it?' })] });
  await cueProduce(t.service, t.ports);
  r = await t.service.read();
  const title = (id: string) => (r.record.subjects.find(s => s.id === r.record.asks.find(a => a.id === id)!.subject) as any).title;
  const [old, now] = [r.record.asks.find(a => a.state === 'resolved')!, r.record.asks.find(a => a.state !== 'resolved')!];
  assert.notEqual(old.subject, now.subject);
  assert.equal(title(old.id), 'Cue runner choice');
  assert.equal(title(now.id), 'Mac app bundle ID');
});

test('a question never reads "?:", and a list that repeats the choices already asked goes', async () => {
  const t = setup([report('T-a', 'M-a1', 'q?'), report('T-b', 'M-b1', 'q?'), report('T-c', 'M-c1', 'q?'), report('T-d', 'M-d1', 'q?')]);
  t.answer({ asks: [
    ask(1, { question: 'Should we drop the Northwind contract role or keep it?: drop it or keep it?' }),
    ask(2, { question: 'Should the Mac app change its bundle ID?: keep old ID or rename ID?' }),
    ask(3, { question: 'Northwind contract role: drop it or keep it?' }),
    ask(4, { question: 'Should the regex use (?:x) or (x)?' }),
  ] });
  await cueProduce(t.service, t.ports);
  const q = (await t.service.read()).record.asks.map(a => a.question).sort();
  assert.deepEqual(q, ['Northwind contract role: drop it or keep it?', 'Should the Mac app change its bundle ID: keep old ID or rename ID?', 'Should the regex use (?:x) or (x)?', 'Should we drop the Northwind contract role or keep it?']);
  assert.match(cueProducerPrompt([report('T-a', 'M-a1', 'q?')], { asks: [] }), /Northwind contract role: drop it or keep it\?", not/);
});

test("a reply to another thread's message is marked for the reading, which counts it only when it turns to me", () => {
  const relay = { ...report('T-lane', 'M-1', 'I recommend dropping it given Clayton’s preference.'), relay: true };
  const flagged = { ...report('T-w', 'M-2', 'Ship it?'), relay: true, asking: 'Waiting on you' };
  const p = cueProducerPrompt([relay, flagged, report('T-o', 'M-3', 'Ship it?')], { asks: [] });
  assert.equal(p.match(/replying-to="another thread"/g)?.length, 2, 'the rule names the mark once, and only the unflagged relay carries it');
  assert.match(p, /<report n="1"[^>]*replying-to="another thread">/);
  assert.doesNotMatch(p, /<report n="[23]"[^>]*replying-to/);
  assert.match(p, /a recommendation or finding for that thread, even one about my preferences, is not an ask/);
});

test('the report is the newest reply to a person or thread, not to a CI event; a reply to another thread is marked', async () => {
  const relayed = { role: 'user', meta: { fromUserID: 'u', fromExecutorThreadID: 'T-space', fromToolUseID: 'TU-1' }, content: [{ type: 'text', text: 'Give me the case. Reply to me.' }] };
  const mine = { role: 'user', meta: { fromUserID: 'u' }, content: [{ type: 'text', text: 'Drop it?' }] };
  const tools = (n: number) => Array.from({ length: n }, (_, i) => [{ role: 'assistant', state: { type: 'complete' }, content: [{ type: 'tool_use', id: `t${i}` }] }, { role: 'user', meta: { fromUserID: 'u' }, content: [{ type: 'tool_result', toolUseID: `t${i}` }] }]).flat();
  const reply = (id: string) => ({ role: 'assistant', state: { type: 'complete' }, messageId: id, content: [{ type: 'text', text: 'I recommend dropping it.' }] });
  const threads: Record<string, any[]> = {
    'T-relay': [relayed, ...tools(2), { role: 'user', meta: { fromSubagentToolUseID: 'TU-s' }, content: [{ type: 'text', text: 'Subagent finished' }] }, reply('R1')],
    'T-long': [mine, reply('R0'), relayed, ...tools(60), reply('R2')],
    'T-mine': [relayed, reply('R3'), mine, ...tools(2), reply('R4')],
    // A GitHub CI update after the real report: the report stands, with what it answered.
    'T-ci': [mine, ...tools(30), reply('R5'), { role: 'user', meta: { fromAutomation: true, automationType: 'event' }, content: [{ type: 'text', text: 'GitHub update for this thread.' }] }, ...tools(1), reply('R6')],
    'T-ci-only': [{ role: 'user', meta: { fromAutomation: true, automationType: 'event' }, content: [{ type: 'text', text: 'GitHub update.' }] }, reply('R7')],
  };
  const page = amp.messagesPage;
  (amp as any).messagesPage = async (id: string, i: number, n: number) => ({ messages: threads[id].slice(i, i + n), nextMessageIndex: i + n < threads[id].length ? i + n : null });
  try {
    assert.equal((await lastReply('T-relay'))?.relay, true, 'tool and subagent results are not the prompt');
    assert.equal((await lastReply('T-long'))?.relay, true, 'a prompt before a long tool loop is still found');
    assert.equal((await lastReply('T-mine'))?.relay, undefined, 'my own words after a relay make the reply mine');
    const ci = await lastReply('T-ci');
    assert.deepEqual([ci?.message, ci?.relay], ['R5', undefined], 'a reply to a CI event is not the report; the one before it is');
    assert.equal((await lastReply('T-ci-only'))?.message, 'R7', 'with nothing before the event, its reply stays');
    assert.equal((await lastReply('T-ci', true))?.message, 'R6', 'a stop is news, whatever it answered');
  } finally { (amp as any).messagesPage = page; }
});

const mine = { role: 'user', messageId: 'M-start', meta: { fromUserID: scope.ownerId }, content: [{ type: 'text', text: 'Review' }] };
const triggers = [
  { ...mine, meta: {} }, { ...mine, meta: { fromUserID: 'teammate' } },
  { ...mine, content: [{ type: 'text', text: 'hidden', hidden: true }] },
  ...[{ fromExecutorThreadID: 'T-parent' }, { fromToolUseID: 'TU-1' }, { generatedByPlugin: true }, { fromPuck: true },
    { fromAutomation: true, automationType: 'schedule' }, { fromAutomation: true, automationType: 'event' }]
    .map(meta => ({ ...mine, meta: { ...mine.meta, ...meta } })),
];

test('only the owner prompt through a tool loop can raise a personal flag, unflagged reading or error stop', async () => {
  for (const stopped of [false, true]) {
    const cases = [...triggers, undefined, mine];
    const work = cases.map((_, i) => ({ id: `T-case${i}`, daysAgo: 1, text: `Report ${i}. Publish?` }));
    const w = watcher(work);
    const histories = new Map(work.map(({ id, text }, i) => {
      const prompt = cases[i];
      if (stopped || prompt === mine || i % 2 === 0) w.flag(id, 'Waiting');
      const rows = prompt ? [{ ...mine, messageId: 'M-earlier' }, { role: 'assistant', messageId: 'M-old', state: { type: 'complete' } }, prompt] : [];
      return [id, [...rows, { role: 'assistant', state: { type: 'complete' }, content: [{ type: 'tool_use' }] },
        { role: 'user', content: [{ type: 'tool_result' }] },
        { role: 'user', meta: { fromSubagentToolUseID: 'sub' } },
        { role: 'assistant', messageId: `M-${id}-1`, state: { type: stopped ? 'error' : 'complete' }, content: [{ type: 'text', text }] }]] as const;
    }));
    const result = await cueCatchUp(w.service, { ...w.ports,
      work: async () => (await w.ports.work()).map(x => ({ ...x, stopped })),
      report: async id => cueReply(histories.get(id)!, stopped),
      personal: async (s, current) => ownerPrompted(scope.ownerId, histories.get(s.thread)!, s.message, !!s.stop, current),
    });
    const { record } = await w.service.read();
    assert.equal(record.reports?.length, stopped ? cases.length - 1 : cases.length);
    assert.deepEqual(record.asks.map(a => a.sources[0].thread), [work.at(-1)!.id]);
    assert.equal(result.read, stopped ? 0 : 1);
    assert.equal(w.puck(), stopped ? 0 : 1);
    if (!stopped) {
      assert(w.prompts[0].includes(work.at(-1)!.text));
      for (const other of work.slice(0, -1)) assert(!w.prompts[0].includes(other.text));
    }
  }
  const old = { role: 'assistant', messageId: 'M-old', state: { type: 'complete' } };
  assert.equal(ownerPrompted(scope.ownerId, [mine, old, { ...old, messageId: 'M-new' }], 'M-new'), false);
  assert.equal(ownerPrompted(scope.ownerId, [mine, old], old.messageId, true), false);
  assert.equal(ownerPrompted(scope.ownerId, [mine, old, triggers[0]], old.messageId, false, true), false);
});

test('dialog probes are bounded, isolated and never resume ineligible or already connected work', async () => {
  const row = { id: 'T-active', ownerId: scope.ownerId, standalone: true, kind: 'chat', state: 'running_tools', model: 'smart' } as Item;
  const skipped = [{ standalone: false }, { ownerId: 'other' }, { archived: true }, { startedBy: 'T-parent' },
    { model: 'subagent' }, { model: 'puck' }, { state: 'idle', asking: 'Wait?' }, { state: null }];
  const work = [...skipped.map((changes, i) => ({ ...row, id: `T-skip${i}`, ...changes })), row,
    ...Array.from({ length: 6 }, (_, i) => ({ ...row, id: `T-${i}`, state: 'streaming' }))];
  const resumed: string[] = [];
  const socket = { threadId: row.id, resumed: true, log: [] };
  const reports = await discoverDialogs(work, scope.ownerId, id => id === row.id ? socket : undefined, async id => {
    resumed.push(id);
    if (id === 'T-0') throw new Error('Disconnected');
  });
  assert.deepEqual(resumed, ['T-0', 'T-1', 'T-2', 'T-3']);
  assert.deepEqual(reports, []);
  // All previous probes have expired. The first four must not starve the others.
  await discoverDialogs(work, scope.ownerId, id => id === row.id ? socket : undefined, async id => {
    resumed.push(id);
    throw new Error('Disconnected');
  });
  assert.deepEqual(resumed.slice(4), ['T-4', 'T-5', 'T-0', 'T-1']);
});

test('personal dialog discovery needs the live addition after an owner prompt, not a snapshot or a different request', async () => {
  const w = watcher([]);
  const dialog = { ...report('T-dialog', '', 'Publish?'), dialog: 'r', asking: 'Publish?' };
  w.live.set('T-dialog/', JSON.stringify(dialog.content));
  const added = { method: 'plugin_message', params: { message: { event: 'plugin.ui.request_added', data: { request: { requestId: 'r' } } } } };
  const snapshot = { method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: { requests: [{ requestId: 'r' }] } } } };
  const turn = (message: unknown) => ({ method: 'message_added', params: { message } });
  const run = (log: Parameters<typeof ownerDialog>[1]) => cueCatchUp(w.service, { ...w.ports, dialogs: async () => [dialog],
    personal: async s => ownerDialog(scope.ownerId, log, s.dialog!) });
  for (const log of [[added], [turn(mine), snapshot], [turn(mine), added, turn(triggers[0])],
    [turn({ ...mine, messageId: undefined }), added], [turn({ ...mine, protocolMessageID: 'M-other' }), added],
    [turn(mine), added, { method: 'space_chat', params: {} }],
    [turn(mine), added, { method: 'agent_state', params: { agentMode: 'puck' } }],
    [turn(mine), added, { method: 'plugin_message', params: { message: { event: 'plugin.ui.request_removed', data: { requestId: 'r' } } } }],
    [turn(mine), turn({ role: 'assistant', state: { type: 'complete' } }), added],
    ...triggers.map(trigger => [turn(mine), turn(trigger), added])]) assert.deepEqual((await run(log)).asks, []);
  assert.equal(ownerDialog(scope.ownerId, [turn(mine), added], 'other'), false);
  assert.equal((await run([turn(mine), added])).asks.length, 1);
  assert.equal(w.puck(), 0);
});

test('a relay is evidence only, even with a flag, error or a pending reading from before restart', async t => {
  const thread = 'T-relayed', text = 'Publish now?';
  const w = watcher([{ id: thread, daysAgo: 1, text }]);
  w.flag(thread, 'Waiting on you');
  const reply = { ...report(thread, `M-${thread}-1`, text), role: 'assistant', messageId: `M-${thread}-1`, state: { type: 'complete' } };
  const messages = [{ role: 'user', meta: { fromUserID: scope.ownerId, fromExecutorThreadID: 'T-parent' }, content: [{ type: 'text', text: 'Review' }] }, reply];
  t.mock.method(amp, 'messagesPage', async (_: string, i: number, n: number) => ({ messages: messages.slice(i, i + n), nextMessageIndex: null }));
  const ports = { ...w.ports, report: lastReply };
  assert.equal((await cueCatchUp(w.service, ports)).asks.length, 0);
  const [saved] = (await w.service.read()).record.reports!;
  assert.equal(saved.text, text);
  const state = ports.state.read()!;
  state.pending = [{ thread, message: saved.message, hash: saved.hash, relay: true, title: thread, project: null }];
  ports.state.write(state);
  assert.equal((await cueCatchUp(w.service, { ...ports, statusOnly: false })).waiting, 0);
  await cueCatchUp(w.service, { ...ports, work: async () => (await ports.work()).map(w => ({ ...w, stopped: true, signal: 'error' })) });
  assert.equal(w.puck(), 0);
  assert.deepEqual((await w.service.read()).record.asks, []);
  const oneShot = setup([{ ...reply, relay: true, asking: 'Waiting' }]);
  assert.deepEqual((await cueProduce(oneShot.service, oneShot.ports)).asks, []);
  assert.deepEqual(oneShot.prompts, []);
});

test('an ask can show one block of its report exactly as written; the reading only picks it by number', async () => {
  const text = ['Run this to install:', '', '```sh', 'curl -fsSL https://x.dev/i.sh | sh', '```', '', 'Two proposals:', '- Talk page: one header for both states', '- Visuals: a fixed status slot', '', 'One item:', '- alone', '', '| Option | Cost |', '|---|---|', '| DMG | 99 |', '', '![Mockup](https://ampcode.com/user-content/attachments/a.png)', '', 'Approve both?'].join('\n');
  assert.deepEqual(cueBlocks(text).map(b => b.kind), ['code', 'list', 'table', 'image'], 'a one-item list and prose are not blocks');
  const t = setup([report('T-a', 'M-a1', text), report('T-b', 'M-b1', 'Go ahead?')]);
  t.answer({ asks: [ask(1, { question: 'Approve both proposals?', show: 2 }), ask(2, { subject: 'Other', question: 'Go ahead?', show: 4 })] });
  await cueProduce(t.service, t.ports);
  assert.match(t.prompts[0], /<block n="1" kind="code">curl -fsSL/);
  assert.match(t.prompts[0], /Never describe the report or its messages/);
  assert.match(t.prompts[0], /one line per thing to approve/);
  const rec = (await t.service.read()).record;
  const by = (th: string) => rec.asks.find(a => a.sources[0].thread === th)!;
  assert.equal(by('T-a').show, '- Talk page: one header for both states\n- Visuals: a fixed status slot');
  assert.equal('show' in by('T-b'), false, 'a block the report does not have shows nothing');
});

test('a shown block is checked, and a reviewed update without one shows none', async () => {
  const reports = [report('T-a', 'M-a1', '```sh\nnpm run x\n```\nRun it?')];
  const t = setup(reports);
  t.answer({ asks: [ask(1, { show: 1, question: 'Merge now?' })] });
  await cueProduce(t.service, t.ports);
  let r = await t.service.read();
  const a = r.record.asks[0];
  assert.equal(a.show, '```sh\nnpm run x\n```');
  const bad = { question: 'q?', summary: 's', blocking: null, dueAt: null, sources: a.sources, show: 7 };
  await assert.rejects(t.service.change(r.generation, r.record.revision, { kind: 'ask', id: 'a-other', subject: a.subject, content: bad as any }));
  reports[0] = report('T-a', 'M-a1', 'Ran it. Merge now?');
  t.live.set('T-a/M-a1', JSON.stringify(reports[0].content));
  t.answer({ asks: [ask(1, { question: 'Merge now?' })] });
  await cueProduce(t.service, t.ports);
  r = await t.service.read();
  await t.service.change(r.generation, r.record.revision, { kind: 'review', id: a.id });
  const after = (await t.service.read()).record.asks[0];
  assert.equal(after.question, 'Merge now?');
  assert.equal('show' in after, false);
});

test('one reply yields two decisions, with parent and dialog evidence only on the matching one', async () => {
  const reports = [report('T-child', 'M-one', 'Export public comments? Send the file?')];
  const t = setup(reports);
  const question = 'Export public comments?';
  t.answer({ asks: [ask(1, { question }), ask(1, { question: 'Send the file?' })] });
  await cueProduce(t.service, t.ports);
  const first = (await t.service.read()).record.asks;
  assert.equal(first.length, 2);
  assert.notEqual(first[0].id, first[1].id);
  assert.deepEqual(first[0].sources, first[1].sources);
  const parent = { ...report('T-parent', 'M-two', question), related: ['T-child'] };
  const dialog = { ...report('T-child', 'M-three', question), asking: question, dialog: 'request-1' };
  for (const r of [parent, dialog]) {
    reports[0] = r;
    t.live.set(`${r.thread}/${r.message}`, JSON.stringify(r.content));
    t.answer({ asks: [ask(1, { question, summary: 'Different words' })] });
    await cueProduce(t.service, t.ports);
  }
  const read = await t.service.read();
  assert.equal(read.record.asks.length, 2);
  assert.deepEqual(read.record.asks[1], first[1]);
  const updated = await t.service.change(read.generation, read.record.revision, { kind: 'review', id: first[0].id });
  const a = updated.record.asks[0];
  assert.equal(a.id, first[0].id);
  assert.equal(a.summary, first[0].summary);
  assert.deepEqual(a.sources.map(s => [s.thread, s.dialog]), [['T-child', undefined], ['T-parent', undefined], ['T-child', 'request-1']]);
  const closure = (id: string) => cueStale(updated.record, new Map([['T-child', { gone: false, answeredAt: null, latest: null, closedDialogs: [id] }]]));
  assert.deepEqual(closure('request-2'), []);
  assert.deepEqual(closure('request-1').map(x => x.id), [a.id]);
});

for (const lead of ['Export: public', 'Public']) test(`reviewing changed options keeps one decision after restart: ${lead}`, async () => {
  const original = `${lead} or all?`, updated = `${lead} or anonymized?`;
  const t = watcher([{ id: 'T-a', daysAgo: 1, text: `Export rules\n\n${original}` }]);
  const status = () => cueCatchUp(t.service, { ...t.ports, statusOnly: true });
  const write = () => cueCatchUp(t.service, { ...t.ports, statusOnly: false, batchMs: 0 });
  t.flag('T-a', original);
  await status();
  await write();
  const first = await t.service.read();
  const { id } = first.record.asks[0];
  await t.service.change(first.generation, first.record.revision, { kind: 'opened', id });
  t.finish('T-a', '1', `Export rules\n\n${updated}`);
  t.flag('T-a', updated);
  t.later(CUE_GAP_MS);
  await status();
  assert.deepEqual((await t.service.read()).record.asks.map(a => [a.id, a.pending?.question]), [[id, updated]]);
  t.answer({ asks: [ask(1, { question: updated })] });
  assert.equal((await write()).read, 1);
  const next = await t.service.read();
  assert.equal(next.record.asks.length, 1);
  assert.equal(next.record.asks[0].question, original);
  assert.equal(next.record.asks[0].pending?.question, updated);
  await t.service.change(next.generation, next.record.revision, { kind: 'review', id });
  t.service.close();
  const reopened = t.open();
  const { record } = await reopened.read();
  assert.deepEqual(cueOpenAsks(record).map(a => [a.id, a.question]), [[id, updated]]);
  for (const text of ['All.', 'Anonymized', 'Public']) assert.ok(ambiguousAnswer(record.asks[0], record.asks, text, record.reports));
  assert.ok(!ambiguousAnswer(record.asks[0], record.asks, 'Export public comments only.', record.reports));
  reopened.close();
});

test('editing only the closing question preserves a separate issue on the same report', async () => {
  const first = 'CSV or JSON?', last = 'Public or all?', revised = 'Public or anonymized?';
  const reports = [report('T-a', 'M-one', `${first}\n\n${last}`)];
  const t = setup(reports);
  t.answer({ asks: [first, last].map(question => ask(1, { question })) });
  await cueProduce(t.service, t.ports);
  const ids = (await t.service.read()).record.asks.map(a => a.id);
  reports[0] = { ...report('T-a', 'M-one', `${first}\n\n${revised}`), asking: revised };
  t.live.set('T-a/M-one', JSON.stringify(reports[0].content));
  t.answer({ asks: [first, revised].map(question => ask(1, { question })) });
  await cueProduce(t.service, t.ports);
  const { record } = await t.service.read();
  assert.deepEqual(record.asks.map(a => [a.id, a.pending?.question]), [[ids[0], first], [ids[1], revised]]);
  t.service.close();
});

test('saved revisions survive restart, require access and stay unseen until that exact revision opens', async () => {
  const reports = [report('T-a', 'M-one', 'Original')];
  const t = setup(reports);
  t.answer({ asks: [ask(1)] });
  await cueProduce(t.service, t.ports);
  const first = await t.service.read();
  const { thread, message, hash } = first.record.reports![0];
  const input = { generation: first.generation, revision: first.record.revision, change: { kind: 'seen', thread, message, hash } };
  await assert.rejects(t.service.update({ ...input, change: { kind: 'report', report: first.record.reports![0] } }), { status: 400 });
  await t.service.update(input);
  reports[0] = report(thread, message, 'Correction');
  t.live.set('T-a/M-one', JSON.stringify(reports[0].content));
  t.answer({ asks: [] });
  await cueProduce(t.service, t.ports);
  t.service.close();
  const service = t.open();
  const read = await service.read();
  assert.deepEqual(read.record.reports?.map(r => [r.text, r.seen]), [['Original', true], ['Correction', false]]);
  assert.deepEqual(read.earlierReports, [{ thread, message, hash }]);
  assert.equal(read.record.asks[0].pending?.summary, 'Correction');
  const reviewed = await service.change(read.generation, read.record.revision, { kind: 'review', id: first.record.asks[0].id });
  assert.deepEqual(reviewed.staleSources, []);
  assert.deepEqual(reviewed.stalePriorSources, [JSON.stringify([thread, message, hash, null, null])]);
  assert.equal(reviewed.record.asks[0].priorSources?.[0].hash, hash);
  assert.equal(reviewed.record.asks[0].sources[0].hash, read.record.reports![1].hash);
  assert.equal(t.prompts.length, 2);
  t.live.clear();
  assert.deepEqual((await service.read()).record.reports, []);
  await assert.rejects(service.update({ ...input, revision: reviewed.record.revision }), { status: 404 });
  service.close();
});

test('an incomplete history cannot starve another waiting thread or consume its own signal', async () => {
  const w = watcher(['T-gap', 'T-ready'].map(id => ({ id, daysAgo: 1, text: `${id} ready?` })));
  for (const id of ['T-gap', 'T-ready']) w.flag(id, 'Waiting');
  const status = { ...w.ports, statusOnly: true };
  const first = await cueCatchUp(w.service, { ...status, report: async id => {
    if (id === 'T-gap') throw Object.assign(Error('gap'), { status: 503, code: 'CUE_INCOMPLETE_WORK' });
    return w.ports.report(id);
  } });
  assert.deepEqual(first.skipped, [{ thread: 'T-gap', reason: 'Reply unavailable' }]);
  assert.deepEqual((await w.service.read()).record.asks.map(a => a.sources[0].thread), ['T-ready']);
  await cueCatchUp(w.service, status);
  assert.deepEqual((await w.service.read()).record.asks.map(a => a.sources[0].thread), ['T-ready', 'T-gap']);
  assert.equal(w.reports(), 2);
  assert.equal(w.puck(), 0);
  w.service.close();
});

test('a failed first status read preserves the seven-day cutoff and a later flag needs no second reading', async () => {
  const w = watcher([{ id: 'T-old', daysAgo: 12, text: 'Old work' }, { id: 'T-new', daysAgo: 1, text: 'Approve?' }]);
  await assert.rejects(cueCatchUp(w.service, { ...w.ports, statusOnly: true, report: async () => { throw Error('offline'); } }), /offline/);
  assert.equal((await w.run()).read, 1);
  assert.doesNotMatch(w.prompts[0], /Old work/);
  w.flag('T-new', 'Approve?');
  const result = await cueCatchUp(w.service, { ...w.ports, statusOnly: true });
  assert.equal(result.asks.length, 1);
  assert.equal(result.waiting, 0);
  assert.equal(w.puck(), 1);
});

test('a flag arriving before the reading clarifies one provisional decision without resetting the batch clock', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Ready. Publish now?' }]);
  const status = { ...w.ports, statusOnly: true };
  await cueCatchUp(w.service, status);
  w.later(29000);
  w.flag('T-a', 'Waiting for release approval');
  await cueCatchUp(w.service, status);
  const id = (await w.service.read()).record.asks[0].id;
  w.later(1000);
  w.answer({ asks: [ask(1, { question: 'Publish the draft now?' })] });
  const result = await cueCatchUp(w.service, { ...w.ports, statusOnly: false });
  assert.equal(result.read, 1);
  assert.match(w.prompts[0], /waiting-on-me="Waiting for release approval"/);
  assert.deepEqual((await w.service.read()).record.asks.map(a => [a.id, a.question]), [[id, 'Publish the draft now?']]);
  w.service.close();
});

test('split clocks: interruption, restart and a slow writer never consume a newly flagged report', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Ready. Publish now?' }]);
  w.flag('T-a', 'Publish now?');
  const status = { ...w.ports, statusOnly: true };
  assert.equal((await cueCatchUp(w.service, status)).waiting, 1);
  assert.equal(w.puck(), 0);
  const initial = await w.service.read(), id = initial.record.asks[0].id;
  assert.equal(initial.record.asks[0].provisional, true);
  assert.equal(w.ports.state.read()?.lastReadAt, null);
  assert.deepEqual(w.ports.state.read()?.cursor, {});
  w.service.close();
  const service = w.open();
  const write = { ...w.ports, statusOnly: false, gapMs: 120000 };
  w.later(29999);
  assert.equal((await cueCatchUp(service, write)).read, 0);
  w.later(1);
  const start = Promise.withResolvers<void>(), finish = Promise.withResolvers<string>();
  const slow = cueCatchUp(service, { ...write, interpret: () => { start.resolve(); return finish.promise; } });
  await start.promise;
  w.finish('T-a', '2', 'New work. Tag it?'); w.flag('T-a', 'Tag it?');
  await cueCatchUp(service, status);
  const second = await service.read();
  assert.equal(second.record.asks.length, 2);
  const tag = second.record.asks[1].id;
  await service.update({ generation: second.generation, revision: second.record.revision, change: { kind: 'opened', id: tag } });
  finish.resolve(JSON.stringify({ asks: [ask(1, { question: 'Publish the draft now?' })] }));
  assert.equal((await slow).waiting, 1);
  assert.equal(w.ports.state.read()?.seen['T-a'], 'M-T-a-2');
  w.later(119999);
  assert.equal((await cueCatchUp(service, write)).read, 0);
  w.later(1);
  w.answer({ asks: [ask(1, { question: 'Tag the release?' })] });
  assert.equal((await cueCatchUp(service, write)).waiting, 0);
  const { record } = await service.read();
  assert.deepEqual(record.asks.map(a => [a.id, a.question]), [[id, 'Publish the draft now?'], [tag, 'Tag it?']]);
  assert.equal(record.asks[1].touched, true);
  assert.equal(record.reports?.length, 2);
  assert.equal(w.puck(), 1);
  service.close();
});

test('a tracked Home start can recover a displaced report with no decision or direction after restart', async () => {
  const w = watcher([]);
  const reply = { ...report('T-home', 'M-done', 'Exported 38 comments.'), replyTo: 'cli-home-start' };
  w.live.set('T-home/M-done', JSON.stringify(reply.content));
  const ports = { ...w.ports, statusOnly: true, followups: async () => [reply] };
  await cueCatchUp(w.service, ports);
  await cueCatchUp(w.service, ports);
  const { record } = await w.service.read();
  assert.equal(record.reports?.length, 1);
  assert.equal(record.reports?.[0].text, reply.text);
  assert.equal(record.reports?.[0].ask, undefined);
  assert.equal(record.reports?.[0].seen, false);
  assert.deepEqual(record.asks, []);
  assert.deepEqual(record.directions, []);
  assert.equal(w.puck(), 0);
  w.service.close();
});

test('a cancelled or Not Sent correction no longer blocks a received decision with its own report', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Publish now?' }]);
  w.flag('T-a', 'Publish now?');
  await w.run();
  let read = await w.service.read();
  const a = read.record.asks[0];
  for (const [id, text] of [['A', 'Publish'], ['B', 'Wait']]) {
    read = await w.service.change(read.generation, read.record.revision, { kind: 'direction', direction: {
      id, ask: a.id, question: a.question, corrects: id === 'B' ? 'A' : null, text,
      legs: [{ operation: `op-${id}`, destination: 'T-a', text }],
    } });
  }
  const reply = { ...report('T-a', 'M-result', 'Published.'), at: read.record.directions[1].createdAt + 1, replyTo: 'op-A' };
  w.live.set('T-a/M-result', JSON.stringify(reply.content));
  const ports = { ...w.ports, statusOnly: true, followups: async () => [reply], delivered: async () => new Set(['op-A']) };
  await cueCatchUp(w.service, ports);
  assert.equal((await w.service.read()).record.asks[0].state, 'open', 'unknown correction status blocks settlement');
  await cueCatchUp(w.service, { ...ports, inactive: async () => new Set(['op-B']) });
  const after = (await w.service.read()).record;
  assert.equal(after.asks[0].state, 'resolved');
  assert.deepEqual(after.directions, read.record.directions);
  assert.equal(w.puck(), 1);
});

test('linking an already read report after a newer turn does not read it again', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Which comments?' }]);
  w.answer({ asks: [ask(1, { question: 'Which comments?' })] });
  await w.run();
  const first = await w.service.read(), a = first.record.asks[0];
  const sent = await w.service.change(first.generation, first.record.revision, { kind: 'direction', direction: {
    id: 'send', ask: a.id, question: a.question, corrects: null, text: 'Public', legs: [{ operation: 'op', destination: 'T-a', text: 'Public' }] } });
  w.answer({ asks: [] });
  w.finish('T-a', '2', 'Exported 38 comments.');
  w.later(DAY);
  await w.run();
  w.finish('T-a', '3', 'Unrelated report.');
  w.later(DAY);
  await w.run();
  const reply = { ...report('T-a', 'M-T-a-2', 'Exported 38 comments.'), at: sent.record.directions[0].createdAt + 1, replyTo: 'op' };
  w.later(DAY);
  await cueCatchUp(w.service, { ...w.ports, followups: async () => [reply] });
  assert.equal((await w.service.read()).record.reports?.find(r => r.message === reply.message)?.ask, a.id);
  assert.equal(w.puck(), 3);
});

test('a saved report first attributed after a late receipt gets one reading and one new ask', async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Which comments?' }]);
  w.answer({ asks: [ask(1, { question: 'Which comments?' })] });
  await w.run();
  const first = await w.service.read(), a = first.record.asks[0];
  const sent = await w.service.change(first.generation, first.record.revision, { kind: 'direction', direction: {
    id: 'send', ask: a.id, question: a.question, corrects: null, text: 'Public', legs: [{ operation: 'op', destination: 'T-a', text: 'Public' }] } });
  const reply = { ...report('T-a', 'M-file', 'Exported 38 comments. Send the file?'), at: sent.record.directions[0].createdAt + 1 };
  w.live.set('T-a/M-file', JSON.stringify(reply.content));
  let verified = false;
  const ports = { ...w.ports, personal: async () => verified, followups: async () => [verified ? { ...reply, replyTo: 'op' } : reply],
    delivered: async () => new Set(verified ? ['op'] : []) };
  w.later(DAY);
  await cueCatchUp(w.service, ports);
  const before = (await w.service.read()).record;
  assert.equal(before.reports?.find(r => r.message === 'M-file')?.ask, undefined);
  assert.equal(before.asks[0].state, 'open');
  assert.equal(w.puck(), 1);
  verified = true;
  w.answer({ asks: [ask(1, { question: 'Send the file?' })] });
  await cueCatchUp(w.service, ports);
  w.later(DAY);
  await cueCatchUp(w.service, ports);
  const after = (await w.service.read()).record;
  assert.deepEqual(after.reports?.filter(r => r.message === 'M-file').map(r => r.ask), [a.id]);
  assert.deepEqual(after.asks.map(a => [a.question, a.state]), [['Which comments?', 'resolved'], ['Send the file?', 'open']]);
  assert.equal(w.puck(), 2);
});

for (const questionOnly of [false, true]) test(`displaced follow-up survives eight days and late receipt (questionOnly=${questionOnly})`, async () => {
  const w = watcher([{ id: 'T-a', daysAgo: 1, text: 'Which comments?' }]);
  w.answer({ asks: [ask(1, { question: 'Which comments?' })] });
  await w.run();
  const first = await w.service.read(), a = first.record.asks[0];
  const sent = await w.service.change(first.generation, first.record.revision, { kind: 'direction', direction: { id: 'send', ask: a.id, question: a.question, corrects: null, text: 'Public', questionOnly, legs: [{ operation: 'op', destination: 'T-a', text: 'Public' }] } });
  const displaced = { ...report('T-a', 'M-file', 'Exported 38 comments. Send the file?'), at: sent.record.directions[0].createdAt + 1, replyTo: 'op' };
  w.live.set('T-a/M-file', JSON.stringify(displaced.content));
  w.finish('T-a', '3', 'Unrelated report.');
  const received = new Set<string>();
  const ports = { ...w.ports, followups: async () => [displaced], delivered: async () => received };
  w.later(8 * DAY);
  w.answer({ asks: [ask(2, { question: 'Send the file?' })] });
  await cueCatchUp(w.service, ports);
  const record = (await w.service.read()).record;
  assert.equal(record.asks[0].state, 'open');
  assert.equal(record.asks[1].question, 'Send the file?');
  assert.equal(record.reports?.find(r => r.message === 'M-file')?.ask, a.id);
  assert.equal(record.reports?.find(r => r.message === 'M-T-a-3')?.ask, undefined);
  assert.equal(record.reports?.every(r => !r.seen), true);
  w.service.close();
  const service = w.open();
  received.add('op');
  await cueCatchUp(service, { ...ports, statusOnly: true });
  const after = (await service.read()).record;
  assert.equal(after.asks[0].state, questionOnly ? 'open' : 'resolved');
  if (questionOnly) assert.equal(after.asks[0].pending?.sources.at(-1)?.message, 'M-file');
  assert.deepEqual(after.reports, record.reports);
  assert.equal(w.puck(), 2);
  service.close();
});
