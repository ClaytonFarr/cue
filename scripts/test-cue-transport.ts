import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { amp } from '../server/amp/internal.ts';
import { ThreadSocket, threadSocket } from '../server/amp/threadSocket.ts';
import { CoordinatorJournal } from '../server/coordinator-journal.ts';
import { CoordinatorOperations } from '../server/coordinator-operations.ts';
import { cueSourceHash, type CueAsk } from '../server/cue-store.ts';
import { cueTransport, history } from '../server/cue-transport.ts';

const thread = 'T-work', owner = 'owner', mid = 'M-send', text = '  Publish A.\n';
const answer = { role: 'user', protocolMessageID: mid, meta: { fromUserID: owner }, content: [{ type: 'text', text }] };
const prompt = { ...answer, protocolMessageID: 'M-start' };
const report = { role: 'assistant', messageId: 'M-report', state: { type: 'complete' }, content: [{ type: 'text', text: 'A or B?' }] };
const source = { thread, message: report.messageId, hash: cueSourceHash(JSON.stringify(report.content)) };
const ask: CueAsk = { id: 'ask', subject: 'subject', question: 'Which?', summary: 'Plan', state: 'open', pending: null,
  blocking: null, dueAt: null, sources: [source], outcome: null, openedAt: 1, updatedAt: 1, returnAt: null };
const event = (method: string, params: unknown) => ({ method, params });
const plugin = (name: string, data: unknown) => event('plugin_message', { message: { event: `plugin.ui.${name}`, data } });
const queue = (...keys: string[]) => event('queued_messages', { messages: keys.map(messageId => ({ queuedMessage: { messageId } })) });
const idle = event('agent_state', { state: 'idle', agentMode: 'smart' }), replay = event('message_added', { message: report });
const dialogs = plugin('snapshot', { requests: [] });
const request = { requestId: 'r', status: 'pending' };
const transport = cueTransport(owner);
const operation = 'M-operation';
const ready = (prior: string | null = null) => transport.ready(thread, ask, prior ? { messageId: prior, text } : null, operation);
const receipt = () => transport.receipt(thread, mid, text);
const absence = () => transport.absence(thread, mid, text);

// Keep the real socket log and queueState reducer. Replace only connection and HTTP.
function offline(t: TestContext) {
  const socket = threadSocket(thread);
  socket.resumed = true;
  socket.log = [replay, idle, dialogs, queue()];
  t.mock.method(ThreadSocket.prototype, 'call', async function(this: ThreadSocket, fn: (s: ThreadSocket) => unknown) {
    assert.equal(this.threadId, thread);
    return fn(this);
  });
  const rows: unknown[] = [prompt, report];
  const read = t.mock.method(amp, 'messagesPage', async (work: string, from: number, limit: number) => {
    assert.equal(work, thread);
    assert.equal(limit, 500);
    return { messages: rows.slice(from, from + 1), nextMessageIndex: from + 1 < rows.length ? from + 1 : null };
  });
  return { socket, rows, read };
}

test('a contradictory claim overrides matching ordinary turns on both feeds', async t => {
  const { rows, socket } = offline(t);
  const prior = { ...prompt, state: { type: 'complete' }, meta: { sentAt: 123 } };
  rows[0] = prior;
  socket.log.unshift(event('message_added', { message: prior }));
  assert.equal(await ready(), true);
  const guarded = cueTransport(owner, (_, row) => row.protocolMessageID === 'M-start' ? 'conflict' : undefined);
  assert.equal(await guarded.ready(thread, ask, null, operation), false);
});

test('the exact authorized history row wins even if the socket says moving or has no queue', async t => {
  const { rows, read, socket } = offline(t);
  rows.push(answer);
  socket.log.push(event('message_added', { message: answer }));
  assert.equal(socket.queueState(mid), 'moving');
  assert.equal(await receipt(), true);
  assert.deepEqual(read.mock.calls.map(c => c.arguments[1]), [0, 1, 2]);
  assert.equal(await absence(), 'present');
  socket.log = [];
  assert.equal(await absence(), 'present');
  rows[2] = { ...answer, messageId: mid, protocolMessageID: undefined };
  assert.equal(await receipt(), true);
});

