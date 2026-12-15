import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { codexTurn, orderedMessages, selectCodexModel } from '../server/codex-agent.ts';
import { codexRequests } from '../server/codex-requests.ts';
import { proveProposal } from './model-proof.ts';

test('only the current child and its one matching result can reach the provider', async t => {
  let received = 0;
  const server = createServer((req, res) => { received++; req.resume(); res.end('ok'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  for (const mode of ['early', 'wrong id', 'wrong result', 'valid']) {
    const gate = await codexRequests({port:address.port}, 'gpt-6.2-sol', AbortSignal.timeout(5000));
    t.after(() => gate.close());
    const post = async (input: object[], token = gate.token) => {
      const response = await fetch(gate.base + '/responses', {method:'POST', headers:{authorization:`Bearer ${token}`},
        body:JSON.stringify({model:'gpt-6.2-sol', store:false, stream:true, input})});
      await response.text();
      return response.status;
    };
    const before = received;
    assert.equal(await post([], 'wrong'), 403);
    assert.equal(await post([{type:'message'}]), 200);
    if (mode !== 'early') gate.allowResult('call', 'label');
    const output = [{type:'function_call_output', call_id:mode === 'wrong id' ? 'other' : 'call', output:mode === 'wrong result' ? 'other' : 'label'}];
    assert.equal(await post(output), mode === 'valid' ? 200 : 400);
    assert.equal(await post(output), 400);
    assert.equal(received - before, mode === 'valid' ? 2 : 1);
  }
});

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

const studio = ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra'].map(slug => ({ visibility: 'list', slug }));
test('select a tested model from the account, never a hidden or unrecognized slug', () => {
  const models = [{ visibility:'list', slug:'gpt-5.5' }, { visibility:'hide', slug:'gpt-6.2-sol' }, {visibility:'list', slug:'private fixture'}];
  assert.throws(() => selectCodexModel({models}), { message:'Codex turn failed: no tested model listed (recognized: gpt-5.5)' });
  assert.throws(() => selectCodexModel({data:[]}), /invalid model catalog/);
  assert.throws(() => selectCodexModel({models:[]}), /no tested model/);
  assert.equal(selectCodexModel({models:studio}), 'gpt-6.2-sol');
  assert.equal(selectCodexModel({models:[...models, studio[2], studio[0]]}), 'gpt-6.1-sol');
});

/** Real pinned app-server over stdio. Only the model is a loopback fixture. */
for (const name of ['studio', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-5.4', 'gpt-5.4-mini', 'send', 'other namespace', 'delegate',
  'custom exec', 'custom apply_patch', 'custom functions.exec', 'duplicate', 'failed']) test(`Codex tool boundary: ${name}`, async t => {
  const models = name.startsWith('gpt-') ? [{ visibility: 'list', slug: name }] : studio;
  const model = selectCodexModel({models});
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
      const namespace = name === 'delegate' ? 'collaboration' : name === 'other namespace' ? 'other' : 'cue';
      const tool = name === 'delegate' ? 'spawn_agent' : name === 'send' ? 'send' : 'propose';
      const args = name === 'delegate' ? {message:'Synthetic check'} : {intent:'answer',text:'Friday.'};
      const item = name.startsWith('custom ') && bodies.length === 1
        ? { type:'custom_tool_call', id:'ctc_'+id, call_id:'call_'+id, input:'synthetic',
          namespace:name.includes('.') ? 'functions' : undefined, name:name.endsWith('exec') ? 'exec' : 'apply_patch' }
        : bodies.length === 1 || name === 'duplicate' && bodies.length === 2
        ? { type:'function_call', id:'fc_'+id, namespace, name:tool, call_id:'call_'+id, arguments:JSON.stringify(args) }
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
  if (name === 'studio' || name.startsWith('gpt-')) {
    await result;
    assert.deepEqual(calls, [{ intent:'answer', text:'Friday.' }]);
    assert.equal(bodies.length, 2);
    assert.ok(JSON.stringify(bodies[1].input).includes(label));
  } else {
    const error = await result.catch(e => e);
    assert.equal(bodies.length, name === 'duplicate' ? 2 : 1);
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Codex turn failed: ' + (name === 'failed' ? 'provider error: other' : name === 'duplicate' ? 'duplicate proposal' : 'unexpected tool'));
    assert.equal(calls.length, name === 'duplicate' ? 1 : 0);
  }
  assert.ok(bodies.length);
  for (const [i, body] of bodies.entries()) {
    assert.equal(paths[i], '/v1/responses');
    assert.equal(authorizations[i], 'Bearer synthetic');
    assert.equal(body.model, models === studio ? 'gpt-6.2-sol' : name);
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.ok(!body.input.some((i: any) => i.type === 'additional_tools'));
    assert.deepEqual(body.tools.map((ns: any) => [ns.type, ns.name, ns.tools.map((t: any) => [t.type, t.name])]), [
      ['namespace', 'message_user', [['function', 'request_user_input']]],
      ['namespace', 'cue', [['function', 'propose']]],
    ]);
  }
});
