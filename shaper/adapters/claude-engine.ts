import { execFile } from 'node:child_process';
import type { Engine } from '../core/seams.ts';
import { gate } from './gates.ts';

/**
 * Engine: Claude Agent SDK. Signed in with a Claude plan (`claude auth login`), it draws from the plan's
 * limits; with ANTHROPIC_API_KEY set, it uses the key (docs/build-plan.md, "Paying").
 * Our instructions are appended to Claude Code's prompt; our gate decides every tool call that asks.
 */

// Loaded at run time: the SDK ships a native binary, so the live build keeps it external.
const sdk = () => import('@anthropic-ai/claude-agent-sdk');

/** Claude Code tools our agent does not use: questions, plan mode, worktrees, schedules, notifications. */
const DISALLOWED = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree', 'CronCreate', 'CronDelete', 'CronList', 'PushNotification', 'RemoteTrigger'];

export const claudeEngine: Engine = {
  id: 'claude',
  label: 'Claude',

  status: () =>
    new Promise((resolve) =>
      execFile('claude', ['auth', 'status'], { timeout: 15_000 }, (err, out) => {
        if (process.env.ANTHROPIC_API_KEY) return resolve({ ok: true, detail: 'API key (ANTHROPIC_API_KEY)' });
        try {
          const s = JSON.parse(out);
          if (s.loggedIn) return resolve({ ok: true, detail: s.subscriptionType ? `Claude ${s.subscriptionType} plan` : `Signed in (${s.authMethod})` });
        } catch {}
        resolve({ ok: false, detail: err ? 'Claude Code not found: install it, then run `claude auth login`' : 'Not signed in: run `claude auth login`' });
      }),
    ),

  async runTurn({ folder, instructions, text, resume, protectedDirs, signal, emit }) {
    const { query } = await sdk();
    const abortController = new AbortController();
    signal.addEventListener('abort', () => abortController.abort(), { once: true });
    let session = resume ?? '';
    let model = '';
    const q = query({
      prompt: text,
      options: {
        cwd: folder,
        resume: resume ?? undefined,
        abortController,
        // No user or project settings: hooks, skills and permission rules from elsewhere don't apply.
        settingSources: [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: instructions },
        disallowedTools: DISALLOWED,
        permissionMode: 'default',
        canUseTool: async (tool, input) => {
          const why = gate({ folder, protectedDirs, tool, input });
          return why ? { behavior: 'deny', message: why } : { behavior: 'allow', updatedInput: input };
        },
      },
    });
    let failure: string | null = null;
    for await (const m of q as AsyncIterable<any>) {
      if (m.session_id) session = m.session_id;
      if (m.type === 'assistant') {
        if (m.message?.model && m.message.model !== model) emit({ type: 'model', model: (model = m.message.model) });
        for (const b of m.message?.content ?? []) {
          if (b.type === 'text') emit({ type: 'text', id: m.message.id, text: b.text });
          else if (b.type === 'thinking' && b.thinking) emit({ type: 'reasoning', id: m.message.id, text: b.thinking });
          else if (b.type === 'tool_use') emit({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
        }
      } else if (m.type === 'user') {
        for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
          if (b.type !== 'tool_result') continue;
          const out = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: any) => c.text ?? `[${c.type}]`).join('\n');
          emit({ type: 'tool_result', id: b.tool_use_id, output: out, error: Boolean(b.is_error) });
        }
      } else if (m.type === 'result' && m.subtype !== 'success') {
        failure = (m.errors ?? []).join('\n') || m.subtype;
      }
    }
    if (failure && !signal.aborted) throw new Error(failure);
    return { session };
  },
};