test('integer row keys cannot replace protocol identity or prove authorship', async t => {
  const { rows } = offline(t);
  rows[0] = { ...prompt, messageId: 53 };
  rows.push({ ...answer, messageId: 54 });
  assert.equal(await receipt(), true);
  assert.equal(await absence(), 'present');
  assert.deepEqual([...(await history(thread)).keys()], ['M-start', 'M-report', mid]);
  rows[2] = { ...answer, messageId: 54, meta: {} };
  assert.equal(await receipt(), 'unattributed');
  assert.equal(await absence(), 'unattributed');
  assert.equal(await ready(mid), false);
  for (const patch of [{ messageId: 53 }, { messageId: 1.5 }, { protocolMessageID: undefined }]) {
    rows[2] = { ...answer, messageId: 54, ...patch };
    await assert.rejects(history(thread));
    assert.equal(await receipt(), false);
    await assert.rejects(absence());
  }
});

test('ID collisions, missing identity, relays, schedules and altered content are neither proof nor absence', async t => {
  const { rows } = offline(t);
  for (const patch of [{ role: 'assistant' }, { meta: { fromUserID: null } }, { meta: { fromUserID: 'teammate' } },
    ...[{ fromExecutorThreadID: 'T-parent' }, { fromToolUseID: 'tool' }, { fromAutomation: true },
      { fromSubagentToolUseID: 'sub' }, { fromPuck: true }, { generatedByPlugin: true }].map(meta => ({ meta: { ...answer.meta, ...meta } })),
    { content: [{ type: 'text', text: text.trim() }] }, { content: [{ type: 'text', text, hidden: true }] },
    { content: [...answer.content, ...answer.content] }, { messageId: 'M-conflict' }]) {
    rows[2] = { ...answer, ...patch };
    assert.equal(await receipt(), false);
    await assert.rejects(absence());
  }
  rows.splice(2, 1, answer, answer);
  assert.equal(await receipt(), false);
  await assert.rejects(absence());
});

test('queue-only, moving and late arrivals prevent absence; unrelated entries do not', async t => {
  const { socket, read } = offline(t);
  socket.log.push(queue('M-other'));
  assert.equal(await absence(), 'absent');
  socket.log.push(queue(mid));
  assert.equal(await absence(), 'queued');
  read.mock.mockImplementationOnce(async () => { throw new Error('page unavailable'); });
  assert.equal(await absence(), 'queued', 'a sighting resets the silence clock even when history fails');
  socket.log.push(event('queued_message_dequeued', { queuedMessageId: mid }));
  assert.equal(await absence(), 'queued');
  socket.log.push(event('queued_message_removed', { queuedMessageId: mid }));
  assert.equal(await absence(), 'absent');
  read.mock.mockImplementationOnce(async () => {
    socket.log.push(event('queued_message_added', { message: { batchId: mid } }));
    return { messages: [report], nextMessageIndex: null };
  });
  assert.equal(await absence(), 'queued');
});

test('transient target movement during a successful or failed page resets silence, not unrelated churn', async t => {
  const { socket, read } = offline(t);
  for (const failed of [false, true]) for (const sighting of [queue(mid),
    event('queued_message_added', { message: { batchId: mid } }), event('queued_message_dequeued', { queuedMessageId: mid }),
    event('message_added', { message: answer })]) {
    read.mock.mockImplementationOnce(async () => {
      socket.log.push(sighting, event('queued_message_removed', { queuedMessageId: mid }));
      if (failed) throw Error('page unavailable');
      return { messages: [report], nextMessageIndex: null };
    });
    assert.equal(await absence(), 'queued');
    assert.equal(await absence(), 'absent', 'old events must not renew the margin forever');
  }
  read.mock.mockImplementationOnce(async () => {
    socket.log.push(queue('M-other'), queue());
    return { messages: [report], nextMessageIndex: null };
  });
  await assert.rejects(absence());
  read.mock.mockImplementationOnce(async () => {
    socket.log.push(queue(mid), event('queued_message_removed', { queuedMessageId: mid }));
    return { messages: [answer], nextMessageIndex: null };
  });
  assert.equal(await absence(), 'present');
});

