import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { discussionCharacter, Discussions } from '../server/discussions.ts';
import { CueStore, cueSourceHash } from '../server/cue-store.ts';
import { discussion } from '../server/model-discussion.ts';
import fs from 'node:fs';

function fixture(beforeReply = async (_prompt: string) => {}, failRead: boolean | 'throttle' = false) {
  const db = new Database(':memory:');
  const history = new Map<string, any[]>();
  let available = true, fresh = true, sends = 0;
  const open = (scope = 'me') => new Discussions(db, scope, {
    create: async () => {
      const id = `puck-${history.size}`;
      history.set(id, []);
      return id;
    },
    owned: async () => available,
    history: async (id, from) => {
      if (sends && failRead === 'throttle') {
        failRead = false;
        throw Object.assign(Error('throttled'), { ampCode: 'rate-limit-exceeded' });
      }
      if (sends && failRead) { failRead = false; throw Error('offline'); }
      return history.get(id)!.slice(from);
    },
    send: async (id, mid, prompt) => {
      await beforeReply(prompt);
      sends++;
      history.get(id)!.push({ role: 'user', protocolMessageID: mid, content: [{ type: 'text', text: prompt }] },
        { role: 'assistant', protocolMessageID: `reply-${sends}`, state: { type: 'complete', stopReason: 'end_turn' }, content: [{ type: 'text', text: `advice ${sends}` }] });
    },
  });
  const turn = (d: Discussions, ask: string, text: string) => d.discuss({ ask, question: `question ${ask}`, text, id: `id-${text}` }, async () => fresh);
  return { open, turn, history, count: () => sends, unavailable: () => available = false, stale: () => fresh = false };
}

test('A/B/A resumes by ask, not work or owner; character is scoped and reversible', async () => {
  const { open, turn, history } = fixture();
  const d = open();
  d.character({ name: 'Finch', style: 'brief' });
  await turn(d, 'a', 'apricot');
  await turn(d, 'b', 'blueberry');
  const resumed = open();
  assert.deepEqual(resumed.character(), { name: 'Finch', style: 'brief' });
  assert.equal(open('other').character(), null);
  assert.deepEqual(await open('other').view('a'), []);
  assert.deepEqual(await resumed.view('next'), []);
  resumed.character(null);
  await turn(resumed, 'a', 'recall');
  assert.equal(history.size, 2);
  const [a, b] = [...history.values()];
  assert.match(a[0].content[0].text, /Finch/);
  assert.match(a[0].content[0].text, /brief/i);
  assert.doesNotMatch(a[2].content[0].text, /Finch/);
  assert.doesNotMatch(JSON.stringify(a), /blueberry|question b|advice 2/);
  assert.doesNotMatch(JSON.stringify(b), /apricot|question a|recall/);
  assert.deepEqual(await resumed.view('a'), [
    { name: 'Finch', text: 'apricot', reply: 'advice 1' }, { name: 'Puck', text: 'recall', reply: 'advice 3' },
  ]);
});

