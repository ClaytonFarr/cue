import { execFile } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { accountUserId, LOCAL_AUTH, onAccountAuthStop } from './account-auth.ts';
import { ChatGPT } from './chatgpt.ts';
import { login } from './chatgpt-login.ts';
import { claudeStatus } from './claude-agent.ts';
import { MODE, PATHS, PORTAL_CHECK } from './config.ts';
import { readJSON } from './http.ts';
import { modelAccounts } from './model-accounts.ts';
import { trial, readOnly } from './trial.ts';

let accounts: ReturnType<typeof modelAccounts> | undefined;

export function localModels() {
  if (!LOCAL_AUTH || PORTAL_CHECK || MODE === 'preview' || trial || readOnly) throw Error('Local setup unavailable');
  const owner = accountUserId();
  if (!accounts) {
    const client = new ChatGPT(path.join(PATHS.state, 'agents', owner), fetch);
    const open = async (url: string) => {
      accountUserId();
      await promisify(execFile)(process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open', [url], { timeout: 15_000 });
    };
    accounts = modelAccounts(accountUserId, client, (index, signal) => login(client, open, index, signal), claudeStatus);
    onAccountAuthStop(() => { accounts?.close(); accounts = undefined; });
  }
  return accounts;
}

export async function modelSetup(req: IncomingMessage) {
  const host = `127.0.0.1:${req.socket.localPort}`;
  const from = req.headers.origin;
  if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== host || (from && from !== `http://${host}`)
    || (req.method === 'POST' && (!from || req.headers['content-type'] !== 'application/json'))) throw Error('Use the local Cue window');
  const setup = localModels();
  if (req.method === 'GET') return setup.status();
  const body = await readJSON(req, 4096).catch(() => { throw Error('Invalid account request'); });
  return setup.change(body);
}
