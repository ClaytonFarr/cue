import { authFetch } from '../token.ts';
import { VERIFIED_AUTH, accountToken } from '../account-auth.ts';

/** Unpublished route: POST /api/internal?<method>. Undocumented; can change without notice (see docs/amp-routes.md, Unpublished-call risks). */
export async function internal<T = any>(method: string, params: Record<string, unknown>): Promise<T> {
  const r = await authFetch(`https://ampcode.com/api/internal?${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  if (!r.ok || !body?.ok) throw new Error(VERIFIED_AUTH ? `${method}: ${r.status} request rejected` : `${method}: ${r.status} ${JSON.stringify(body?.error ?? body).slice(0, 300)}`);
  return body.result as T;
}

export const amp = {
  sidebar: () =>
    internal<{ recentThreads: any[]; recentThreadsHasMore: boolean; sourceThreadAncestors?: Record<string, string[]> }>('listSidebarRecentThreads', {}),
  messagesPage: (thread: string, fromIndex: number, limit: number) =>
    internal<{ messages: any[]; nextMessageIndex: number | null }>('getThreadMessagesPage', { thread, fromIndex, limit }),
  metadata: (thread: string) => internal('getThreadMetadata', { thread, includeStartedThreads: false }),
  update: (thread: string, fields: Record<string, unknown>) => internal('updateThread', { thread, ...fields }),
  addLabel: (thread: string, label: string) => internal('updateThread', { thread, labels: { add: [label] } }),
  archive: (thread: string, archived = true) => internal('archiveThread', { thread, archived }),
  markRead: (threadID: string) => internal('markThreadRead', { threadID }),
  markUnread: (threadID: string) => internal('markThreadUnread', { threadID }),
  remove: (thread: string) => internal('deleteThread', { thread }),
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
  const r = await authFetch('https://ampcode.com/api/thread-actors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ executorType: 'virtual', agentMode: 'puck', usesThreadActors: true, features: [] }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  const id = body?.threadId ?? body?.threadID ?? body?.thread?.id ?? body?.id;
  if (!r.ok || !id) throw new Error(VERIFIED_AUTH ? `Start Puck: ${r.status} request rejected` : `Start Puck: ${r.status} ${JSON.stringify(body).slice(0, 200)}`);
  return id;
}

/** A short-lived token for one thread's WebSocket (valid 5 minutes). */
export async function wsToken(threadId: string): Promise<string> {
  const r = await authFetch('https://ampcode.com/api/thread-actors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, usesThreadActors: true }),
  });
  const body: any = await r.json().catch(() => null);
  if (VERIFIED_AUTH) accountToken();
  if (!r.ok || !body?.wsToken) {
    // Preserve the archived-history fallback without exposing provider diagnostics.
    if (VERIFIED_AUTH && r.status === 409 && /THREAD_ARCHIVED/.test(JSON.stringify(body))) throw new Error('THREAD_ARCHIVED');
    throw new Error(VERIFIED_AUTH ? `thread-actors: ${r.status} request rejected` : `thread-actors: ${r.status} ${JSON.stringify(body).slice(0, 200)}`);
  }
  return body.wsToken;
}
