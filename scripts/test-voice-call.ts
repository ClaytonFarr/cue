/** Isolated bridge tests: injected sockets/APIs, no Amp, runner or launchd calls. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { Bridge, WAV_MAX, voiceWss, transcribeVoice, typedVoice, TYPED_MAX, VOICE_NOTE, openedNote, voiceRuntime } from '../server/voice.ts';
// The first spoken turn of a call carries the voice note after his words; later turns and typed input do not.
const noted = (text: string) => `${text}\n\n${VOICE_NOTE}`;
import fs from 'node:fs';
import ts from 'typescript';
import { handleApi } from '../server/api.ts';
import { BASE } from '../server/config.ts';

// Fail closed if a test accidentally reaches any network dependency.
globalThis.fetch = async () => { throw new Error('Network forbidden in voice tests'); };
class Socket extends EventEmitter {
  OPEN = 1; readyState = 1; output: any[] = [];
  send(s: string) { this.output.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.emit('close'); }
}
function harness(mode = 'smart', behavior = 'steer') {
  const ws = new Socket();
  const sent: any[] = [], api: any[] = [], posts: any[] = [];
  const metadata = { agentMode: mode, archived: false };
  let cancels = 0, steers = 0, releases = 0;
  let listener: (e: any) => void = () => {};
  const socket = {
    log: [] as any[], agentState: 'working', resumed: true, mode: () => mode,
    hold: () => () => releases++, open: async () => {},
    subscribe: (fn: any) => { listener = fn; return () => { listener = () => {}; }; },
    call: async (fn: any) => fn(socket),
    sendBlocks: async (...args: any[]) => { sent.push(args); },
    postSpace: async (...args: any[]) => { posts.push(args); },
    steerQueued: async () => { steers++; }, cancel: async () => { cancels++; },
  };
  const bridge = new Bridge(ws as any, {
    threadSocket: () => socket as any, metadata: async () => metadata as any,
    api: async (endpoint, body) => { api.push({ endpoint, body }); return body ? { id: 'T-created' } : { sendBehavior: behavior }; },
  });
  const message = async (m: any) => { ws.emit('message', JSON.stringify(m)); await (bridge as any).sending; };
  return { ws, socket, sent, posts, metadata, api, message, event: (e: any) => listener(e), counts: () => ({ cancels, steers, releases }) };
}
for (const kind of ['new', 'puck']) for (const first of ['typed', 'say']) {
  test(`${kind}: ${first}-first race binds typed and speech to one created thread`, async () => {
    const h = harness();
    const attachments = [{ name: 'note.txt', mediaType: 'text/plain', data: 'aGk=' }];
    await h.message({ type: 'hello', protocol: 2, kind, newChat: { where: 'orb' } });
    const typed = { type: 'typed', requestId: 'request-1', text: 'Typed request', attachments };
    const speech = { type: 'say', text: 'Spoken request' };
    await Promise.all(first === 'typed' ? [h.message(typed), h.message(speech)] : [h.message(speech), h.message(typed)]);
    const creates = h.api.filter(x => x.endpoint === '/chats' || x.endpoint === '/puck');
    assert.equal(creates.length, 1);
    assert.deepEqual(creates[0].body.attachments, first === 'typed' ? attachments : []);
    assert.equal(creates[0].body.text, first === 'typed' ? typed.text : noted(speech.text));
    if (first === 'typed') {
      assert.equal(h.sent.length, 1);
      assert.equal(h.sent[0][0][0].text, noted(speech.text));
    } else {
      assert.equal(h.sent.length, 0);
      assert.deepEqual(h.api.find(x => x.endpoint === '/chats/T-created/send')?.body,
        { text: typed.text, attachments, steer: true });
    }
    const resultIndex = h.ws.output.findIndex(x => x.type === 'typed-result');
    assert.ok(h.ws.output.findIndex(x => x.type === 'thread') < resultIndex);
    assert.deepEqual(h.ws.output[resultIndex], { type: 'typed-result', requestId: 'request-1', thread: 'T-created' });
    const before = h.api.length;
    await h.message(typed); // same successful request ID acknowledges without posting again
    assert.equal(h.api.length, before);
    assert.equal(h.ws.output.filter(x => x.type === 'thread').length, 1);
    await h.message({ type: 'close' });
    assert.equal(h.counts().cancels, 0);
  });
}
test('a call Cue opened tells Puck what it said, on the first spoken turn only', async () => {
  const h = harness();
  const opening = 'Hi. One thing needs you in Field Notes: Ship it? Want to take that, or go somewhere else?';
  await h.message({ type: 'hello', protocol: 2, kind: 'puck', opening, deck: '1. Field Notes: Export. Ship it?' });
  await h.message({ type: 'say', text: 'Yes, that one' });
  const created = h.api.find(x => x.endpoint === '/puck')!;
  assert.equal(created.body.text, `Yes, that one\n\n${openedNote(opening, '1. Field Notes: Export. Ship it?')}`);
  assert.ok(created.body.text.includes('Ship it?'));
  assert.ok(!created.body.text.includes(VOICE_NOTE));
  const big = harness();
  await big.message({ type: 'hello', protocol: 2, kind: 'puck', opening, deck: 'x'.repeat(4001) });
  assert.ok(big.ws.output.some(x => x.type === 'error' && /deck/.test(x.error)));
  const bad = harness();
  await bad.message({ type: 'hello', protocol: 2, kind: 'puck', opening: 'x'.repeat(601) });
  assert.ok(bad.ws.output.some(x => x.type === 'error' && /opening/.test(x.error)));
  await h.message({ type: 'close' });
});
test('typed errors retain request ID without creating or cancelling work', async () => {
  const h = harness();
  await h.message({ type: 'hello', protocol: 2, kind: 'new' });
  await h.message({ type: 'typed', requestId: 'bad', text: '' });
  assert.deepEqual(h.ws.output.at(-1), { type: 'typed-result', requestId: 'bad', thread: null, error: 'Empty message' });
  assert.equal(h.api.length, 0);
  assert.equal(h.counts().cancels, 0);
});
for (const [kind, mode] of [['chat', 'smart'], ['puck', 'puck']]) {
  test(`${kind}: same destination, normal mode, exact text, no warm turn, no end cancellation`, async () => {
    const h = harness(mode);
    await h.message({ type: 'hello', protocol: 2, kind, thread: 'T-selected', title: 'Selected' });
    assert.equal(h.sent.length, 0);
    await h.message({ type: 'say', text: 'Hello, and please check the entire request.' });
    assert.deepEqual(h.sent[0].slice(0, 2), [[{ type: 'text', text: noted('Hello, and please check the entire request.') }], mode]);
    await h.message({ type: 'mode', mode: 'verbatim' });
    await h.message({ type: 'say', text: 'Thanks.' });
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1][0][0].text, 'Thanks.', 'only the first spoken turn carries the note');
    assert.equal(h.counts().steers, 2);
    await h.message({ type: 'close' });
    assert.equal(h.counts().cancels, 0);
    assert.equal(h.counts().releases, 1);
  });
}
test('Space uses exactly one normal composer post, never an extra agent-only append', async () => {
  const h = harness('project-puck');
  await h.message({ type: 'hello', protocol: 2, kind: 'space', thread: 'T-selected' });
  await h.message({ type: 'say', text: 'Hello members' });
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0][0], noted('Hello members'));
  assert.match(h.posts[0][1], /^M-/);
  assert.equal(h.sent.length, 0);
  assert.equal(h.counts().steers, 0); // the normal Space post route has no queued-message steer
  await h.message({ type: 'close' });
  assert.equal(h.counts().cancels, 0);
});
test('Space feed text alone never triggers a reply, post or action', async () => {
  const h = harness('project-puck');
  await h.message({ type: 'hello', protocol: 2, kind: 'space', thread: 'T-selected' });
  const messages = ['Coral?', 'Sam, waiting on you.', '@user_fixture choose?', '@[Sam](user:user_fixture) choose?',
    '@user_other choose?', 'Ordinary post.'].map((text, i) => ({ messageId: `P-${i}`,
    author: i === 5 ? { type: 'user', userId: 'user_fixture' } : { type: 'agent' }, content: [{ type: 'text', text }] }));
  h.event({ method: 'space_chat', params: { messages } });
  assert.deepEqual(h.posts, []);
  assert.deepEqual(h.sent, []);
  assert.ok(!h.ws.output.some(x => x.type === 'ask' || x.type === 'action'));
  await h.message({ type: 'close' });
});
test('Space: the agent\'s new post is the spoken answer, not its transcript, before and just after it goes idle', async () => {
  const h = harness('project-puck');
  const post = (id: string, type: string, text: string) => ({ messageId: id, author: { type }, content: [{ type: 'text', text }] });
  (h.socket as any).spaceChat = { method: 'space_chat', params: { messages: [post('P-old', 'agent', 'An older answer.')] } };
  await h.message({ type: 'hello', protocol: 2, kind: 'space', thread: 'T-selected' });
  await h.message({ type: 'say', text: 'Can you hear me?' });
  h.event({ method: 'agent_state', params: { state: 'working' } });
  h.event({ method: 'delta', params: { messageId: 'M-transcript', state: 'generating', blocks: [{ type: 'text', text: 'Posting a reply.' }] } });
  // Amp may send only the new posts; the older one is repeated here and must not be read again.
  h.event({ method: 'space_chat', params: { messages: [post('P-old', 'agent', 'An older answer.'), post('P-mine', 'user', 'Can you hear me?'), post('P-reply', 'agent', 'Yes, I hear you.')] } });
  h.event({ method: 'space_chat', params: { messages: [post('P-reply', 'agent', 'Yes, I hear you.')] } });
  const spoken = () => h.ws.output.filter(x => x.type === 'text').map(x => x.text);
  assert.deepEqual(spoken(), ['Yes, I hear you.']);
  assert.ok(h.ws.output.some(x => x.type === 'message_end' && x.messageId === 'P-reply' && x.tools === false));
  h.event({ method: 'agent_state', params: { state: 'idle' } });
  assert.equal(h.ws.output.at(-1).type, 'done');
  h.event({ method: 'space_chat', params: { messages: [post('P-late', 'agent', 'One more thing.')] } });
  assert.deepEqual(spoken(), ['Yes, I hear you.', 'One more thing.']);
  await h.message({ type: 'close' });
});
test('Space: older posts in any feed event are never read; a post made during a reconnect is', async () => {
  const h = harness('project-puck');
  const post = (id: string, type: string, text: string) => ({ messageId: id, author: { type }, content: [{ type: 'text', text }] });
  // The full feed came on connect; a later event held only one new post, and it is the one the socket keeps.
  h.socket.log = [{ method: 'space_chat', params: { messages: [post('P-old', 'agent', 'Old answer.')] } }];
  (h.socket as any).spaceChat = { method: 'space_chat', params: { messages: [post('P-new', 'user', 'Hi.')] } };
  await h.message({ type: 'hello', protocol: 2, kind: 'space', thread: 'T-selected' });
  await h.message({ type: 'say', text: 'Are you there?' });
  h.event({ method: 'space_chat', params: { messages: [{ ...post('P-old', 'agent', 'Old answer.'), reactions: { '👍': ['U-1'] } }] } });
  const spoken = () => h.ws.output.filter(x => x.type === 'text').map(x => x.text);
  assert.deepEqual(spoken(), []);
  // The socket dropped; the answer was posted meanwhile and arrives as the kept feed before cue_reset.
  (h.socket as any).spaceChat = { method: 'space_chat', params: { messages: [post('P-gap', 'agent', 'Posted while you were away.')] } };
  h.event({ method: 'cue_reset', params: {} });
  h.event({ method: 'cue_resumed', params: {} });
  h.event({ method: 'cue_resumed', params: {} });
  assert.deepEqual(spoken(), ['Posted while you were away.']);
  assert.ok(h.ws.output.some(x => x.type === 'message_end' && x.messageId === 'P-gap' && x.verbatim === true));
  await h.message({ type: 'close' });
});
test('archived chat refused at hello before opening or sending', async () => {
  const h = harness();
  h.metadata.archived = true;
  await h.message({ type: 'hello', protocol: 2, kind: 'chat', thread: 'T-archived' });
  assert.ok(h.ws.output.some(x => x.type === 'error' && x.error === 'The chat was archived'));
  assert.ok(!h.ws.output.some(x => x.type === 'ready'));
  assert.equal(h.ws.readyState, 3);
  assert.equal(h.counts().releases, 0);
  assert.equal(h.sent.length, 0);
});
test('archive discovered during socket open never reports ready', async () => {
  const h = harness();
  h.socket.open = async () => h.event({ method: 'cue_resumed', params: { archived: true } });
  await h.message({ type: 'hello', protocol: 2, kind: 'chat', thread: 'T-selected' });
  assert.ok(h.ws.output.some(x => x.type === 'error'));
  assert.ok(!h.ws.output.some(x => x.type === 'ready'));
  assert.equal(h.counts().releases, 1);
  assert.equal(h.ws.readyState, 3);
});
for (const working of [false, true]) test(`live archive ends call while ${working ? 'working' : 'listening'}`, async () => {
  const h = harness();
  await h.message({ type: 'hello', protocol: 2, kind: 'chat', thread: 'T-selected' });
  if (working) await h.message({ type: 'say', text: 'Work' });
  h.event({ method: 'cue_resumed', params: { archived: true } });
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(h.ws.output.some(x => x.type === 'error' && x.error === 'The chat was archived'));
  assert.equal(h.ws.readyState, 3);
  assert.equal(h.counts().releases, 1);
  assert.equal(h.counts().cancels, 0);
});
test('queue setting, explicit cancel and speech-only text filtering', async () => {
  const h = harness('smart', 'queue');
  await h.message({ type: 'hello', protocol: 2, kind: 'chat', thread: 'T-selected' });
  await h.message({ type: 'say', text: 'Work' });
  assert.equal(h.counts().steers, 0);
  h.event({ method: 'delta', params: { messageId: 'M-answer', state: 'generating', blocks: [{ type: 'tool_result', text: 'SECRET' }, { type: 'text', text: 'Full written response.' }] } });
  h.event({ method: 'delta', params: { messageId: 'M-answer', state: 'complete' } });
  assert.equal(h.ws.output.filter(x => x.type === 'text').map(x => x.text).join(''), 'Full written response.');
  await h.message({ type: 'cancel' });
  assert.equal(h.counts().cancels, 1);
  await h.message({ type: 'close' });
});
test('new chat creates on first speech through existing API; replays completed first answer', async () => {
  const h = harness();
  const options = { where: 'mac', dir: '/project', model: 'smart', effort: 'high', fast: true };
  await h.message({ type: 'hello', protocol: 2, kind: 'new', newChat: options });
  assert.equal(h.api.length, 0);
  h.socket.log = [{ method: 'message_added', params: { message: { role: 'assistant', messageId: 'M-first', content: [{ type: 'text', text: 'First answer.' }], state: { type: 'complete' } } } }];
  h.socket.agentState = 'idle';
  h.socket.open = async () => h.event({ method: 'cue_resumed', params: {} });
  await h.message({ type: 'say', text: 'First request' });
  assert.deepEqual(h.api[0], { endpoint: '/chats', body: { ...options, attachments: [], text: noted('First request') } });
  assert.equal(h.sent.length, 0); // creation already sends the first message
  assert.ok(h.ws.output.some(x => x.type === 'thread' && x.thread === 'T-created'));
  assert.ok(h.ws.output.some(x => x.type === 'text' && x.text === 'First answer.'));
  await h.message({ type: 'say', text: 'Next request' });
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0][0][0].text, 'Next request');
  await h.message({ type: 'close' });
});
test('protocol mismatch and invalid destination rejected', async () => {
  const h = harness();
  await h.message({ type: 'hello', protocol: 1, kind: 'puck' });
  await h.message({ type: 'hello', protocol: 2, kind: 'chat' });
  assert.equal(h.ws.output.filter(x => x.type === 'error').length, 2);
  assert.equal(h.api.length, 0);
});
test('only one connected call', () => {
  const first = new Socket(), second = new Socket();
  voiceWss.emit('connection', first as any, {} as any);
  voiceWss.emit('connection', second as any, {} as any);
  assert.equal(second.readyState, 3);
  first.close();
});
async function request(endpoint: string, body: Buffer, headers: any = {}) {
  const req = Readable.from([body]) as any;
  Object.assign(req, { method: 'POST', url: `${BASE}api/voice/${endpoint}`, headers });
  let status = 0, data: any;
  const res = { headersSent: false, writeHead(s: number) { status = s; this.headersSent = true; }, end(s: string) { data = JSON.parse(s); } };
  await handleApi(req, res as any);
  return { status, data };
}
test('all modifying voice routes reject cross-origin before touching services', async () => {
  for (const endpoint of ['setup', 'warm', 'stop', 'transcribe', 'start', 'offer', 'typed']) {
    assert.equal((await request(endpoint, Buffer.alloc(0), { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await request(endpoint, Buffer.alloc(0), { origin: 'https://evil.test', host: 'localhost:4317' })).status, 403);
  }
});
test('Mac setup: failed download, retry, offline warm restart, cache eviction and lock change', t => {
  const base = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'voice-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, data: string) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { mode: 0o700 });
    return file;
  };
  fs.copyFileSync(new URL('../voice/setup.sh', import.meta.url), path.join(dir, 'setup.sh'));
  write('uv.lock', 'locked');
  write('uv', '#!/bin/sh\ntest "$*" = "sync --frozen" || exit 1\nmkdir -p .venv/bin && cp python .venv/bin/python');
  const python = path.join(dir, '.venv/bin/python');
  const fake = `#!/bin/sh
set -eu
case "$2" in
  --prepare) test -z "\${HF_HUB_OFFLINE:-}" && test -f permit && touch cached ;;
  --check) test "$HF_HUB_OFFLINE:$TRANSFORMERS_OFFLINE:$UV_OFFLINE:$PIP_NO_INDEX" = 1:1:1:1 && test -f cached && cp manifest .venv/voice-ready.json ;;
  --port) test "$HF_HUB_OFFLINE:$TRANSFORMERS_OFFLINE:$UV_OFFLINE:$PIP_NO_INDEX" = 1:1:1:1 ;;
  *) exit 1 ;;
esac`;
  write('python', fake);
  const stt = write('models--mlx-community--parakeet-tdt-0.6b-v3/snapshots/current/model.safetensors', 'stt');
  const tts = write('models--mlx-community--Kokoro-82M-bf16/snapshots/current/model.safetensors', 'tts');
  const voice = write('models--mlx-community--Kokoro-82M-bf16/snapshots/current/voices/af_heart.safetensors', 'voice');
  write('manifest', JSON.stringify({ lock: createHash('sha256').update('locked').digest('hex'),
    files: { [python]: fake.length, [stt]: 3, [tts]: 3, [voice]: 5 } }));
  const run = () => spawnSync('/bin/sh', ['setup.sh'], { cwd: dir, env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin` }, encoding: 'utf8' });
  assert.equal(voiceRuntime(dir), null);
  assert.notEqual(run().status, 0);
  assert.equal(voiceRuntime(dir), null);
  write('permit', '');
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stdout, 'environment\nverifying\nmodels\nverifying\n');
  fs.unlinkSync(path.join(dir, 'permit'));
  fs.rmSync(path.join(dir, '.venv'), { recursive: true });
  assert.equal(run().stdout, 'environment\nverifying\n', 'full cache needs an environment, not a model download');
  for (let i = 0; i < 2; i++) {
    const runtime = voiceRuntime(dir)!;
    assert.equal(runtime.program, python);
    assert.equal(spawnSync(runtime.program, ['server.py', '--port', '0'], { env: runtime.env }).status, 0);
  }
  fs.unlinkSync(voice);
  assert.equal(voiceRuntime(dir), null);
  fs.writeFileSync(voice, 'voice');
  fs.truncateSync(stt, 1);
  assert.equal(voiceRuntime(dir), null);
  fs.writeFileSync(stt, 'stt');
  write('uv.lock', 'different');
  assert.equal(voiceRuntime(dir), null);
});
test('dictation rejects malformed and oversized WAV without starting anything', async () => {
  assert.equal((await request('transcribe', Buffer.from('not wav'))).status, 400);
  assert.equal((await request('transcribe', Buffer.alloc(WAV_MAX + 1))).status, 413);
});

test('typed HTTP proxy carries photos larger than data-channel limits and preserves backend ack', async () => {
  const payload = { session: 'session-1234567890', requestId: 'r', text: 'Photo', attachments: [{ name: 'photo.jpg', mediaType: 'image/jpeg', data: 'A'.repeat(450_000) }] };
  const body = Buffer.from(JSON.stringify(payload));
  let result: any, status = 0;
  const req = Object.assign(Readable.from([body]), { headers: {} });
  await typedVoice(req as any, { writeHead: (s: number) => status = s, end: (s: string) => result = JSON.parse(s) } as any, {
    key: () => 'test-key', fetch: (async (_url: any, init: any) => {
      assert.deepEqual(JSON.parse(init.body.toString()), payload);
      assert.equal(init.headers['X-Voice-Key'], 'test-key');
      return new Response(JSON.stringify({ requestId: 'r', thread: 'T-created' }));
    }) as typeof fetch,
  });
  assert.equal(status, 200);
  assert.deepEqual(result, { requestId: 'r', thread: 'T-created' });
  assert.ok(TYPED_MAX > WAV_MAX);
});
test('UI typed send uses HTTP and waits for acknowledged photo send', async () => {
  const source = fs.readFileSync(new URL('../ui/lib/voice.svelte.ts', import.meta.url), 'utf8');
  const section = source.slice(source.indexOf('export async function sendTypedToCall'), source.indexOf('/** Each call start'));
  const js = ts.transpileModule(section.replace('export async', 'async'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let acknowledge!: (x: any) => void;
  let bound = '', complete = false;
  const call: any = {};
  const files = [{ name: 'photo.jpg', mediaType: 'image/jpeg', data: 'A'.repeat(450_000) }];
  const fn = new Function('BROWSER_SPEECH', 'client', 'session', 'crypto', 'call', 'api', 'wire', 'bindThread', js + ';return sendTypedToCall;')(
    false,
    { connected: true, sendClientMessage: () => { throw new Error('Files must not use WebRTC'); } }, 'session-1234567890',
    { randomUUID: () => 'r' }, call, (path: string, body: any) => {
      assert.equal(path, 'voice/typed'); assert.deepEqual(body.attachments, files);
      assert.equal(body.session, 'session-1234567890');
      return new Promise(resolve => acknowledge = resolve);
    }, (x: any) => x, (id: string) => bound = id);
  const pending = fn('Photo', files).then(() => complete = true);
  await Promise.resolve();
  assert.equal(complete, false);
  acknowledge({ requestId: 'r', thread: 'T-created' });
  await pending;
  assert.equal(bound, 'T-created');
  assert.equal(complete, true);
});

test('dictation retains takes while starting; ready proxy forwards exact raw bytes and result', async () => {
  const wav = Buffer.alloc(46);
  wav.write('RIFF'); wav.write('WAVE', 8);
  for (const state of ['starting', 'ready'] as const) {
    let calls = 0, status = 0, result: any;
    const req = Object.assign(Readable.from([wav]), { headers: {} });
    const res = { writeHead: (s: number) => { status = s; }, end: (s: string) => { result = JSON.parse(s); } };
    await transcribeVoice(req as any, res as any, {
      ensureJob: async () => {}, status: async () => state === 'ready' ? { state, calls: 0, memory: undefined } : { state },
      fetch: (async (_url: any, init: any) => {
        calls++;
        assert.deepEqual(init.body, wav);
        assert.equal(init.headers['Content-Type'], 'audio/wav');
        return new Response(JSON.stringify({ text: 'Hello world', ms: 12 }));
      }) as typeof fetch,
    });
    assert.equal(status, state === 'ready' ? 200 : 503);
    assert.equal(calls, state === 'ready' ? 1 : 0);
    assert.deepEqual(result, state === 'ready' ? { text: 'Hello world', ms: 12 } : { state });
  }
});
