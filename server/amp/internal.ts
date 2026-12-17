import { authFetch } from '../token.ts';
import { trial, denied, readOnly } from '../trial.ts';
import { VERIFIED_AUTH, accountToken } from '../account-auth.ts';

/** Unpublished route: POST /api/internal?<method>. Undocumented; can change without notice (see docs/amp-routes.md, Unpublished-call risks). */
export async function internal<T = any>(method: string, params: Record<string, unknown>): Promise<T> {
  if (trial) {
    if (method === 'listSidebarRecentThreads') {
      // The ordinary sidebar is account-wide. Never fetch it and filter afterwards.
      const { threads } = await amp.threads({ limit: trial.workers.size });
      return { recentThreads: threads, recentThreadsHasMore: false } as T;
    }
    if (method === 'listThreads') {
      const ids = params.threadIDs ?? [...trial.workers];
      if (!Array.isArray(ids)) denied();
      for (const id of ids) trial.read(id);
      if (!ids.length) return { threads: [] } as T;
      params = { ...params, threadIDs: ids };
    } else if (method === 'getThreadMessagesPage') {
      trial.read(params.thread as string);
      console.info('trial history page', params.thread, params.fromIndex, params.limit);
    } else if (method === 'updateThread' && Object.keys(params).length === 2 && params.title === 'Cue (background)' && !trial.workers.has(params.thread as string)) {
      trial.read(params.thread as string);
      trial.write();
    }
    else if (method !== 'getAgentSettings' && method !== 'listAgentModes') denied();
  }
  const r = await authFetch(`https://ampcode.com/api/internal?${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  if (!r.ok || !body?.ok) throw refusal(method, r.status, body);
  if (trial && method === 'listThreads' && !body.result.threads.every((t: any) => (params.threadIDs as string[]).includes(t.id))) denied();
  return body.result as T;
}

/**
 * Amp's refusal in plain words for the screen. Amp often refuses with HTTP 200 and `ok: false` (O 2026-12-08:
 * `{"ok":false,"error":{"code":"thread-not-found"}}` for a missing thread), so its error code decides: `thread-not-found`
 * is 404, which callers read as gone; anything else is 502. The log gets the call and Amp's short code only, because
 * Amp's message can echo private detail (account auth: no provider diagnostics).
 */
export function refusal(what: string, status: number, body: any) {
  const raw = body?.error?.code;
  const code = typeof raw === 'string' && /^[A-Za-z][\w-]{0,59}$/.test(raw) ? raw : null;
  console.error(`amp ${what}: HTTP ${status}${code ? ` ${code}` : ''}${VERIFIED_AUTH ? '' : ` ${JSON.stringify(body).slice(0, 300)}`}`);
  const gone = Boolean(code && /^thread[-_]not[-_]found$/i.test(code));
  return Object.assign(new Error(gone ? 'Amp no longer has this.' : "Amp didn't answer just now."), { status: gone ? 404 : 502, ampCode: status === 429 ? 'rate-limit-exceeded' : code });
}

export const amp = {
  sidebar: () =>
    internal<{ recentThreads: any[]; recentThreadsHasMore: boolean; sourceThreadAncestors?: Record<string, string[]> }>('listSidebarRecentThreads', {}),
  messagesPage: (thread: string, fromIndex: number, limit: number) =>
    internal<{ messages: any[]; nextMessageIndex: number | null }>('getThreadMessagesPage', { thread, fromIndex, limit }),
  metadata: (thread: string) => internal('getThreadMetadata', { thread, includeStartedThreads: false }),
  update: (thread: string, fields: Record<string, unknown>) => internal('updateThread', { thread, ...fields }),
  markRead: (threadID: string) => internal('markThreadRead', { threadID }),
  markUnread: (threadID: string) => internal('markThreadUnread', { threadID }),
  threads: (o: { limit: number; offset?: number; includeArchived?: boolean; threadIDs?: string[] }) =>
    internal<{ threads: any[] }>('listThreads', { offset: 0, includeArchived: false, ...o }),
  /** The model picker's list: top models, summaries, Staff Pick, efforts (docs/capability-map.md, Threads). */
  agentModes: () => internal<any[]>('listAgentModes', { client: 'model-picker' }),
  /** Scheduled automations (docs/capability-map.md, Automations). One adds its saved prompt. */
  automations: () => internal<{ automations: any[] }>('listAutomations', {}).then((r) => r.automations ?? []),
  automation: (automationID: string) => internal('getAutomation', { automationID }),
  /** Pause (`enabled: false`) or resume; Amp returns the automation as it now is. */
  setAutomationEnabled: (automationID: string, enabled: boolean) => internal('updateAutomation', { automationID, enabled }),
  deleteAutomation: (automationID: string) => internal('deleteAutomation', { automationID }),
  startedThreads: (thread: string) =>
    internal<{ startedThreads?: { threadID: string; title: string }[] }>('getThreadMetadata', { thread, includeStartedThreads: true }).then((m) => m.startedThreads ?? []),
};

/** A new Puck conversation (docs/capability-map.md, Puck). Returns its thread ID. It gets no automatic title. */
export async function startPuck(): Promise<string> {
  if (readOnly) denied();
  trial?.write();
  const r = await authFetch('https://ampcode.com/api/thread-actors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ executorType: 'virtual', agentMode: 'puck', usesThreadActors: true, features: [] }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  const id = body?.threadId ?? body?.threadID ?? body?.thread?.id ?? body?.id;
  if (!r.ok || !id) throw refusal('start Puck', r.status, body);
  trial?.reading(id);
  return id;
}

/** A short-lived token for one thread's WebSocket (valid 5 minutes). */
export async function wsToken(threadId: string): Promise<string> {
  if (readOnly) denied();
  trial?.read(threadId);
  const r = await authFetch('https://ampcode.com/api/thread-actors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, usesThreadActors: true }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  if (!r.ok || !body?.wsToken) {
    // Preserve the archived-history fallback without exposing provider diagnostics.
    if (r.status === 409 && /THREAD_ARCHIVED/.test(JSON.stringify(body))) throw new Error('THREAD_ARCHIVED');
    throw refusal('thread-actors', r.status, body);
  }
  return body.wsToken;
}
