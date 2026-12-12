import assert from 'node:assert/strict';
import test from 'node:test';
import { chatgptStream, PlanLimit, UnsafeOutput } from '../server/chatgpt-stream.ts';

const secret = 'private-fixture';
const limit = 'subscription_sharing_usage_limit_exceeded';
const frame = (type: string, fields = {}) => `data: ${JSON.stringify({ type, ...fields })}\n\n`;
const delta = (delta: string) => frame('response.output_text.delta', { delta });
const message = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const complete = (text: string, fields = {}) => frame('response.completed', {
  response: { id: 'r1', model: 'model', status: 'completed', output: [message(text)], ...fields },
});
const failure = (code: string) => frame('response.failed', { response: { error: { code, message: secret } } });

async function collect(input: string | Response | typeof fetch) {
  let calls = 0;
  const request: typeof fetch = async (...args) => {
    calls++;
    if (typeof input === 'function') return input(...args);
    return typeof input === 'string' ? new Response(input) : input;
  };
  const parts = [];
  try {
    for await (const part of chatgptStream(request, secret, 'model', 'question', new AbortController().signal)) parts.push(part);
    return parts;
  } finally { assert.equal(calls, 1); }
}

test('one text-only POST, byte-split UTF-8, CRLF, comments, multiline data, no reasoning or duplicate final text', async () => {
  const text = 'Hi 🌎';
  const stream = ': keepalive\n\n' + frame('response.created', { response: { id: 'r1' } })
    + frame('response.reasoning_summary_text.delta', { delta: secret })
    + frame('response.output_item.added', { item: message('') })
    + 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta",\ndata:"delta":"Hi "}\n\n'
    + delta('🌎') + frame('response.output_text.done', { text })
    + frame('response.output_item.done', { item: message(text) })
    + complete(text, { output: [{ type: 'reasoning' }, message(text)] }) + 'data: [DONE]\n\n';
  const output = await collect(async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), `Bearer ${secret}`);
    assert.equal(headers.get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(String(init.body)), {
      model: 'model', input: [{ role: 'user', content: 'question' }], store: false, stream: true,
    });
    return new Response(new ReadableStream({ start(controller) {
      for (const byte of new TextEncoder().encode(stream.replaceAll('\n', '\r\n'))) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } }));
  });
  assert.deepEqual(output, ['Hi ', '🌎']);
  assert.deepEqual(await collect(delta('ok') + complete('ok')), ['ok']);
});

test('only exact structured plan limits qualify; late failures preserve outputStarted', async () => {
  const limited = (started: boolean) => (error: unknown) => error instanceof PlanLimit && error.outputStarted === started && !error.message.includes(secret);
  await assert.rejects(collect(Response.json({ error: { code: limit, message: secret } }, { status: 429 })), limited(false));
  await assert.rejects(collect(delta('') + failure(limit)), limited(false));
  await assert.rejects(collect(delta('partial') + failure(limit)), limited(true));
  await assert.rejects(collect(frame('response.output_item.added', { item: message('partial') }) + failure(limit)), limited(true));
  await assert.rejects(collect(frame('error', { code: limit })), limited(false));
});

test('tool events, mixed output, unknown items and refusal are never accepted as text', async () => {
  const item = { type: 'function_call', arguments: secret };
  for (const stream of [
    frame('response.output_item.added', { item }), frame('response.output_item.done', { item }),
    frame('response.function_call_arguments.delta', { delta: secret }), frame('response.web_search_call.in_progress'),
    frame('response.refusal.delta', { delta: secret }), complete('ok', { output: [message('ok'), item] }),
    complete('ok', { output: [{ type: 'new_tool' }] }),
  ]) await assert.rejects(collect(delta('ok') + stream), UnsafeOutput);
});

test('truncation, mismatches, ordinary errors and near-limit codes fail without leaking upstream details', async () => {
  const ordinary = (error: unknown) => error instanceof Error && error.constructor === Error && !error.stack?.includes(secret) && !error.cause;
  for (const tail of [
    '', 'data: [DONE]\n\n', `data: ${secret}\n\n`, complete('ok').trimEnd(), complete('wrong'),
    complete('ok', { status: 'incomplete' }), complete('ok', { model: 'other' }), complete('ok') + failure(limit),
    frame('response.created', { response: { id: 'other' } }) + complete('ok'), 'event: error\n' + complete('ok'),
    frame('response.output_text.done', { text: 'k' }) + complete('ok'), frame('response.incomplete') + complete('ok'),
    failure(limit + '_other'), failure('subscription_sharing_usage_unavailable'), frame('error', { message: limit }),
  ]) await assert.rejects(collect(delta('ok') + tail), ordinary);
  await assert.rejects(collect(Response.json({ error: { message: limit, code: secret } }, { status: 429 })), ordinary);
  await assert.rejects(collect(async () => { throw new Error(secret); }), ordinary);
  await assert.rejects(collect(new Response(new ReadableStream({ start(c) { c.error(new Error(secret)); } }))), ordinary);
});

test('yields before EOF and releases the reader on cancellation', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const request = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(delta('first') + delta('second'))); },
    cancel() { cancelled = true; },
  }));
  const stream = chatgptStream(request, secret, 'model', 'question', controller.signal);
  assert.deepEqual(await stream.next(), { value: 'first', done: false });
  controller.abort(new Error(secret));
  await assert.rejects(stream.next(), { name: 'AbortError', message: 'Request aborted.' });
  assert.ok(cancelled);
});
