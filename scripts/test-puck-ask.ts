/** The one-shot Puck reading over a scripted Puck: each prompt gets its own conversation, archived once it ends. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { puckAsker } from '../server/puck-ask.ts';
import { ThreadSocket } from '../server/amp/threadSocket.ts';

test('Puck waits for completion or a bounded fallback before reading, with one append', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const event of [true, false]) {
    const socket = new ThreadSocket('T-reading');
    const send = t.mock.method(socket, 'request', async () => {});
    let ready = false;
    const pending = socket.sendPuck('Read this', 'M-original').then(() => { ready = true; });
    socket['onEvent']('delta', { state: 'generating' });
    t.mock.timers.tick(24_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ready, false);
    if (event) socket['onEvent']('delta', { state: 'complete' });
    else t.mock.timers.tick(6000);
    await pending;
    assert.deepEqual(send.mock.calls.map(c => c.arguments), [['client_append_user_msg', {
      messageId: 'M-original', agentMode: 'puck', content: [{ type: 'text', text: 'Read this' }],
    }]]);
  }
});

/** Puck answers a prompt during the asker's wait step, unless the prompt is silent (a reply that never comes in time). */
function scripted() {
  const replies = new Map<string, { message: string; text: string }[]>();
  const pending: { thread: string; prompt: string }[] = [];
  const silent = new Set<string>();
  const archived: string[] = [], titles: string[] = [];
  let n = 0;
  const io = {
    start: async (title: string) => { titles.push(title); const t = `T-${++n}`; replies.set(t, []); return t; },
    last: async (thread: string) => replies.get(thread)!.at(-1),
    send: async (thread: string, prompt: string) => { pending.push({ thread, prompt }); },
    archive: async (thread: string) => { archived.push(thread); },
    wait: async () => {
      await new Promise(r => setImmediate(r));
      const i = pending.findLastIndex(p => !silent.has(p.prompt));
      if (i >= 0) { const p = pending.splice(i, 1)[0]; replies.get(p.thread)!.push({ message: `M-${p.prompt}`, text: `answer to ${p.prompt}` }); }
    },
    timeoutMs: 60_000,
  };
  return { io, silent, archived, titles };
}

test('a throttled reading waits a minute on the same prompt without sending it again', async () => {
  const { io, archived } = scripted();
  const waits: number[] = [], sent: string[] = [];
  const ask = puckAsker({ ...io, timeoutMs: 300_000,
    wait: async ms => { waits.push(ms); },
    send: async id => { sent.push(id); },
    last: async id => {
      if (waits.length === 1) return;
      if (waits.length === 2) throw Object.assign(Error('slow down'), { ampCode: 'rate-limit-exceeded' });
      return { message: 'M-read', text: id };
    },
  });
  assert.equal(await ask('Cue (background)', 'read once'), 'T-1');
  assert.deepEqual(waits, [3000, 6000, 60000]);
  assert.deepEqual(sent, ['T-1']);
  assert.deepEqual(archived, ['T-1']);
});

test('revoking disclosure during setup archives the reading without releasing the prompt', async () => {
  const { io, archived } = scripted();
  const stop = new AbortController();
  let attempts = 0;
  const ask = puckAsker({ ...io,
    start: async title => { const id = await io.start(title); stop.abort(); return id; },
    send: async () => { attempts++; throw Error('unexpected disclosure'); },
  });
  await assert.rejects(ask('Cue (background)', 'private history', stop.signal), { name: 'AbortError' });
  assert.equal(attempts, 0);
  assert.deepEqual(archived, ['T-1']);
});

test('cancelling before setup creates nothing; cancelling during polling ignores late replies and archives', async () => {
  const { io, titles, archived } = scripted();
  const stop = new AbortController();
  let reads = 0;
  const ask = puckAsker({ ...io, wait: async () => stop.abort(), last: async () => {
    reads++;
    return { message: 'late', text: 'discard' };
  } });
  await assert.rejects(ask('first', 'private', AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(titles, []);
  await assert.rejects(ask('second', 'private', stop.signal), { name: 'AbortError' });
  assert.equal(reads, 0);
  assert.deepEqual(archived, ['T-1']);
});

test('two prompts at once each get their own conversation and their own answer, and both are archived', async () => {
  const s = scripted();
  const ask = puckAsker(s.io);
  const [a, b] = await Promise.all([ask('Cue (background)', 'X'), ask('Cue (background)', 'Y')]);
  assert.equal(a, 'answer to X');
  assert.equal(b, 'answer to Y');
  assert.deepEqual(s.titles, ['Cue (background)', 'Cue (background)']);
  assert.deepEqual(s.archived.sort(), ['T-1', 'T-2']);
});

test('a prompt that times out is archived too, and the next prompt starts fresh', async () => {
  const s = scripted();
  s.io.timeoutMs = 0;
  const ask = puckAsker(s.io);
  s.silent.add('X');
  await assert.rejects(ask('Cue (background)', 'X'), (e: any) => e.status === 504);
  assert.deepEqual(s.archived, ['T-1']);
  s.io.timeoutMs = 60_000;
  assert.equal(await ask('Cue (background)', 'Y'), 'answer to Y');
  assert.deepEqual(s.archived, ['T-1', 'T-2']);
});

test('a failed archive does not lose the answer', async () => {
  const s = scripted();
  s.io.archive = async () => { throw new Error('archiveThread: 500'); };
  const ask = puckAsker(s.io);
  assert.equal(await ask('Cue (background)', 'X'), 'answer to X');
});

test('a reading a restart left unarchived is archived before the next one, and a failed archive is tried again', async () => {
  const s = scripted();
  let saved: string[] = ['T-old'];
  s.io.unarchived = { read: () => [...saved], write: ids => { saved = ids; } };
  let refuse = true;
  const archive = s.io.archive;
  s.io.archive = async (t: string) => { if (t === 'T-1' && refuse) throw new Error('archiveThread: 500'); return archive(t); };
  const ask = puckAsker(s.io);
  assert.equal(await ask('Cue (background)', 'X'), 'answer to X');
  assert.deepEqual(s.archived, ['T-old']);
  assert.deepEqual(saved, ['T-1']);
  refuse = false;
  assert.equal(await ask('Cue (background)', 'Y'), 'answer to Y');
  assert.deepEqual(s.archived, ['T-old', 'T-1', 'T-2']);
  assert.deepEqual(saved, []);
});

test('a reading still running is not archived by a second reading that starts beside it', async () => {
  const s = scripted();
  let saved: string[] = [];
  s.io.unarchived = { read: () => [...saved], write: ids => { saved = ids; } };
  const ask = puckAsker(s.io);
  s.silent.add('X');
  const first = ask('Cue (background)', 'X');
  await new Promise(r => setImmediate(r));
  assert.equal(await ask('Cue (background)', 'Y'), 'answer to Y');
  assert.deepEqual(s.archived, ['T-2']);
  s.silent.delete('X');
  assert.equal(await first, 'answer to X');
  assert.deepEqual(s.archived, ['T-2', 'T-1']);
  assert.deepEqual(saved, []);
});

test('a record that cannot be written does not lose the answer', async () => {
  const s = scripted();
  s.io.unarchived = { read: () => [], write: () => { throw new Error('No signed-in account'); } };
  const ask = puckAsker(s.io);
  assert.equal(await ask('Cue (background)', 'X'), 'answer to X');
  assert.deepEqual(s.archived, ['T-1']);
});
