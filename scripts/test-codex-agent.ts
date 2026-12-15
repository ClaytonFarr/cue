import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { codexTurn } from '../server/codex-agent.ts';

/** Real pinned app-server over stdio. Only the model is a loopback fixture. */
for (const name of ['propose', 'send', 'other namespace', 'duplicate', 'failed']) test(`Codex tool boundary: ${name}`, async t => {
  const bodies: any[] = [], authorizations: string[] = [], paths: string[] = [];
  const label = randomUUID();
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
        : { type:'message', id:'msg_'+id, role:'assistant', phase:'final_answer', content:[{ type:'output_text', text:'Review the draft.' }] };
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
  const result = codexTurn({ port: address.port }, 'Should we use Friday?', async args => { calls.push(args); return label; }, AbortSignal.timeout(15_000));
  if (name === 'propose') {
    assert.equal(await result, 'Review the draft.');
    assert.deepEqual(calls, [{ intent:'answer', text:'Friday.' }]);
    assert.equal(bodies.length, 2);
    assert.ok(JSON.stringify(bodies[1].input).includes(label));
  } else {
    await assert.rejects(result, /Codex turn failed/);
    assert.equal(calls.length, name === 'duplicate' ? 1 : 0);
  }
  assert.ok(bodies.length);
  for (const [i, body] of bodies.entries()) {
    assert.equal(paths[i], '/v1/responses');
    assert.equal(authorizations[i], 'Bearer synthetic');
    assert.equal(body.model, 'gpt-5.4');
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.ok(!body.input.some((i: any) => i.type === 'additional_tools'));
    assert.deepEqual(body.tools.map((ns: any) => [ns.name, ns.tools.map((t: any) => t.name)]), [['message_user',['request_user_input']],['cue',['propose']]]);
  }
});
