import { z } from 'zod';
import { type ChatGPT, RejectedGrant } from './chatgpt.ts';
import { PlanError } from './chatgpt-http.ts';
import { claudeTurn, type claudeLogin, type claudeStatus } from './claude-agent.ts';
import { AgentUnavailable, ClaudeUnavailable, discussion, type ModelTurn } from './model-discussion.ts';
import { currentAsk, type AskAccess } from './current-ask.ts';

const id = z.string().startsWith('chatgpt:');
const command = z.union([
  z.strictObject({ action: z.enum(['puck', 'check']) }),
  z.strictObject({ action: z.literal('claude'), email: z.string().min(1) }),
  z.strictObject({ action: z.literal('login'), id: id.optional() }),
  z.strictObject({ action: z.enum(['resume', 'disconnect']), id }),
]);
export type AccountCommand = z.infer<typeof command>;
export type AccountStatus = {
  selected: string;
  codexAvailable: boolean;
  accounts: ChatGPT['choices'];
  claude: Awaited<ReturnType<typeof claudeStatus>> | 'unchecked';
  claudeEmail?: string;
  blocked: boolean;
  notice?: string;
};

/** Construct only for a single local owner. Inspecting preferences never opens a browser or runs a CLI. */
export function modelAccounts(owner: () => string, gpt: Pick<ChatGPT, 'codexAvailable' | 'choices' | 'activeId' | 'resume' | 'disconnect' | 'discuss'>,
  login: (id: string | undefined, signal: AbortSignal) => Promise<string>, check: typeof claudeLogin) {
  const user = owner();
  let scope = new AbortController();
  let selected: AccountStatus['selected'] = 'puck', claude: AccountStatus['claude'] = 'unchecked';
  let claudeEmail: string | undefined, selectedEmail: string | undefined;
  let busy = false;
  function unavailable(codexAvailable = gpt.codexAvailable) {
    if (selected.startsWith('chatgpt:') && gpt.activeId !== selected) return 'ChatGPT is signed out. Sign in again or choose another agent.';
    if (selected.startsWith('chatgpt:') && !codexAvailable) return 'Codex is unavailable. Repair Cue or choose another agent.';
    if (selected === 'claude' && (!claudeEmail || claudeEmail !== selectedEmail)) return ClaudeUnavailable.notice;
  }
  function status(): AccountStatus {
    if (!user || owner() !== user || scope.signal.aborted) throw Error('Account changed');
    const { codexAvailable } = gpt;
    const notice = unavailable(codexAvailable);
    return { selected, codexAvailable, claude, claudeEmail, blocked: !!notice, notice, accounts: gpt.choices };
  }
  async function change(input: unknown): Promise<AccountStatus> {
    if (busy) throw Error('Account change in progress');
    const parsed = command.safeParse(input);
    if (!parsed.success) throw Error('Invalid account request');
    const request = parsed.data;
    const before = status();
    if ('id' in request && request.id !== undefined && !before.accounts.some(a => a.id === request.id)) throw Error('Unknown account');
    if ((request.action === 'login' || request.action === 'resume') && !before.codexAvailable) throw Error('Codex is unavailable.');
    if (request.action === 'claude' && request.email !== claudeEmail) throw Error('Check your Claude Code login again.');
    busy = true;
    scope.abort();
    scope = new AbortController();
    try {
      let notice: string | undefined;
      switch (request.action) {
        case 'puck': selected = 'puck'; break;
        case 'check':
        case 'claude': {
          const login = await check();
          claude = typeof login === 'string' ? login : 'claude.ai';
          claudeEmail = typeof login === 'string' ? undefined : login.email;
          if (request.action === 'claude') {
            if (request.email === claudeEmail) {
              selected = 'claude';
              selectedEmail = claudeEmail;
            } else notice = 'Claude Code login changed. Review the login before choosing it.';
          }
          break;
        }
        case 'login': {
          await login(request.id, scope.signal);
          const active = gpt.activeId;
          if (active === null) throw Error();
          selected = active;
          break;
        }
        case 'resume':
          gpt.resume(request.id);
          selected = request.id;
          break;
        case 'disconnect':
          notice = await gpt.disconnect(request.id) ? 'ChatGPT acknowledged the revocation request.' : 'Remote revocation unconfirmed. Check ChatGPT Settings.';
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
        if (current.selected !== choice) throw Error('Account changed');
        if (current.blocked) throw new AgentUnavailable(current.notice);
      }
      verify();
      const turn: ModelTurn = choice === 'puck' ? puck : choice === 'claude'
        ? (input, tool, signal) => claudeTurn(input, tool, signal, undefined, selectedEmail) : gpt.discuss.bind(gpt);
      const result = await turn(text, async args => { verify(); return propose(args); }, stop).catch(error => {
        if (choice.startsWith('chatgpt:')) verify();
        if (!stop.aborted && choice === 'claude' && error instanceof ClaudeUnavailable) {
          claude = error.method;
          claudeEmail = undefined;
        }
        throw error;
      });
      verify();
      return result;
    };
  }
  function start(access: AskAccess, puck: ModelTurn) {
    const session = scope.signal, choice = status().selected;
    return discussion(owner, async (focus, user) => (await currentAsk(access, focus, user))?.question ?? null,
      () => {
        if (session.aborted || owner() !== user) return '';
        const notice = unavailable();
        if (notice) throw new AgentUnavailable(notice);
        return choice;
      }, bind(puck));
  }
  function close() {
    scope.abort();
  }
  return { status, change, bind, start, close };
}