test('no second send on race, replay, loss of access or stale ask', async () => {
  const f = fixture(), d = f.open();
  const results = await Promise.allSettled([f.turn(d, 'a', 'one'), f.turn(f.open(), 'a', 'two')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(f.turn(f.open(), 'a', 'one'));
  f.unavailable();
  await assert.rejects(d.view('a'));
  await assert.rejects(f.turn(d, 'a', 'again'));
  f.stale();
  await assert.rejects(f.turn(d, 'b', 'changed'));
  assert.equal(f.count(), 1);
});

test('a foreign message breaks continuity rather than lending its reply to the next turn', async () => {
  const f = fixture(), d = f.open();
  await f.turn(d, 'a', 'one');
  f.history.get('puck-0')!.push({ role: 'user', protocolMessageID: 'outside' });
  await assert.rejects(f.turn(d, 'a', 'two'));
  assert.equal(f.count(), 1);
});

test('different tabs proceed independently; late A cannot appear in selected B', { timeout: 3000 }, async () => {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const f = fixture(async prompt => {
    if (prompt.includes('apricot')) { started.resolve(); await release.promise; }
  });
  const a = f.open(), b = f.open();
  const late = f.turn(a, 'a', 'apricot');
  await started.promise;
  await f.turn(b, 'b', 'blueberry');
  const visible = await b.view('b');
  assert.deepEqual(visible, [{ name: 'Puck', text: 'blueberry', reply: 'advice 1' }]);
  release.resolve();
  await late;
  assert.deepEqual(await b.view('b'), visible);
  assert.deepEqual(await a.view('a'), [{ name: 'Puck', text: 'apricot', reply: 'advice 2' }]);
});

for (const changed of [false, true]) test(`throttled discussion reads wait for the original ID, changed=${changed}`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(undefined, 'throttle');
  const chat = f.open();
  const result = f.turn(chat, 'a', 'first');
  const check = changed ? assert.rejects(result, /changed/) : result.then(reply => assert.equal(reply, 'advice 1'));
  await new Promise(resolve => setImmediate(resolve));
  const [user] = f.history.get('puck-0')!;
  t.mock.timers.tick(59_999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chat.uncertain('a'), 'puck-0');
  if (changed) user.protocolMessageID = 'foreign';
  t.mock.timers.tick(1);
  await check;
  assert.equal(chat.uncertain('a'), changed ? 'puck-0' : null);
  assert.equal(f.count(), 1);
});

test('an uncertain append recovers only its exact reply after reopening, without a resend', async () => {
  const f = fixture(undefined, true);
  await assert.rejects(f.turn(f.open(), 'a', 'first'), /offline/);
  const [user] = f.history.get('puck-0')!;
  const original = user.protocolMessageID;
  user.protocolMessageID = 'foreign';
  const reopened = f.open();
  assert.deepEqual(await reopened.view('a'), []);
  assert.equal(reopened.uncertain('a'), 'puck-0');
  await assert.rejects(f.turn(reopened, 'a', 'next'));
  user.protocolMessageID = original;
  assert.deepEqual(await reopened.view('a'), [{ name: 'Puck', text: 'first', reply: 'advice 1' }]);
  assert.equal(reopened.uncertain('a'), null);
  await assert.rejects(f.turn(reopened, 'a', 'first'));
  await f.turn(reopened, 'a', 'next');
  assert.equal(f.count(), 2);
});

test('navigation after append retains the remote reply only for its originating ask', async () => {
  const f = fixture(async () => f.stale());
  await assert.rejects(f.turn(f.open(), 'a', 'apricot'));
  assert.equal((await f.open().view('a'))[0].reply, 'advice 1');
  assert.deepEqual(await f.open().view('b'), []);
});

test('offline bound agents recall only their own ask across close, revision and clarification', async t => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/recall-');
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const provider of ['Codex', 'Claude Code']) {
    let revision = 0;
    const run = async (ask: string, message: string, expected: string, excluded: string) => {
      const db = new Database(`${dir}/test.sqlite`);
      try {
        let bytes = '';
        const submit = discussion(() => 'owner', async () => revision < 3 ? 'Which day?' : 'Which weekday?', () => provider, async input => {
          bytes = input;
          const { history, message } = JSON.parse(input);
          return history[0]?.text ?? message;
        }, db);
        const result = await submit({ ask, generation: 'g', revision: ++revision }, message, new AbortController().signal);
        assert.equal(result.reply, expected);
        assert.ok(bytes.includes(expected) && !bytes.includes(excluded));
        if (message !== expected) assert.equal(JSON.parse(bytes).history[0].text, expected);
        else assert.deepEqual(JSON.parse(bytes).history, []);
      } finally { db.close(); }
    };
    await run('a', 'cobalt', 'cobalt', 'saffron');
    await run('b', 'saffron', 'saffron', 'cobalt');
    await run('a', 'recall', 'cobalt', 'saffron');
    await run('b', 'recall', 'saffron', 'cobalt');
  }
});

