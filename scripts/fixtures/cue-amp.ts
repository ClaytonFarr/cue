/** Loaded only in the disposable helper. No pass-through to Amp, ws clients, or the installed CLI. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { register } from 'node:module';

const home = process.env.HOME!;
assert.equal(process.env.AMP_API_KEY, 'fake-cue-only');
assert.equal(process.env.PATH, home);
const log = path.join(home, 'worker.jsonl');
const pin = path.join(home, 'pinned');
const pinned = fs.existsSync(pin) && fs.readFileSync(pin, 'utf8');
const owner = 'user_fixture', work = pinned === 'bundle' ? 'T-00000000-0000-0000-0000-000000000001' : 'T-comments';
const fail = (what: string): never => {
  console.error(`Unexpected external call: ${what}`);
  process.exit(2); // A caught error in a background task must still fail the test.
};
net.Socket.prototype.connect = () => fail('outbound socket');

const submitted = fs.existsSync(log);
const suggestions = fs.existsSync(path.join(home, 'suggestions'));
const direct = fs.existsSync(path.join(home, 'direct'));
const missingSender = fs.existsSync(path.join(home, 'missing-sender'));
const answer = path.join(home, 'answer.json');
const echo = fs.existsSync(answer) ? JSON.parse(fs.readFileSync(answer, 'utf8')) : {};
const at = Number(process.env.FIXTURE_START);
const iso = (time: number) => new Date(time).toISOString();
const question = 'Which comments should I export?';
const sibling = fs.existsSync(path.join(home, 'sibling')) ? 'Format: CSV or JSON?' : '';
const screen = fs.existsSync(path.join(home, 'screen'));
const summary = screen ? [
  'Review the public comments before export.',
  Array.from({ length: 32 }, (_, i) => `- Batch ${i + 1}: checked permissions.`).join('\n'),
  '38 public comments and 12 private comments.',
  ...(fs.existsSync(path.join(home, 'review-table')) ? ['| Group | Review |\n| --- | --- |\n| Public | Approved |\n| Private | Withheld |'] : []),
].join('\n\n') : sibling || '38 public comments and 12 private comments.';
const next = 'Should I send the file?';
const result = 'Exported 38 public comments.';
const message = (role: string, protocolMessageID: string, text: string, sentAt: number) => ({
  role, protocolMessageID, createdAt: iso(sentAt), state: { type: 'complete' }, content: [{ type: 'text', text }],
  meta: { sentAt, ...(role === 'user' && { fromUserID: owner }) },
});
function workerAnswer(id: string, text: string, sentAt: number) {
  const row = message('user', id, echo.text ?? text, sentAt);
  if (missingSender) delete row.meta.fromUserID;
  Object.assign(row.meta, echo.meta);
  return row;
}
const messages = [message('user', 'M-start', 'Prepare an export.', at - 120000),
  message('assistant', 'M-counts', `${summary}\n\n${question}`, at - 90000)];
if (pinned === 'unfinished') messages.push(message('user', 'M-later', 'Wait.', at));
const trigger = path.join(home, 'trigger.json');
if (fs.existsSync(trigger)) messages[0].meta = { sentAt: messages[0].meta.sentAt, ...JSON.parse(fs.readFileSync(trigger, 'utf8')) };
if (submitted) {
  const { messageId, content, sentAt } = JSON.parse(fs.readFileSync(log, 'utf8'));
  messages.push(workerAnswer(messageId, content[0].text, sentAt),
    message('assistant', 'M-file', `${result} ${next}`, sentAt + 1));
}
type HistoryRow = Omit<ReturnType<typeof message>, 'content'> & { content: Record<string, unknown>[] };
const histories = new Map<string, HistoryRow[]>([[work, messages]]);
const dialog = path.join(home, 'dialog.json');
if (fs.existsSync(dialog)) histories.set(work, [messages[0], { ...messages[1], content: [
  { type: 'text', text: 'The export has 38 public comments.' }, { type: 'text', hidden: true, text: 'hidden' },
  { type: 'tool_use', id: 'TU-export', name: 'export', input: { text: 'not visible' } },
] }]);
const pair = path.join(home, 'paired.json');
const paired: { ids: string[]; attributed: string; projects?: Record<string, string> } | undefined = fs.existsSync(pair) ? JSON.parse(fs.readFileSync(pair, 'utf8')) : undefined;
const candidates = paired?.ids ?? [work];
if (paired) {
  for (const id of paired.ids) {
    const opening = message('user', 'M-start', 'Prepare an export.', at - 120000);
    if (id !== paired.attributed) delete opening.meta.fromUserID;
    histories.set(id, [opening,
      { ...message('assistant', 'M-status', '', at - 110000), content: [{ type: 'tool_use', name: 'set_thread_status', id: 'TU-status', input: { waiting_on_input: true, status: question } }] },
      { ...message('user', 'M-result', '', at - 100000), meta: { sentAt: at - 100000 }, content: [{ type: 'tool_result', toolUseID: 'TU-status', run: { status: 'done' } }] },
      messages[1]]);
  }
}
let readings = 0;

globalThis.fetch = async (url, init) => {
  if (/^https:\/\/ampcode\.com\/puck\/avatars\/[\w-]+\/image$/.test(String(url)) && !init?.body) return new Response(null, { status: 404 });
  if (new Headers(init?.headers).get('authorization') !== 'Bearer fake-cue-only' || init?.redirect !== 'error') fail('unverified request');
  const body = JSON.parse(String(init?.body));
  if (fs.existsSync(path.join(home, 'inspection'))) {
    if (pinned) {
      if (body.method === 'listThreads') assert.deepEqual(body.params, { threadIDs: [work], limit: 1, offset: 0, includeArchived: false });
      else if (body.method === 'getThreadMessagesPage') assert.deepEqual(body.params, { thread: work, fromIndex: 0, limit: 500 });
      else if (body.method !== 'getUserInfo') fail('unexpected pinned request');
    } else if (!['getUserInfo', 'listThreads', 'listSidebarRecentThreads'].includes(body.method)) fail('unexpected inspection request');
    fs.appendFileSync(path.join(home, 'inspection'), body.method + '\n');
  }
  if (url === 'https://ampcode.com/api/thread-actors') {
    if (body.executorType === 'virtual' && body.agentMode === 'puck') {
      if (fs.existsSync(path.join(home, 'no-model'))) {
        fs.appendFileSync(path.join(home, 'refused.log'), 'refused\n');
        return Response.json({}, { status: 503 });
      }
      const threadId = `T-reading-${process.pid}-${++readings}`;
      histories.set(threadId, []);
      return Response.json({ threadId });
    }
    if (!histories.has(body.threadId)) fail('unknown actor');
    return Response.json({ wsToken: 'fake-actor' });
  }
  const { method, params } = body;
  if (url !== `https://ampcode.com/api/internal?${method}`) fail('unknown endpoint');
  const ok = (result: unknown) => Response.json({ ok: true, result });
  const updatedAt = iso(messages.at(-1)!.meta.sentAt);
  const override = path.join(home, 'sidebar.json');
  const thread = { id: work, title: 'Comments export', creatorUserID: owner, agentMode: 'smart', archived: false,
    ...(suggestions && { project: { id: 'atlas', name: 'Atlas' } }),
    visibility: 'private', multiplayerExpiresAt: null,
    created: at - 120000, updatedAt, v: paired ? 4 : messages.length, messageCount: paired ? 4 : messages.length };
  const candidate = (id: string) => ({ ...thread, id,
    ...(paired?.projects?.[id] && { project: { id: paired.projects[id].toLowerCase(), name: paired.projects[id] } }) });
  switch (method) {
    case 'listAgentModes': return ok([]);
    case 'markThreadRead': assert.equal(params.threadID, work); return ok({});
    case 'getUserInfo': return ok({ id: owner });
    case 'getAgentSettings': return ok({ settings: [] });
    case 'listAutomations': return ok({ automations: [] });
    case 'getThreadMetadata':
      if (params.thread === work) return ok(thread);
      if (params.thread !== 'T-space' || !params.includeStartedThreads) return fail('unexpected Space check');
      return ok(fs.existsSync(path.join(home, 'missing-members')) ? {} : { startedThreads: [] });
    case 'listThreads': return ok({ threads: (params.threadIDs ?? (fs.existsSync(path.join(home, 'space')) ? [...candidates, 'T-space'] : candidates)).map((id: string) => {
      if (pinned === 'foreign') return { ...thread, creatorUserID: 'user_elsewhere' };
      if (pinned === 'different') return { ...thread, id: 'T-other' };
      if (pinned === 'archived') return { ...thread, archived: true };
      if (id === 'T-space') return { ...thread, id, agentMode: 'project-puck', visibility: 'workspace', parentThreadID: 'T-hub' };
      if (!histories.has(id)) fail('unknown thread');
      return candidates.includes(id) ? candidate(id) : { id, creatorUserID: owner, agentMode: 'puck', archived: false, v: 0 };
    }) });
    case 'listSidebarRecentThreads': return ok({ recentThreads: candidates.map(id => ({ ...candidate(id),
      ...(fs.existsSync(path.join(home, 'linked')) && { origin: { sourceThreadID: 'T-outside-list' } }),
      statusMessage: { waitingOnInput: true, updatedAt, text: submitted ? next : question },
      meta: { lastUserMessageAt: messages.at(-2)!.createdAt, lastUserMessageBy: owner,
        lastKnownAgentState: { state: 'idle', messageID: messages.at(-1)!.protocolMessageID, updatedAt } },
      ...(fs.existsSync(override) && JSON.parse(fs.readFileSync(override, 'utf8'))),
    })), recentThreadsHasMore: false });
    case 'getThreadMessagesPage': {
      const history = histories.get(params.thread) ?? fail('unknown history');
      const end = params.fromIndex + params.limit;
      const page = history.slice(params.fromIndex, end);
      if (params.thread === work && !submitted && history[2] && page.includes(history[2])) {
        fs.writeFileSync(path.join(home, 'receipt.json'), JSON.stringify(history[2]));
      }
      // HTTP row keys coexist with the protocol IDs used by the socket.
      return ok({ messages: page.map((m, i) => ({ ...m, messageId: 41 + params.fromIndex + i })),
        nextMessageIndex: end < history.length ? end : null });
    }
    case 'updateThread':
      if (!params.thread.startsWith('T-reading-') || params.title !== 'Cue (background)') fail('unexpected rename');
      return ok({});
    default: return fail(method);
  }
};

// Keep the real ThreadSocket and server-side WebSocketServer. Replace only the outgoing actor client.
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (${direct} && ((specifier === './cue-discussion-service.ts' && context.parentURL?.includes('/server/')) ||
        (context.parentURL?.endsWith('/server/cue-discussion-service.ts') && ['./cue-preferences.ts', './cue-conversation.ts'].includes(specifier))))
      return { url: ${JSON.stringify(new URL('./cue-direct.ts', import.meta.url).href)}, shortCircuit: true };
    if (${suggestions} && specifier === './cue-discussion-service.ts' && context.parentURL?.includes('/server/'))
      return { url: ${JSON.stringify(new URL('./cue-suggestions.ts', import.meta.url).href)}, shortCircuit: true };
    if (specifier === 'ws' && context.parentURL?.endsWith('/amp/threadSocket.ts'))
      return { url: ${JSON.stringify(import.meta.url)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`));

export default class Actor extends EventEmitter {
  static OPEN = 1;
  readyState = 1;
  thread: string;
  constructor(url: string) {
    super();
    this.thread = new URL(url).searchParams.get('rvt-key')!;
    if (!histories.has(this.thread)) fail('unknown actor');
    queueMicrotask(() => this.emit('open'));
  }
  send(raw: string) {
    const { id, method, params } = JSON.parse(raw);
    if (method === 'client_append_user_msg') {
      const history = histories.get(this.thread)!;
      const sentAt = Date.now();
      const text = params.content[0].text;
      history.push(this.thread === work ? workerAnswer(params.messageId, text, sentAt) : message('user', params.messageId, text, sentAt));
      if (params.agentMode === 'puck') delete history.at(-1)!.meta.fromUserID;
      if (this.thread === work) {
        fs.appendFileSync(log, JSON.stringify({ thread: this.thread, ...params, sentAt }) + '\n');
      } else if (params.agentMode === 'puck' && text.startsWith('Cue discussion. Answer just the question in text.')) {
        const prompt = JSON.parse(text.slice(text.indexOf('\n') + 1));
        if (prompt.question !== 'Why exclude private comments?' || prompt.context !== `Selected text: 12 private comments\n${question}\n${summary}` || prompt.history?.length !== 0)
          fail('unexpected discussion context');
        fs.appendFileSync(path.join(home, 'puck.log'), 'discussion\n');
        history.push(message('assistant', 'M-discussion', 'The 12 private comments are not for public distribution.', sentAt));
      } else {
        if (params.agentMode !== 'puck' || !text.includes(submitted ? next : question)) fail('unexpected reading');
        fs.appendFileSync(path.join(home, 'puck.log'), 'reading\n');
        // A reading that misses the question cannot manufacture a passing flag test.
        const asks = sibling && !submitted ? [question, sibling].map(question => ({ report: 1, subject: 'Export', question, summary })) : [];
        history.push(message('assistant', 'M-reading', JSON.stringify({ asks }), sentAt));
      }
    } else if (method === 'executor_plugin_message' && this.thread === work && fs.existsSync(dialog)) {
      assert.equal(params.message.method, 'plugin.ui.respond');
      fs.appendFileSync(path.join(home, 'dialog-replies'), JSON.stringify(params.message.params) + '\n');
      this.emit('message', JSON.stringify({ method: 'plugin_message', params: { message: {
        event: 'plugin.ui.request_settled', data: { requestId: params.message.params.requestId },
      } } }));
    } else if (method !== 'client_resume') fail(method);
    else if (this.thread !== work && fs.existsSync(path.join(home, 'edit-on-resume'))) {
      messages[1].content[0].text = 'Corrected: no public comments.';
      fs.renameSync(path.join(home, 'edit-on-resume'), path.join(home, 'edited'));
    }
    queueMicrotask(() => {
      this.emit('message', JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
      if (method === 'client_resume') {
        this.emit('message', JSON.stringify({ method: 'agent_state', params: { state: 'idle', agentMode: this.thread === work ? 'smart' : 'puck' } }));
        this.emit('message', JSON.stringify({ method: 'queued_messages', params: { messages: [] } }));
        this.emit('message', JSON.stringify({ method: 'plugin_message', params: { message: { event: 'plugin.ui.snapshot', data: { requests: [] } } } }));
        if (this.thread === work && fs.existsSync(dialog)) {
          fs.appendFileSync(path.join(home, 'resumes.log'), 'resume\n');
          for (const event of JSON.parse(fs.readFileSync(dialog, 'utf8'))) this.emit('message', JSON.stringify(event));
        }
      }
    });
  }
  close() { this.terminate(); }
  terminate() { this.readyState = 3; this.emit('close', 1000); }
}