test('transient movement restarts the real journal margin and two-absence window without replay', async t => {
  const { socket, read, rows } = offline(t);
  const start = Date.now(), ownerId = 'user_transport';
  t.mock.timers.enable({ apis: ['Date'], now: start });
  mkdirSync('.amp/in/orb-backup', { recursive: true });
  const home = mkdtempSync('.amp/in/orb-backup/transport-');
  const journal = new CoordinatorJournal(home,
    { ownerId, kind: 'personal', helperId: 'transport-test', base: '/' });
  const sent: string[] = [];
  const ops = new CoordinatorOperations(journal, { check() {}, recipient: async () => true, source: async () => true }, {
    ...cueTransport(ownerId), create: async () => assert.fail(), send: async (_, id) => { sent.push(id); },
  }, { profile: 'cue-direction' });
  t.after(() => { ops.close(); rmSync(home, { recursive: true }); });
  ops.acknowledge(journal.generation);
  const { id, messageId } = await ops.reserve({ id: crypto.randomUUID(), topic: crypto.randomUUID(), recipient: thread, text, source: null });
  await ops.dispatch(id);
  const settle = async (ms: number) => {
    t.mock.timers.setTime(start + ms);
    return ops.settle(id, text, true);
  };
  await settle(600000);
  assert.equal(journal.get(id)?.absentAt, start + 600000);
  read.mock.mockImplementationOnce(async () => {
    socket.log.push(queue(messageId), event('queued_message_removed', { queuedMessageId: messageId }));
    throw Error('page unavailable');
  });
  assert.equal(await settle(720000), 'queued');
  assert.equal(await settle(1319999), 'too-soon');
  assert.equal(journal.get(id)?.absentAt, null);
  assert.equal(await settle(1320000), 'too-soon');
  assert.equal(journal.get(id)?.absentAt, start + 1320000);
  assert.equal(await settle(1439999), 'too-soon');
  assert.equal(await settle(1440000), 'absent');
  assert.equal(journal.get(id)?.notSent, 1);
  await ops.dispatch(id);
  rows.push({ ...answer, protocolMessageID: messageId, meta: { fromUserID: ownerId } });
  assert.equal(await settle(1440001), 'received');
  assert.deepEqual(sent, [messageId]);
});

test('no absence on a disconnected, replaced, missing or malformed snapshot or an incomplete page chain', async t => {
  const { socket, read } = offline(t);
  for (const log of [[], [event('queued_messages', {})], [event('queued_messages', { messages: [{}] })],
    [event('queued_messages', { messages: [], openConversationBatchId: 'moving' })]]) {
    socket.log = log;
    await assert.rejects(absence());
  }
  socket.log = [queue()];
  socket.resumed = false;
  await assert.rejects(absence());
  socket.resumed = true;
  read.mock.mockImplementationOnce(async () => { socket.log = [queue()]; return { messages: [report], nextMessageIndex: null }; });
  await assert.rejects(absence());
  for (const nextMessageIndex of [0, 2]) {
    read.mock.mockImplementationOnce(async () => ({ messages: [report], nextMessageIndex }));
    await assert.rejects(absence());
  }
  read.mock.mockImplementationOnce(async () => { throw new Error('offline'); });
  await assert.rejects(absence());
});

test('ready refuses missing, shared or generated prompts even when the report and owner match', async t => {
  const { rows, socket } = offline(t);
  rows.shift();
  assert.equal(await ready(), false);
  for (const meta of [{}, { fromUserID: 'other' }, ...[{ fromExecutorThreadID: 'T-parent' }, { fromToolUseID: 'tool' },
    { fromAutomation: true }, { fromPuck: true }, { generatedByPlugin: true }].map(m => ({ ...prompt.meta, ...m }))]) {
    const other = { ...prompt, protocolMessageID: 'M-other', meta };
    for (const history of [[other, prompt], [prompt, other]]) {
      rows.splice(0, rows.length, ...history, report);
      assert.equal(await ready(), false, JSON.stringify(history));
      assert.throws(() => transport.checkAppend(socket, operation));
    }
    rows.splice(0, rows.length, prompt, report);
    socket.log.unshift(event('message_added', { message: other }));
    assert.equal(await ready(), false);
    socket.log.shift();
  }
  rows.splice(1, 0, { role: 'user', messageId: 'M-tools', content: [{ type: 'tool_result' }] });
  assert.equal(await ready(), true);
});

