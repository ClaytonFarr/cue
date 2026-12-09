/**
 * Smoke test for the private calls and the CLI routes the client uses. Run after each Amp CLI update:
 *   pnpm smoke          read-only checks
 *   pnpm smoke --full   also starts a throwaway orb chat, sends, queues, interrupts, answers a dialog,
 *                       labels, marks read, archives, then deletes it
 * Both end with the capability map's drift check (pnpm check:map).
 */
import '../env.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { amp as cli, newOrbChat, threadCommands } from './cli.ts';
import { amp, wsToken } from './internal.ts';
import { connections, whoPays } from './billing.ts';
import { threadSocket, type ThreadSocket } from './threadSocket.ts';
import { initializeLocalAuth, tokenSource } from '../token.ts';
import { LOCAL_AUTH } from '../account-auth.ts';

const full = process.argv.includes('--full');
let failed = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name} (${Date.now() - t} ms)${note ? ' - ' + note : ''}`);
  } catch (e: any) {
    failed++;
    console.log(`FAIL ${name} (${Date.now() - t} ms) - ${e.message}`);
  }
}
function waitFor(s: ThreadSocket, pred: (m: string, p: any) => boolean, ms = 90_000): Promise<any> {
  return new Promise((resolve, reject) => {
    for (const e of s.log) if (pred(e.method, e.params)) return resolve(e.params);
    const t = setTimeout(() => (un(), reject(new Error('timeout'))), ms);
    const un = s.subscribe((e) => {
      if (pred(e.method, e.params)) (clearTimeout(t), un(), resolve(e.params));
    });
  });
}

// A deploy runs this inside the Mac helper's environment (verified local mode): verify the key first, as the helper does.
if (LOCAL_AUTH) await initializeLocalAuth();
console.log(`token: ${tokenSource()}`);
let sample = '';
await check('listSidebarRecentThreads', async () => {
  const r = await amp.sidebar();
  sample = r.recentThreads[0]?.id;
  if (!sample) throw new Error('no threads');
  if (!('origin' in r.recentThreads[0]) && !('hasUnreadMessages' in r.recentThreads[0])) throw new Error('fields changed');
  return `${r.recentThreads.length} threads`;
});
await check('getThreadMessagesPage', async () => {
  const r = await amp.messagesPage(sample, 0, 1);
  if (!r.messages?.[0]?.meta) throw new Error('no first message meta');
});
await check('getThreadMetadata', async () => void (await amp.metadata(sample)));
await check('thread-actors wsToken', async () => void (await wsToken(sample)));
await check('WebSocket client_resume', async () => {
  const s = threadSocket(sample);
  const release = s.hold();
  await s.open();
  const n = s.log.filter((e) => e.method === 'message_added').length;
  release();
  s.close();
  if (!n) throw new Error('no messages replayed');
  return `${n} messages`;
});
await check('amp runner list', async () => void (await cli(['runner', 'list'])));
// Who pays in the model picker comes from the CLI's connection list (server/amp/billing.ts).
await check('amp config model-providers list (who pays)', async () => {
  const c = await connections();
  if (!c) throw new Error('the connection list could not be read');
  const modes = (await amp.agentModes()).filter((m: any) => m.pickerModel && !m.dial);
  const served = modes.filter((m: any) => whoPays(m.key, c).kind === 'connection').length;
  if (c.some((x) => x.active && /claude_sub|chatgpt|anthropic|openai|xai|meta/.test(x.type)) && !served) throw new Error('connections listed, but none serves a model');
  return `${c.length} connections; ${served} of ${modes.length} models served by them`;
});

if (full) {
  let id = '';
  await check('new orb chat (amp -ox)', async () => {
    id = await newOrbChat('Smoke test for the custom client. Reply with the single word: ready');
    return id;
  });
  if (id) {
    const s = threadSocket(id);
    s.hold();
    await check('first turn ends', async () => {
      await s.open();
      await waitFor(s, (m, p) => m === 'message_added' && p.message.role === 'assistant');
      await waitFor(s, (m, p) => m === 'agent_state' && p.state === 'idle');
    });
    const mode = () => [...s.log].reverse().find((e) => e.method === 'agent_state')?.params.agentMode ?? 'smart';
    await check('send, queue while working, interrupt', async () => {
      await s.send('Count slowly from 1 to 200, one number per line.', mode());
      await waitFor(s, (m, p) => m === 'agent_state' && p.state !== 'idle');
      await s.send('Queued message: reply with the word queued.', mode());
      await waitFor(s, (m) => m === 'queued_message_added', 20_000);
      await s.cancel();
      await waitFor(s, (m, p) => m === 'message_added' && p.message.role === 'assistant' && JSON.stringify(p.message.content).includes('queued'));
      await waitFor(s, (m, p) => m === 'agent_state' && p.state === 'idle');
    });
    await check('dialog (ui.select) answered', async () => {
      await s.send("Call ask_user_choice with question 'Smoke' and options Alpha and Beta, then reply with my choice.", mode());
      const req = await waitFor(s, (m, p) => m === 'plugin_message' && p.message?.event === 'plugin.ui.request_added');
      await s.respondDialog(req.message.data.request.requestId, 'Beta');
      await waitFor(s, (m, p) => m === 'message_added' && p.message.role === 'user' && JSON.stringify(p.message.content).includes('Beta'));
    });
    await check('label, mark read, archive', async () => {
      await threadCommands.label(id, 'smoke');
      await amp.markRead(id);
      await threadCommands.archive(id);
      const meta: any = await amp.metadata(id);
      if (!meta.archived && !meta.meta?.archived) return 'archived flag not visible in metadata';
    });
    s.close();
    await check('delete chat', async () => void (await threadCommands.remove(id)));
  }
}

await check('capability map (pnpm check:map)', async () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/check-capability-map.mjs', import.meta.url))], { encoding: 'utf8' });
  process.stdout.write(r.stdout.split('\n').filter((l) => /^(warn|FAIL) /.test(l)).map((l) => `     ${l}\n`).join(''));
  if (r.status !== 0) throw new Error('the map and the code or its counts differ; see above');
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
