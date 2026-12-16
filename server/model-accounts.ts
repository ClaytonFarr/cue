import fs from 'node:fs';
import { z } from 'zod';
import { type ChatGPT, RejectedGrant } from './chatgpt.ts';
import { PlanError } from './chatgpt-http.ts';
import { claudeTurn, type claudeStatus } from './claude-agent.ts';
import { ClaudeUnavailable, discussion, type ModelTurn } from './model-discussion.ts';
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
  explicit?: boolean;
  accounts: { name: string; saved: boolean }[];
  claude: Awaited<ReturnType<typeof claudeStatus>> | 'unchecked';
  notice?: string;
};

/** Construct only for a single local owner. Inspecting preferences never opens a browser or runs a CLI. */
export function modelAccounts(owner: () => string, gpt: Pick<ChatGPT, 'accounts' | 'active' | 'saved' | 'resume' | 'disconnect' | 'discuss'> & Partial<Pick<ChatGPT, 'identity'>>,
  login: (index: number | undefined, signal: AbortSignal) => Promise<string>, check: typeof claudeStatus, selectionFile?: string) {
  const user = owner();
  let scope = new AbortController();
  let claudeIdentity: string | undefined;
  let selected: AccountStatus['selected'] = 'puck', claude: AccountStatus['claude'] = 'unchecked';
  let expected: string | undefined;
  if (selectionFile && fs.existsSync(selectionFile)) {
    const saved = z.strictObject({ owner: z.literal(user), selected: z.union([index, z.enum(['puck', 'claude'])]), identity: z.string().min(1) })
      .parse(JSON.parse(fs.readFileSync(selectionFile, 'utf8')));
    selected = saved.selected;
    expected = saved.identity;
    if (typeof selected === 'number' && gpt.saved[selected]) gpt.resume(selected);
    // Claude verifies this identity against the CLI immediately before every turn.
    if (selected === 'claude') claudeIdentity = expected;
  }
  const identity = () => selected === 'puck' ? 'puck' : selected === 'claude' ? claudeIdentity : gpt.identity;
  let busy = false;
  function unavailable() {
    if (typeof selected === 'number' && gpt.active !== selected) return 'ChatGPT is signed out. Sign in again or choose another agent.';
    if (selected === 'claude' && claude !== 'claude.ai' && claude !== 'unchecked') return ClaudeUnavailable.notice;
    if (expected && expected !== identity()) return 'The agent account changed. Select an agent in Settings.';
  }
  function status(): AccountStatus {
    if (!user || owner() !== user || scope.signal.aborted) throw Error('Account changed');
    const saved = gpt.saved;
    return { selected, explicit: !!expected, claude, notice: unavailable(), accounts: gpt.accounts.map((name, i) => ({ name, saved: saved[i] })) };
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
          claudeIdentity = undefined;
          claude = await check(id => { claudeIdentity = id; });
          if (request.action === 'claude' && claude === 'claude.ai') selected = 'claude';
          break;
        case 'login': {
          await login(request.index, scope.signal);
          const active = gpt.active;
          if (active === null) throw Error();
          selected = active;
          break;
        }
        case 'resume':
          gpt.resume(request.index);
          selected = request.index;
          break;
        case 'disconnect':
          notice = await gpt.disconnect(request.index) ? 'ChatGPT confirmed revocation.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.';
      }
      if (request.action !== 'disconnect' && request.action !== 'check' && (request.action !== 'claude' || claude === 'claude.ai')) {
        const id = identity();
        if (selectionFile) {
          if (!id || owner() !== user || scope.signal.aborted) throw Error('Account changed');
          const temp = `${selectionFile}.${crypto.randomUUID()}`;
          fs.writeFileSync(temp, JSON.stringify({ owner: user, selected, identity: id }), { mode: 0o600, flag: 'wx' });
          fs.renameSync(temp, selectionFile);
        }
        expected = id;
      }
      const result = status();
      if (notice) result.notice = [notice, result.notice].filter(Boolean).join(' ');
      return result;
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
        const current = status();
        if (current.selected !== choice || current.notice) throw Error(current.notice ?? 'Account changed');
      }
      verify();
      const turn: ModelTurn = typeof choice === 'number' ? gpt.discuss.bind(gpt)
        : choice === 'claude' ? (text, propose, signal) => claudeTurn(text, propose, signal, undefined, claudeIdentity) : puck;
      const result = await turn(text, async args => { verify(); return propose(args); }, stop).catch(error => {
        if (!stop.aborted && choice === 'claude' && error instanceof ClaudeUnavailable) claude = error.method;
        throw error;
      });
      verify();
      return result;
    };
  }
  function start(access: AskAccess, puck: ModelTurn) {
    const session = scope.signal, choice = status().selected;
    return discussion(owner, async (focus, user) => (await currentAsk(access, focus, user))?.question ?? null,
      () => !session.aborted && status().selected === choice && !unavailable() ? String(choice) : '', bind(puck));
  }
  function close() {
    scope.abort();
  }
  return { status, change, bind, start, close, get session() { return scope.signal; }, get identity() {
    const id = identity();
    if (!id || unavailable() || busy) throw Error('Verify your agent account before continuing.');
    return id;
  } };
}
