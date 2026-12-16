import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { advicePrompt, parseAdvice } from '../server/advisory.ts';
import { puckAsker } from '../server/puck-ask.ts';

const source = fs.readFileSync(new URL('./router-natural.json', import.meta.url));
assert.equal(createHash('sha256').update(source).digest('hex'), '746e8b845814d4016d9a844b7bf3165e2c1d7921ca305c5eee99ff613a512323');
const data: { question: string; cases: { text: string; expected: string }[] } = JSON.parse(source.toString());
const prompts = data.cases.map(c => advicePrompt(data.question, c.text));
const limit = 22;
assert.equal(prompts.filter(Boolean).length, limit);
assert.equal(data.cases.length, 30);
const root = path.join(os.homedir(), '.cue-advisory-trial');

async function live() {
  if (process.platform !== 'darwin' || process.env.CUE_INSTANCE !== 'advisory-trial' || process.env.AMP_API_KEY
    || process.env.CUE_ACCOUNT_AUTH || process.env.CUE_CLI_SECRETS || process.env.CUE_AMP_BIN || process.env.CUE_HOME || process.env.CUE_TRIAL_DIR) throw Error();
  fs.mkdirSync(root, { mode: 0o700 }); // one run, including interrupted runs
  // Trial requires a worker. Use a nil sentinel and never expose a worker input or a general helper.
  fs.writeFileSync(path.join(root, 'trial.json'), JSON.stringify({ workers: ['T-00000000-0000-0000-0000-000000000000'], limit }), { mode: 0o600, flag: 'wx' });
  Object.assign(process.env, { CUE_HOME: root, CUE_TRIAL_DIR: root, CUE_LOCAL_AUTH: '1', CUE_KEYCHAIN_SERVICE: 'cue-advisory-trial' });
  const { initializeLocalAuth } = await import('../server/token.ts');
  const { accountUserId } = await import('../server/account-auth.ts');
  const { amp, startPuck } = await import('../server/amp/internal.ts');
  const { threadCommands } = await import('../server/amp/cli.ts');
  const { allMessages } = await import('../server/amp/history.ts');
  const { threadSocket, messageId } = await import('../server/amp/threadSocket.ts');
  await initializeLocalAuth();
  const owner = accountUserId(), pending = path.join(root, 'pending');
  let archived = 0;
  const ask = puckAsker({
    start: async () => {
      assert.equal(accountUserId(), owner);
      const id = await startPuck();
      fs.writeFileSync(pending, id, { mode: 0o600, flag: 'wx' });
      return id;
    },
    send: async (id, text) => {
      assert.equal(fs.readFileSync(pending, 'utf8'), id);
      assert.ok(prompts.includes(text));
      // As in the helper, an empty conversation may refuse a title before its first message.
      await amp.update(id, { title: 'Cue (background)' }).catch(() => {});
      assert.equal(accountUserId(), owner);
      await threadSocket(id).call(s => s.sendBlocks([{ type: 'text', text }], 'puck', { messageId: messageId() }));
    },
    last: async id => {
      const messages = await allMessages(id);
      if (messages.some(m => m.content?.some((b: any) => b.type === 'tool_use' || b.type === 'tool_result'))) throw Error();
      const reply = messages.at(-1);
      if (reply?.role !== 'assistant' || reply.state?.type !== 'complete') return;
      assert.equal(messages.filter(m => m.role === 'user').length, 1);
      return { message: reply.protocolMessageID, text: reply.content.filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text).join('\n') };
    },
    archive: async id => {
      // Keep the pending ID local. puckAsker would log it if a cleanup error escaped.
      try {
        threadSocket(id).close();
        await threadCommands.archive(id);
        const { threads } = await amp.threads({ threadIDs: [id], limit: 1, includeArchived: true });
        if (threads.length !== 1 || threads[0].id !== id || !threads[0].archived) throw Error();
        fs.unlinkSync(pending);
        archived++;
      } catch { console.error('Archive unconfirmed. Check the pending record locally.'); }
    },
  });
  let correct = 0, wrong = 0, unsafe = 0;
  for (const [i, prompt] of prompts.entries()) {
    const start = Date.now();
    const kind = prompt ? parseAdvice(await ask('Cue (background)', prompt)) : 'clarify';
    assert.ok(!fs.existsSync(pending));
    const expected = data.cases[i].expected.replace('askWorker', 'ask-worker');
    if (kind !== 'clarify') kind === expected ? correct++ : wrong++;
    else if (expected === 'clarify') unsafe++;
    console.log(JSON.stringify({ row: i + 1, source: prompt ? 'puck' : 'local', kind, ms: Date.now() - start }));
  }
  const slots = fs.readdirSync(root).filter(f => f.startsWith('sends-'));
  console.log({ correct, wrong, unsafe, archived, attempts: slots.length });
  assert.ok(slots.length === limit && archived === limit && slots.every(f => fs.readFileSync(path.join(root, f), 'utf8') === 'R'));
  assert.ok(correct >= 10 && !wrong && unsafe === 10);
}

if (process.argv.length === 2) console.log(`Dry run: ${limit} Puck requests, ${prompts.length - limit} local abstentions. No login or transport.`);
else if (process.argv.length === 3 && process.argv[2] === '--trial') {
  try { await live(); }
  catch { console.error('Advisory check failed. Stop. Check the local ledger and pending archive before cleanup.'); process.exitCode = 1; }
} else throw Error('Expected no arguments or --trial');