test('ready requires current evidence on both histories, a safe agent and no fresh reply or edit', async t => {
  const { socket, rows, read } = offline(t);
  assert.equal(await ready(), true);
  for (const change of [{ content: [] }, { state: { type: 'streaming' } }, { role: 'user' }]) {
    rows[1] = { ...report, ...change };
    assert.equal(await ready(), false);
  }
  rows[1] = report;
  const newer = { ...report, messageId: 'M-new' };
  rows.push(newer);
  assert.equal(await ready(), false);
  rows.pop();
  for (const extra of [event('message_added', { message: newer }), event('agent_state', { state: 'working' }),
    event('message_added', { message: { ...report, content: [] } }), event('agent_state', { state: 'idle', agentMode: 'project-puck' }),
    event('thread_truncated', { truncateFromMessage: report.messageId }), event('delta', { messageId: 'M-new' })]) {
    socket.log.push(extra);
    assert.equal(await ready(), false);
    socket.log.pop();
  }
  read.mock.mockImplementationOnce(async () => { socket.log.push(replay); return { messages: [report], nextMessageIndex: null }; });
  assert.equal(await ready(), false);
  assert.equal(await transport.ready(thread, { ...ask, sources: [{ ...source, dialog: 'r' }] }, null, operation), false);
  assert.equal(await transport.ready(thread, { ...ask, sources: [{ ...source, thread: 'T-other' }] }, null, operation), false);
});

test('hold until the live request actually closes and both snapshots exist', async t => {
  const { socket } = offline(t);
  for (const events of [[dialogs], [queue()], [queue(), plugin('snapshot', { requests: [request] })],
    [queue(), dialogs, plugin('request_added', { request }), plugin('request_removed', { requestId: 'wrong' })]]) {
    socket.log = [replay, idle, ...events];
    assert.equal(await ready(), false);
  }
  socket.log.push(plugin('request_settled', { request }));
  assert.equal(await ready(), true);
});

test('contradictory closures and duplicate pending IDs need a fresh dialog snapshot', async t => {
  const { socket } = offline(t);
  for (const name of ['request_removed', 'request_settled']) {
    const pending = plugin('snapshot', { requests: [request] });
    const closed = plugin(name, { requestId: request.requestId });
    for (const events of [[pending, plugin(name, { requestId: request.requestId, request: { requestId: 'other' } })],
      [plugin('snapshot', { requests: [request, request] }), closed], [pending, plugin('request_added', { request }), closed]]) {
      socket.log = [replay, idle, queue(), ...events];
      assert.equal(await ready(), false);
      assert.throws(() => transport.checkAppend(socket, operation));
      socket.log.push(dialogs);
      assert.equal(await ready(), true);
    }
    for (const data of [{ request }, { requestId: request.requestId }, { requestId: request.requestId, request }]) {
      socket.log = [replay, idle, queue(), pending, plugin(name, data)];
      assert.equal(await ready(), true);
    }
  }
});

test('dependent delivery requires the owner predecessor, in order and out of the queue', async t => {
  const { rows, socket } = offline(t);
  assert.equal(await ready(mid), false);
  rows.unshift(answer);
  assert.equal(await ready(mid), false);
  rows.shift();
  rows.push({ ...answer, meta: { fromUserID: 'other' } });
  assert.equal(await ready(mid), false);
  rows[2] = answer;
  socket.log.push(queue(mid));
  assert.equal(await ready(mid), false);
  socket.log.push(event('queued_message_dequeued', { queuedMessageId: mid }));
  assert.equal(await ready(mid), false);
  socket.log.push(event('message_added', { message: answer }));
  assert.equal(await ready(mid), true);
  const edited = { ...answer, content: [{ type: 'text', text: 'Do not publish.' }] };
  rows[2] = edited;
  socket.log[socket.log.length - 1] = event('message_added', { message: edited });
  assert.equal(await ready(mid), false, 'agreement between feeds is not agreement with the saved answer');
});