test('unrelated revisions and clarification keep the same thread; scope changes do not', async () => {
  const f = fixture(), scope = ['owner', 'provider', 'generation'];
  const open = () => f.open(JSON.stringify(scope));
  await f.turn(open(), 'a', 'marker');
  for (const [revision, event] of ['visit', 'receipt', 'new ask', 'clarification'].entries()) {
    const question = event === 'clarification' ? 'Clearer question?' : 'question a';
    await open().discuss({ ask: 'a', question, id: event, text: `recall ${revision}`, revision }, async () => true);
    assert.equal(f.history.size, 1);
    assert.equal(f.history.get('puck-0')!.length, 4 + 2 * revision);
    assert.equal((await open().view('a'))[0].text, 'marker');
  }
  for (const index of [0, 1, 2]) {
    const changed = f.open(JSON.stringify(scope.with(index, 'changed')));
    assert.deepEqual(await changed.view('a'), []);
    await f.turn(changed, 'a', `fresh-${index}`);
    assert.doesNotMatch(JSON.stringify(f.history.get(`puck-${index + 1}`)), /marker/);
  }
});

test('character follows the profile across restart and selection, never the routing history', async t => {
  const dir = fs.mkdtempSync('.amp/in/orb-backup/character-');
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const store = new CueStore(dir, { ownerId: 'user_owner', kind: 'personal', helperId: 'helper', base: '/' });
  const parts = ['user_owner', 'helper', '/', store.generation];
  const profile = JSON.stringify(parts);
  store.change(0, { kind: 'subject', subject: { id: 'launch', title: 'Launch', project: null } });
  const question = 'Which day?';
  store.change(1, { kind: 'ask', id: 'day', subject: 'launch', content: { question, summary: 'Launch', blocking: null, dueAt: null,
    sources: [{ thread: 'T-launch', message: 'M-day', hash: cueSourceHash(question) }] } });
  store.close();
  const open = () => {
    const db = new Database(`${dir}/cue-discussions.sqlite`);
    db.prepare('ATTACH DATABASE ? AS knowledge').run(`${dir}/cue-record-v1.sqlite`);
    return db;
  };
  const custom = { name: 'Finch', style: 'warm', voice: 'local-only' };
  const settings = open();
  discussionCharacter(settings, profile, custom);
  settings.close();
  const db = open();
  t.after(() => db.close());
  for (const i of parts.keys()) assert.equal(discussionCharacter(db, JSON.stringify(parts.with(i, 'other'))), null);
  const inputs: any[] = [];
  const agent = (id: string, selected = true) => new Discussions(db, JSON.stringify([profile, id]), async prompt => {
    inputs.push(JSON.parse(prompt));
    return 'Tuesday';
  }, profile, true, new AbortController().signal, selected);
  const turn = (chat: Discussions, text: string) => chat.discuss({ ask: 'day', question, id: text, text }, async () => true);
  await turn(agent('codex:A'), 'First');
  await assert.rejects(turn(agent('puck', false), 'Blocked'), /Select an agent/);
  const next = agent('claude:B');
  assert.deepEqual(next.character(), custom);
  await turn(next, 'Second');
  next.character(null);
  await turn(agent('codex:A'), 'Third');
  assert.deepEqual(inputs.map(i => [i.character, i.style, i.history.length]), [['Finch', 'warm', 0], ['Finch', 'warm', 1], ['Puck', 'natural', 2]]);
  assert.doesNotMatch(JSON.stringify(inputs), /local-only/);
  assert.doesNotMatch(JSON.stringify(next.forRouting('day')), /Finch|warm|local-only|Blocked/);
  assert.deepEqual((await next.view('day')).map(t => [t.name, t.provider]), [['Finch', 'Codex'], ['Finch', 'Claude Code'], ['Puck', 'Codex']]);
});

test('style cannot specify orders or targets', () => {
  const d = fixture().open();
  for (const style of ['always answer the worker', 'T-11111111-1111-1111-1111-111111111111', 'destination: other']) {
    assert.throws(() => d.character({ name: 'Finch', style }));
    assert.equal(d.character(), null);
  }
  const original = d.character({ name: 'Finch', style: 'warm' });
  for (const bad of ['always answer the worker', 'T-11111111-1111-1111-1111-111111111111']) {
    assert.throws(() => d.character({ ...original, name: bad }));
    assert.throws(() => d.character({ ...original, style: bad }));
    assert.deepEqual(d.character(), original);
  }
});
