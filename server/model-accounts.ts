import { z } from 'zod';
import { type ChatGPT, RejectedGrant } from './chatgpt.ts';
import { PlanError } from './chatgpt-http.ts';
import { claudeTurn, type claudeStatus } from './claude-agent.ts';
import { discussion, type ModelTurn } from './model-discussion.ts';
import { currentAsk, type AskAccess } from './current-ask.ts';

const index = z.number().int().nonnegative();
const command = z.union([
  z.strictObject({ action: z.enum(['puck', 'check', 'claude']) }),
  z.strictObject({ action: z.literal('login'), index: index.optional() }),
  z.strictObject({ action: z.enum(['resume', 'disconnect']), index }),
]);
export type AccountCommand = z.infer<typeof command>;
export type AccountStatus = {
  selected: 'puck' | 'claude' | number;
  accounts: { name: string; saved: boolean }[];
  claude: Awaited<ReturnType<typeof claudeStatus>> | 'unchecked';
  notice?: string;
};

/** Construct only for a single local owner. Inspecting preferences never opens a browser or runs a CLI. */
export function modelAccounts(owner: () => string, gpt: Pick<ChatGPT, 'accounts' | 'active' | 'saved' | 'resume' | 'disconnect' | 'discuss'>,
  login: (index: number | undefined, signal: AbortSignal) => Promise<string>, check: typeof claudeStatus) {
  const user = owner();
  let scope = new AbortController();
  let selected: AccountStatus['selected'] = 'puck', claude: AccountStatus['claude'] = 'unchecked';
  let busy = false;
  function status(): AccountStatus {
    if (!user || owner() !== user || scope.signal.aborted) throw Error('Account changed');
    if (typeof selected === 'number' && gpt.active !== selected) selected = 'puck';
    const saved = gpt.saved;
    return { selected, claude, accounts: gpt.accounts.map((name, i) => ({ name, saved: saved[i] })) };
  }
  async function change(input: unknown): Promise<AccountStatus> {
    if (busy) throw Error('Account change in progress');
    const parsed = command.safeParse(input);
    if (!parsed.success) throw Error('Invalid account request');
    const request = parsed.data;
    const before = status();
    if ('index' in request && request.index !== undefined && !before.accounts[request.index]) throw Error('Unknown account');
    busy = true;
    scope.abort();
    scope = new AbortController();
    try {
      let notice: string | undefined;
      switch (request.action) {
        case 'puck': selected = 'puck'; break;
        case 'check':
        case 'claude':
          if (request.action === 'claude' && claude !== 'claude.ai') throw Error();
          claude = await check();
          if (claude !== 'claude.ai' && selected === 'claude') selected = 'puck';
          if (request.action === 'claude' && claude === 'claude.ai') selected = 'claude';
          break;
        case 'login':
          await login(request.index, scope.signal);
          selected = gpt.active ?? 'puck';
          break;
        case 'resume':
          gpt.resume(request.index);
          selected = request.index;
          break;
        case 'disconnect':
          if (selected === request.index) selected = 'puck';
          notice = await gpt.disconnect(request.index) ? 'ChatGPT confirmed revocation.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.';
      }
      return { ...status(), notice };
    } catch (error) {
      if (error instanceof RejectedGrant || error instanceof PlanError) throw error;
      throw Error('Account change failed. Check the connection and try again.');
    } finally { busy = false; }
  }
  function bind(puck: ModelTurn): ModelTurn {
    if (busy) throw Error('Account change in progress');
    const choice = status().selected, session = scope.signal;
    return async (text, propose, signal) => {
      const stop = AbortSignal.any([session, signal]);
      function verify() {
        stop.throwIfAborted();
        if (status().selected !== choice) throw Error('Account changed');
      }
      verify();
      const turn = typeof choice === 'number' ? gpt.discuss.bind(gpt)
        : choice === 'claude' ? claudeTurn : puck;
      const result = await turn(text, async args => { verify(); return propose(args); }, stop);
      verify();
      return result;
    };
  }
  function start(access: AskAccess, puck: ModelTurn) {
    const session = scope.signal, choice = status().selected;
    return discussion(owner, async (focus, user) => (await currentAsk(access, focus, user))?.question ?? null,
      () => !session.aborted && status().selected === choice ? String(choice) : '', bind(puck));
  }
  function close() {
    scope.abort();
  }
  return { status, change, bind, start, close };
}