test('an intervening human answer in either read holds delivery, even alongside a validated predecessor', async t => {
  const { socket, rows } = offline(t);
  rows.push(answer);
  assert.deepEqual([...(await history(thread)).keys()], [prompt.protocolMessageID, report.messageId, mid]);
  assert.equal(await ready(), false);
  assert.equal(await ready(mid), false, 'HTTP alone cannot authorize a correction');
  rows.pop();
  socket.log.push(event('message_added', { message: answer }));
  assert.equal(await ready(), false);
  assert.equal(await ready(mid), false, 'replay alone cannot authorize a correction');
  rows.push(answer);
  assert.equal(await ready(mid), true);
  const extra = { ...answer, protocolMessageID: 'M-other' };
  rows.push(extra);
  assert.equal(await ready(mid), false);
  rows.pop();
  socket.log.push(event('message_added', { message: extra }));
  assert.equal(await ready(mid), false);
  assert.throws(() => transport.checkAppend(socket, operation), 'failed recheck revokes older approval');
});

test('append approval is synchronous, per operation, per transport and consumed once', async t => {
  const { socket } = offline(t);
  assert.equal(await ready(), true);
  assert.equal(await transport.ready(thread, ask, null, 'M-second'), true);
  assert.throws(() => transport.checkAppend(socket, 'M-unknown'));
  assert.throws(() => cueTransport(owner).checkAppend(socket, operation));
  assert.equal(transport.checkAppend(socket, operation), undefined);
  assert.throws(() => transport.checkAppend(socket, operation));
  assert.doesNotThrow(() => transport.checkAppend(socket, 'M-second'));
});

test('a slower check cannot restore approval after a newer refusal', async t => {
  const { socket } = offline(t);
  const first = ready();
  assert.equal(await transport.ready(thread, { ...ask, state: 'resolved' }, null, operation), false);
  assert.equal(await first, false);
  assert.throws(() => transport.checkAppend(socket, operation));
});

test('mode must be known and unchanged independently of the replay length', async t => {
  const { socket } = offline(t);
  assert.equal(await ready(), true);
  t.mock.method(socket, 'mode', () => 'deep');
  assert.throws(() => transport.checkAppend(socket, operation));
  t.mock.method(socket, 'mode', () => null);
  assert.equal(await ready(), false);
});

test('dialog, queue, mode, human answer and replay changes invalidate approval before append', async t => {
  const { socket } = offline(t);
  for (const events of [[plugin('request_added', { request })], [queue(mid)], [queue(mid), queue()],
    [event('agent_state', { state: 'idle', agentMode: 'deep' })], [event('message_added', { message: answer })],
    [event('delta', { messageId: 'M-stream' })], [event('thread_truncated', {})]]) {
    assert.equal(await ready(), true);
    socket.log.push(...events);
    assert.throws(() => transport.checkAppend(socket, operation));
    socket.log.splice(-events.length);
    assert.throws(() => transport.checkAppend(socket, operation), 'failure consumes approval');
  }
});

test('a replacement socket or a new resume on the same socket must be checked again', async t => {
  const { socket } = offline(t);
  assert.equal(await ready(), true);
  const other = new ThreadSocket(thread);
  other.log = socket.log;
  other.resumed = true;
  assert.throws(() => transport.checkAppend(other, operation));
  assert.throws(() => transport.checkAppend(socket, operation));
  assert.equal(await ready(), true);
  socket.log = [...socket.log];
  assert.throws(() => transport.checkAppend(socket, operation));
  assert.equal(await ready(), true);
  socket.resumed = false;
  assert.throws(() => transport.checkAppend(socket, operation));
});
