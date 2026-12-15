import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { codexTurn, orderedMessages, selectCodexModel } from '../server/codex-agent.ts';
import { proveProposal } from './model-proof.ts';

test('a tool call racing the turn reply waits for its identity, or is discarded on error', async () => {
  const thread = {id:2, result:{}}, started = {method:'turn/started'}, call = {id:3, method:'item/tool/call'};
  const turn = {id:3, result:{turn:{id:'bound'}}}, failure = {id:3, error:{code:-1}};
  async function replay(...events: object[]) {
    async function* lines() { for (const event of events) yield JSON.stringify(event); }
    const messages = [];
    for await (const event of orderedMessages(lines())) messages.push(event);
    return messages;
  }
  assert.deepEqual(await replay(thread, started, call, turn), [thread, turn, started, call]);
  assert.deepEqual(await replay(thread, started, call, failure), [thread, failure]);
  assert.deepEqual(await replay(thread, started, call), [thread]);
});

test('select only a listed, tested Codex model in catalog order', () => {
  const models = [{ visibility:'list', slug:'gpt-6.2-sol' }, { visibility:'hide', slug:'gpt-5.4' }, {visibility:'list', slug:'private fixture'}];
  assert.throws(() => selectCodexModel({models}), { message:'Codex turn failed: no tested model listed (recognized: gpt-6.2-sol)' });
  assert.throws(() => selectCodexModel({data:[]}), /invalid model catalog/);
  models.push({ visibility:'list', slug:'gpt-5.4-mini' }, { visibility:'list', slug:'gpt-5.4' });
  assert.equal(selectCodexModel({models}), 'gpt-5.4-mini');
});

/** Real pinned app-server over stdio. Only the model is a loopback fixture. */
for (const name of ['propose', 'mini', 'send', 'other namespace', 'duplicate', 'failed']) test(`Codex tool boundary: ${name}`, async t => {
  const model = name === 'mini' ? 'gpt-5.4-mini' : 'gpt-5.4';
  const bodies: any[] = [], authorizations: string[] = [], paths: string[] = [];
  let label = '';
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    bodies.push(JSON.parse(data));
    paths.push(req.url!);
    authorizations.push(req.headers.authorization ?? '');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type: string, fields: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const id = `resp_${bodies.length}`;
    event('response.created', { response: { id, status: 'in_progress' } });
    if (name === 'failed') {
      event('response.failed', {response:{id,status:'failed',error:{code:'invalid_request_error',message:'sensitive fixture'}}});
    } else {
      const item = bodies.length === 1 || name === 'duplicate' && bodies.length === 2
        ? { type:'function_call', id:'fc_'+id, namespace:name === 'other namespace' ? 'other' : 'cue', name:name === 'send' ? 'send' : 'propose',
          call_id:'call_'+id, arguments:JSON.stringify({intent:'answer',text:'Friday.'}) }
        : { type:'message', id:'msg_'+id, role:'assistant', phase:'final_answer', content:[{ type:'output_text', text:label }] };
      event('response.output_item.added', { output_index:0, item });
      event('response.output_item.done', { output_index:0, item });
      event('response.completed', {response:{ id, status:'completed', output:[item] }});
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const calls: unknown[] = [];
  const result = proveProposal((text, propose) => codexTurn({ port: address.port }, model, text, async args => {
    calls.push(args);
    label = await propose(args);
    return label;
  }, AbortSignal.timeout(15_000)));
  if (name === 'propose' || name === 'mini') {
    await result;
    assert.deepEqual(calls, [{ intent:'answer', text:'Friday.' }]);
    assert.equal(bodies.length, 2);
    assert.ok(JSON.stringify(bodies[1].input).includes(label));
  } else {
    await assert.rejects(result, { message: 'Codex turn failed: ' + (name === 'failed' ? 'provider error: other' : name === 'duplicate' ? 'duplicate proposal' : 'unexpected tool') });
    assert.equal(bodies.length, name === 'duplicate' ? 2 : 1);
    assert.equal(calls.length, name === 'duplicate' ? 1 : 0);
  }
  assert.ok(bodies.length);
  for (const [i, body] of bodies.entries()) {
    assert.equal(paths[i], '/v1/responses');
    assert.equal(authorizations[i], 'Bearer synthetic');
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.ok(!body.input.some((i: any) => i.type === 'additional_tools'));
    assert.deepEqual(body.tools.map((ns: any) => [ns.name, ns.tools.map((t: any) => t.name)]), [['message_user',['request_user_input']],['cue',['propose']]]);
  }
});
