/** Read-only. Run in a fresh process, never as part of helper startup. */
import fs from 'node:fs';
import path from 'node:path';

const [owner, id, ...extra] = process.argv.slice(2);
let stage = 'arguments';
try {
  if (!/^user_[A-Za-z0-9]+$/.test(owner ?? '') || extra.length ||
      (id !== undefined && !/^T-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))) throw Error();
  const scratch = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(scratch, { recursive: true });
  const home = fs.mkdtempSync(path.join(scratch, 'worker-preflight-'));
  try {
    process.env.CUE_HOME = home;
    process.env.CUE_LOCAL_AUTH = '1';
    const { verifySavedLogin } = await import('../server/token.ts');
    const { accountUserId } = await import('../server/account-auth.ts');
    stage = 'saved sign-in';
    await verifySavedLogin();
    stage = 'account match';
    if (accountUserId() !== owner) throw Error();
    if (id === undefined) {
      console.log('Account matched. No work read.');
    } else {
      const { amp } = await import('../server/amp/internal.ts');
      const { promptOrigin } = await import('../server/cue-family.ts');
      const { privateWorker } = await import('../server/sidebar.ts');
      stage = 'private standalone worker metadata';
      if (!await privateWorker(id, owner, code => { stage = code; })) throw Error();
      stage = 'owner start';
      const { messages } = await amp.messagesPage(id, 0, 1);
      if (messages.length !== 1 || promptOrigin(owner, messages[0]) !== 'owner') throw Error();
      console.log('Owner start found. Read-only check only. No delivery authority granted.');
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
} catch {
  console.error(`Preflight stopped: ${stage}. Nothing sent.`);
  process.exitCode = 1;
}
