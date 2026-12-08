/**
 * Sample Data (developer only, Demo States panel): the whole app shows made-up work instead of the person's, in this
 * tab until switched back to Live Data. The page answers the reads that carry the person's work (Work, Home's asks,
 * chats, Spaces, Puck conversations, boxes); settings and the account stay real. Like a demo state it sends nothing
 * and keeps no drafts (ui/lib/demo-states.ts, ui/lib/api.ts), and a demo state applies on top of it.
 */
import { BASE } from './api.ts';

const KEY = 'amc:sample';
export function sampleOn() { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setSample(on: boolean) {
  try { if (on) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); } catch { /* Storage denied: Live Data only. */ }
  // Home, not the page that was open: its URL may name a chat or topic from the other data.
  location.assign(BASE);
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const PROJECTS = [
  { id: 'sample-p1', name: 'Product', namespace: 'sample', repo: null },
  { id: 'sample-p2', name: 'Marketing', namespace: 'sample', repo: null },
  { id: 'sample-p3', name: 'Studio', namespace: 'sample', repo: null },
];
type Row = { id: string; kind: 'chat' | 'space'; title: string; project: number | null; hours: number; pinned?: boolean; waiting?: string; text: string };
const ROWS: Row[] = [
  { id: 'T-sample-checkout', kind: 'chat', title: 'Checkout redesign', project: 0, hours: 1, waiting: 'Change checkout before the launch?',
    text: 'The new checkout is built behind a flag. Turning it on changes the payment step for every buyer, so it waits for you.\n\nChange checkout before the launch?' },
  { id: 'T-sample-onboarding', kind: 'chat', title: 'Onboarding emails', project: 0, hours: 5, text: 'Drafted the three onboarding emails and checked the links. Nothing needs you here.' },
  { id: 'T-sample-launch', kind: 'space', title: 'Launch', project: 1, hours: 2, text: 'The launch Space: copy, timing and the press list.' },
  { id: 'T-sample-copy', kind: 'chat', title: 'Launch copy', project: 1, hours: 3, waiting: 'Keep the launch copy ready but unpublished?',
    text: 'The launch copy is final and reviewed. Publishing it is your call.\n\nKeep the launch copy ready but unpublished?' },
  { id: 'T-sample-research', kind: 'chat', title: 'Buyer research', project: 2, hours: 8, pinned: true, waiting: 'Which buyer group should the next interviews cover?',
    text: 'Six interviews are summarized. Two buyer groups stand out, and the next round can cover only one.\n\nWhich buyer group should the next interviews cover?' },
  { id: 'T-sample-notes', kind: 'chat', title: 'Weekly notes', project: null, hours: 30, text: 'Collected this week\u2019s notes into one page.' },
];
const item = (r: Row) => ({
  id: r.id, kind: r.kind, title: r.title, updatedAt: hoursAgo(r.hours), unread: r.hours < 4, state: 'idle', pinned: Boolean(r.pinned),
  projectId: r.project === null ? null : PROJECTS[r.project].id, projectName: r.project === null ? null : PROJECTS[r.project].name,
  repo: null, model: r.kind === 'space' ? null : 'smart', status: r.waiting ?? null, waitingOnInput: r.waiting ? true : false, asking: r.waiting ?? null, archived: false,
});
const PUCK = [{ id: 'T-sample-puck', title: 'What to do first this week', updatedAt: hoursAgo(20), pinned: false }];

function sidebar() {
  const items = ROWS.map(item);
  const loose = items.filter(i => !i.pinned);
  const byTime = (a: { updatedAt: string }, b: { updatedAt: string }) => b.updatedAt.localeCompare(a.updatedAt);
  return {
    work: items, coverage: { loaded: items.length, limit: 200, complete: true },
    pinned: items.filter(i => i.pinned),
    projects: PROJECTS.map(p => ({ ...p, spaces: loose.filter(i => i.kind === 'space' && i.projectId === p.id).sort(byTime), chats: loose.filter(i => i.kind === 'chat' && i.projectId === p.id).sort(byTime) })),
    spaces: loose.filter(i => i.kind === 'space' && !i.projectId), recent: loose.filter(i => i.kind === 'chat' && !i.projectId).sort(byTime),
  };
}
/** Home's asks: one for each sample chat that waits on the person, with that chat as its source. */
function cue() {
  const asking = ROWS.filter(r => r.waiting);
  const subjects = asking.map(r => ({ id: `sample-s-${r.id}`, title: r.title, project: r.project === null ? null : { id: null, name: PROJECTS[r.project].name } }));
  const asks = asking.map((r, i) => ({
    id: `sample-a-${r.id}`, subject: subjects[i].id, state: 'open', returnAt: null, openedAt: Date.parse(hoursAgo(r.hours)), updatedAt: Date.parse(hoursAgo(r.hours)), outcome: null, pending: null,
    question: r.waiting, summary: r.text.split('\n\n')[0], blocking: i < 2 ? 'Sample work waiting on this answer' : null, dueAt: null,
    sources: [{ thread: r.id, message: `M-${r.id}`, hash: 'sample' }],
  }));
  return { generation: 'sample', record: { revision: 1, subjects, asks, priorities: [], visits: [], directions: [] }, staleSources: [], unavailable: { asks: [], visits: [], subjects: [] } };
}

/** The page's answer for one read in Sample Data, or undefined to let the helper answer (settings, account, models). */
export function sampleAnswer(path: string): { status: number; body: unknown } | undefined {
  const ok = (body: unknown) => ({ status: 200, body });
  if (path === 'sidebar') return ok(sidebar());
  if (path === 'coordinator') return ok({ scope: { kind: 'personal', ownerId: 'sample' }, helperId: 'sample', work: sidebar().work, conversations: PUCK, coverage: { loaded: ROWS.length, limit: 200, complete: true }, observedAt: new Date().toISOString() });
  if (path === 'cue') return ok(cue());
  if (path === 'cue/directions') return ok({ enabled: false, directions: [] });
  if (path === 'puck') return ok(PUCK);
  if (path === 'projects') return ok(PROJECTS);
  if (/^spaces\/T-[\w-]+\/catchup$/.test(path)) return ok({ since: null, threads: [] });
  if (/^(coordinator\/topics|automations|chats)\//.test(path)) return { status: 404, body: { error: 'Not in the sample data' } };
  if (path === 'boxes') return ok([{ id: 'sample-box', name: 'sample-site', namespace: 'sample' }]);
  if (path === 'titles') return ok(Object.fromEntries(ROWS.map(r => [r.id, { title: r.title }])));
  const space = /^spaces\/(T-[\w-]+)\/threads$/.exec(path);
  if (space) return ok(space[1] === 'T-sample-launch' ? [{ ...item(ROWS[3]), depth: 0 }] : []);
  return undefined;
}

/** A sample chat's history, as the chat reader's events; null for any other chat. */
export function sampleThread(id: string) {
  const r = [...ROWS, ...PUCK.map(p => ({ ...p, text: 'Start with the checkout question: it blocks the launch.' }))].find(x => x.id === id);
  if (!r) return null;
  return [
    { method: 'thread_title', params: { title: r.title } },
    { method: 'message_added', params: { message: { messageId: 'M-sample-ask', role: 'user', createdAt: hoursAgo(('hours' in r ? r.hours : 20) + 1), content: [{ type: 'text', text: 'Where does this stand?' }] } } },
    { method: 'message_added', params: { message: { messageId: `M-${id}`, role: 'assistant', createdAt: hoursAgo('hours' in r ? r.hours : 20), content: [{ type: 'text', text: `${r.text}\n\nSample data: nothing here is your work, and nothing you do here is sent.` }] } } },
    { method: 'agent_state', params: { state: 'idle', agentMode: 'smart' } },
  ];
}
