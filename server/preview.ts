/** Fake-data only. Deliberately imports no account, token, CLI, voice or live-helper module. */
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { createServer } from 'vite';
import { WebSocketServer } from 'ws';
import { previewAccess, previewTarget } from './preview-access.ts';
import type { Operation, Reservation } from './coordinator-journal.ts';
import { CueStore, cueSourceHash } from './cue-store.ts';
import { CueService } from './cue-service.ts';
import { cueCatchUp, type CueWatch } from './cue-producer.ts';
import { CoordinatorJournal } from './coordinator-journal.ts';
import { CoordinatorOperations } from './coordinator-operations.ts';
import { CueDirections } from './cue-direction.ts';
import { routeMessage } from './cue-route.ts';
import { Discussions } from './discussions.ts';
import Database from 'better-sqlite3';
import { sendPuckAvatar } from './puck-avatar.ts';

const allow = previewAccess(process.env.PUBLIC_URL, process.env.CUE_PREVIEW_OWNER_ID, { framed: true });
const publicURL = new URL(process.env.PUBLIC_URL!);
const server = http.createServer();
// Vite attaches its upgrade listener to a server that never listens. Only the
// authenticated dispatcher below can forward an upgrade to it.
const hmrServer = http.createServer();
const vite = await createServer({
  configFile: 'vite.config.ts',
  envDir: false,
  define: { 'import.meta.env.VITE_CUE_PREVIEW': 'true' },
  server: { middlewareMode: true, allowedHosts: [publicURL.hostname], hmr: { server: hmrServer, path: '/__vite_hmr', clientPort: 443 },
    fs: { strict: true, allow: [path.resolve('ui'), path.resolve('node_modules')], deny: ['**/.git/**', '**/.amp/**', '**/.env*', '**/server/**', '**/voice/**', '**/*.{crt,pem,key}'] } },
});
type Event = { method: string; params: Record<string, unknown> };
type Chat = { id: string; title: string; events: Event[] };
const chats = new Map<string, Chat>();
const first: Chat = {
  id: 'T-preview-welcome', title: 'Cloud preview', events: [
    { method: 'thread_title', params: { title: 'Cloud preview' } },
    { method: 'message_added', params: { message: { messageId: 'M-preview-welcome', role: 'assistant', content: [{ type: 'text', text: 'This is a fake-data preview. Send a message to test the composer and live updates. No agent runs, no Amp account is connected, and messages disappear when the preview restarts.' }] } } },
    { method: 'agent_state', params: { state: 'idle', agentMode: 'preview' } },
  ],
};
chats.set(first.id, first);
// Isolated multi-project acceptance data for the actual coordinator components.
const coordinatorWork = [
  { id: 'T-preview-client', projectName: 'Cue', title: 'Reading layout evidence', updatedAt: '2026-12-02T16:20:00Z', waitingOnInput: false, state: 'idle', status: null },
  { id: 'T-preview-field', projectName: 'Field Notes', title: 'Comment export boundaries', updatedAt: '2026-12-02T16:18:00Z', waitingOnInput: null, state: 'idle', status: null },
  { id: 'T-preview-studio', projectName: 'Studio', title: 'Buyer research', updatedAt: '2026-12-02T16:16:00Z', waitingOnInput: null, state: 'idle', status: null },
  { id: 'T-preview-wait', projectName: 'Field Notes', title: 'Older scope question', updatedAt: '2026-11-20T18:30:00Z', waitingOnInput: true, state: 'idle', status: 'Include private reviewer comments?' },
  { id: 'T-preview-error', projectName: 'Studio', title: 'Research connection error', updatedAt: '2026-11-19T18:30:00Z', waitingOnInput: false, state: 'error', status: 'Source connection unavailable' },
].map(row => ({ ...row, kind: 'chat', unread: true, pinned: false, projectId: null, repo: null, model: 'preview', archived: false }));
for (const row of coordinatorWork) chats.set(row.id, {
  id: row.id, title: row.title,
  events: [
    { method: 'thread_title', params: { title: row.title } },
    { method: 'message_added', params: { message: { messageId: `M-${row.id}-source`, createdAt: row.updatedAt, role: 'assistant', content: [{ type: 'text', text: `${row.projectName}: ${row.title}.\n\nThis is intact plain source content, not an extracted decision. ${row.status ?? 'No permission to change scope is implied.'}\n\nEarlier context remains available.\n\n- Preserve the original source\n- Keep the current draft\n\n\`\`\`text\nsource evidence\n\`\`\`` }] } } },
    { method: 'agent_state', params: { state: 'idle', agentMode: 'preview' } },
  ],
});
const puckConversation = { id: 'T-preview-puck', title: 'Explore without losing the current decision', updatedAt: '2026-12-02T16:10:00Z', pinned: false };
chats.set(puckConversation.id, { id: puckConversation.id, title: puckConversation.title, events: [
  { method: 'thread_title', params: { title: puckConversation.title } },
  ...Array.from({ length: 8 }, (_, i) => ({ method: 'message_added', params: { message: { messageId: `M-puck-${i}`, role: i % 2 ? 'assistant' : 'user', createdAt: `2026-12-02T16:0${i}:00Z`, content: [{ type: 'text', text: i % 2 ? `Source-linked discussion ${i}. Keep Field Notes scope separate from Studio buyer research.\n\nThe original source is still available. Inspect it beside this conversation before changing direction.\n\nNo report classification is required.` : `Explore option ${i}, without hiding the older concern.` }] } } })),
  { method: 'agent_state', params: { state: 'idle', agentMode: 'puck' } },
] });
const olderPuckConversation = { id: 'T-preview-puck-older', title: 'Resume the older Field Notes concern', updatedAt: '2026-11-18T12:00:00Z', pinned: false };
const unlistedPuckConversation = { id: 'T-preview-puck-unlisted', title: 'An older topic beyond the recent search', updatedAt: '2026-10-01T12:00:00Z', pinned: false };
chats.set(unlistedPuckConversation.id, { id: unlistedPuckConversation.id, title: unlistedPuckConversation.title, events: [
  { method: 'thread_title', params: { title: unlistedPuckConversation.title } },
  { method: 'message_added', params: { message: { messageId: 'M-puck-unlisted', role: 'assistant', content: [{ type: 'text', text: 'This exact personal Puck topic was outside the bounded recent search. Its original concern remains unresolved.' }] } } },
  { method: 'agent_state', params: { state: 'idle', agentMode: 'puck' } },
] });
chats.set(olderPuckConversation.id, { id: olderPuckConversation.id, title: olderPuckConversation.title, events: [
  { method: 'thread_title', params: { title: olderPuckConversation.title } },
  { method: 'message_added', params: { message: { messageId: 'M-puck-older', role: 'assistant', content: [{ type: 'text', text: 'The private reviewer comments question is still unresolved. Age does not authorize inclusion. This older topic has its own draft and does not inherit the current decision.' }] } } },
  { method: 'agent_state', params: { state: 'idle', agentMode: 'puck' } },
] });
// Disposable knowledge uses the production store/service. Only source/ownership transport is fake.
const cue = new CueService(new CueStore(path.join(process.env.HOME!, 'cue-fixture'), {
  ownerId: process.env.CUE_PREVIEW_OWNER_ID!, kind: 'personal', helperId: `fake:${publicURL.origin}`, base: '/',
}), {
  check: () => {}, // Every HTTP/WS request has already passed previewAccess.
  source: async source => {
    const event = chats.get(source.thread)?.events.find(e => e.method === 'message_added' && (e.params.message as any)?.messageId === source.message);
    return event ? JSON.stringify((event.params.message as any).content) : undefined;
  },
  visit: async thread => [puckConversation.id, olderPuckConversation.id, unlistedPuckConversation.id].includes(thread),
});
// A new account's empty Cue record, for ?scenario=first (nothing is ever written to it).
const firstCue = new CueService(new CueStore(path.join(process.env.HOME!, 'cue-fixture-first'), {
  ownerId: process.env.CUE_PREVIEW_OWNER_ID!, kind: 'personal', helperId: `fake:${publicURL.origin}`, base: '/',
}), { check: () => {}, source: async () => undefined, visit: async () => false });
let outage = { from: 0, until: 0 };
const cueFixtures = [
  { id: 'pricing', project: 'Product', title: 'Annual Pricing', question: 'Change checkout before the launch?', summary: 'Checkout charges $249. The launch draft says $290. Billing needs to verify tax before the price changes; copy can proceed separately.', blocking: 'Launch checkout verification', thread: 'T-preview-client', show: '| Plan | Checkout | Launch draft |\n| --- | --- | --- |\n| Monthly | $25 | $29 |\n| Annual | $249 | $290 |' },
  { id: 'copy', project: 'Marketing', title: 'Launch Copy', question: 'Keep the launch copy ready but unpublished?', summary: 'The copy can be prepared while Billing checks the tax. Publishing is a separate decision.', blocking: null, thread: 'T-preview-field' },
  { id: 'research', project: 'Studio', title: 'Buyer Research', question: 'Which buyer group should the next interviews cover?', summary: 'The first five interviews are complete. We can focus on **small teams** or independent operators next.', blocking: 'Recruiting the next interview group', thread: 'T-preview-studio' },
  { id: 'comments', project: 'Field Notes', title: 'Private Reviewer Comments', question: 'Include private reviewer comments in the export?', summary: 'This older concern is still unresolved. The export excludes private comments unless you explicitly choose otherwise.', blocking: null, thread: 'T-preview-wait', show: '```sh\npnpm export --include-private-comments\n```' },
];
const day = (d: number, h: number) => { const t = new Date(); t.setDate(t.getDate() + d); t.setHours(h, 0, 0, 0); return t.toISOString(); };
const fixtureSchedules = new Map([
  { id: '11111111-aaaa-4aaa-8aaa-000000000001', title: 'Morning work digest (fixture)', schedule: 'Weekdays, 8:00 AM', enabled: true, disabledReason: null as string | null, nextRunAt: day(1, 8) as string | null, lastRunAt: day(0, 8), lastRunError: null as string | null, threadId: 'T-preview-client', threadTitle: 'Reading layout evidence', spaceId: null, prompt: 'Summarise what changed in the layout evidence since yesterday. If nothing changed, say so in one line.' },
  { id: '11111111-aaaa-4aaa-8aaa-000000000002', title: 'Recheck the export (fixture)', schedule: 'Mondays, 9:00 AM', enabled: false, disabledReason: 'user-paused' as string | null, nextRunAt: null, lastRunAt: day(-6, 9), lastRunError: 'Source connection unavailable' as string | null, threadId: 'T-preview-client', threadTitle: 'Reading layout evidence', spaceId: null, prompt: 'Run the comment export again and report any private comments that leak through.' },
  { id: '11111111-aaaa-4aaa-8aaa-000000000003', title: 'Interview recruiting nudge (fixture)', schedule: 'Fridays, 3:00 PM', enabled: true, disabledReason: null, nextRunAt: day(3, 15), lastRunAt: null, lastRunError: null, threadId: 'T-preview-studio', threadTitle: 'Buyer research', spaceId: null, prompt: 'Check whether the next interview group has replied and draft one follow-up if not.' },
].map((a) => [a.id, a]));
const fixtureProjects = ['Product', 'Marketing', 'Studio', 'Field Notes'].map((name, i) => ({ id: `${i + 1}1111111-1111-4111-8111-111111111111`, name, namespace: 'fixture', repo: null }));
const changedPricing = { question: 'Verify tax before changing the annual price?', summary: 'Billing found that the new annual price excludes tax. Keep the price change on hold until the tax-inclusive path is verified.' };
const taxMessage = { messageId: 'M-cue-tax-update', role: 'assistant', content: [{ type: 'text', text: `${changedPricing.summary}\n\n${changedPricing.question}\n\nSynthetic acceptance report, not account state.` }] };
chats.get('T-preview-client')!.events.push({ method: 'message_added', params: { message: taxMessage } });
for (const f of cueFixtures) {
  const chat = chats.get(f.thread)!;
  (chat.events.find(e => e.method === 'message_added')!.params.message as any).content = [{ type: 'text', text: `${f.project} / ${f.title}\n\n${f.summary}\n\n${f.show ? f.show + '\n\n' : ''}${f.question}\n\nDisposable acceptance fixture. No account work or external deadline is implied.` }];
}
if ((await cue.read()).record.revision === 0) {
  for (const f of cueFixtures) {
    let read = await cue.read();
    await cue.change(read.generation, read.record.revision, { kind: 'subject', subject: { id: f.id, title: f.title, project: { id: fixtureProjects.find(p => p.name === f.project)!.id, name: f.project } } });
    read = await cue.read();
    const message = chats.get(f.thread)!.events.find(e => e.method === 'message_added')!.params.message as any;
    await cue.change(read.generation, read.record.revision, { kind: 'ask', id: `ask-${f.id}`, subject: f.id, content: { question: f.question, summary: f.summary, blocking: f.blocking, dueAt: null, ...((f as { show?: string }).show ? { show: (f as { show?: string }).show } : {}), sources: [{ thread: f.thread, message: message.messageId, hash: cueSourceHash(JSON.stringify(message.content)) }] } });
  }
  const read = await cue.read();
  await cue.change(read.generation, read.record.revision, { kind: 'priority', priority: { id: 'launch-carefully', text: 'Check the billing path before publishing the new annual price.', origin: 'user', projects: fixtureProjects.slice(0, 2).map(p => p.id), expiresAt: null } });
}
// Producer fixture: the production producer with fake reports and a scripted reader in place of Puck (no model call).
const billing = { id: 'T-preview-billing', title: 'EU tax check', project: fixtureProjects[0] };
const billingMessage = { messageId: 'M-preview-billing-report', role: 'assistant', state: { type: 'complete' }, content: [{ type: 'text', text: 'Billing compared EU checkout totals. Prices shown today exclude VAT for 3 of 12 countries. Fixing display is ready; changing the charged amount needs your choice.\n\nSynthetic acceptance report, not account state.\n\nShow EU prices with VAT included?' }] };
chats.set(billing.id, { id: billing.id, title: billing.title, events: [
  { method: 'thread_title', params: { title: billing.title } },
  { method: 'message_added', params: { message: billingMessage } },
  { method: 'agent_state', params: { state: 'idle', agentMode: 'preview' } },
] });
// The billing thread "finishes" only on POST /cue-preview/finish, so arrival and later visits can be exercised.
let billingFinished = false;
let watch: CueWatch | null = null;
const lastMessage = (id: string) => chats.get(id)!.events.filter(e => e.method === 'message_added').at(-1)!.params.message as any;
// The billing thread finishes with Amp's waiting flag set, as a work agent does when its turn ends on a question.
const fixtureWork = () => [...coordinatorWork.filter(w => w.state === 'idle').map(w => ({ thread: w.id, title: w.title, project: { id: null, name: w.projectName }, updatedAt: w.updatedAt, asking: w.waitingOnInput ? w.status : null })),
  ...(billingFinished ? [{ thread: billing.id, title: billing.title, project: { id: billing.project.id, name: billing.project.name }, updatedAt: new Date().toISOString(), asking: 'Include VAT in EU prices?' }] : [])]
  .map(w => ({ ...w, signal: lastMessage(w.thread).messageId }));
// Scripted stand-in for the one-shot Puck reading of unflagged replies: one ask per report with a "Fixture ask:" line,
// nothing else. No model call.
const fixtureReader = async (prompt: string) => {
  const asks = prompt.split('</report>').flatMap(part => {
    const m = /<report n="(\d+)"[\s\S]*?Fixture ask: ([^\n]+)/.exec(part);
    return m ? [{ report: Number(m[1]), subject: 'EU Tax Display', question: m[2].trim(), summary: 'Prices shown today exclude VAT for 3 of 12 EU countries. Fixing the display is ready; changing the charged amount needs your choice.', blocking: null, dueAt: null }] : [];
  });
  return JSON.stringify({ asks });
};
// Direction fixture: the production direction code, operations and SQLite journal in the disposable fixture folder.
// Only the work transport (in-memory chats) is fake.
// A thread set to 'late' gets the message, but its receipt stays hidden until it is set back to 'ok'.
// 'drop': the send fails and nothing arrives (the case Mark Not Sent is for).
const delivery = new Map<string, 'ok' | 'late' | 'drop'>(), hiddenReceipts = new Set<string>();
// Fixture work archived through /cue-preview/archive: it takes no new direction, and its queued legs wait.
const archivedWork = new Set<string>();
// Chats archived from the chat menu (not deleted: Settings > Archived lists them). Archive, unarchive, rename and delete
// answer after about the CLI's 0.4 s, so the optimistic menu shows (ui/lib/optimistic.svelte.ts); "Research connection
// error" refuses each, to show the undo and its message.
const archivedChats = new Set<string>();
const REFUSES = 'T-preview-error';
const workMessage = (thread: string, messageId: string) => chats.get(thread)?.events.some(e => e.method === 'message_added' && (e.params.message as any)?.messageId === messageId);
// Opened on first use: previews share one HOME, and the journal's lifecycle lock admits one helper (a second preview,
// such as the one test-preview.ts starts, then has direction off instead of failing to start).
let fixtureOperations: CoordinatorOperations | null | undefined;
const openOperations = () => fixtureOperations !== undefined ? fixtureOperations : (fixtureOperations = (() => { try { return new CoordinatorOperations(new CoordinatorJournal(path.join(process.env.HOME!, 'cue-fixture', 'journal'), {
  ownerId: process.env.CUE_PREVIEW_OWNER_ID!, kind: 'personal', helperId: `fake:${publicURL.origin}`, base: '/',
}), {
  check: () => {},
  recipient: async thread => chats.has(thread),
  source: async s => Boolean(workMessage(s.thread, s.message)),
}, {
  create: async () => { throw new Error('Directions never create conversations'); },
  send: async (thread, messageId, text) => {
    const chat = chats.get(thread)!;
    if (delivery.get(thread) === 'drop') throw new Error('Fixture: the connection dropped before the message arrived');
    if (delivery.get(thread) === 'late') hiddenReceipts.add(`${thread}/${messageId}`);
    const event = { method: 'message_added', params: { message: { messageId, role: 'user', content: [{ type: 'text', text }] } } };
    chat.events.push(event);
    for (const [ws, id] of subscriptions) if (id === thread && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'event', event }));
  },
  receipt: async (thread, messageId) => Boolean(workMessage(thread, messageId)) && !hiddenReceipts.has(`${thread}/${messageId}`),
  // A late message arrived but is not listed yet; it reads as waiting, never as absent.
  absence: async (thread, messageId) => !workMessage(thread, messageId) ? 'absent' : hiddenReceipts.has(`${thread}/${messageId}`) ? 'queued' : 'present',
  // No two-minute wait in the fixture: a dropped message here is known never to have arrived.
}, { profile: 'cue-direction', settleAfterMs: 0, confirmAfterMs: 0 }); } catch { return null; } })());
const directions = new CueDirections(cue, { operations: openOperations, open: async thread => !archivedWork.has(thread) });
const chat = new Discussions(new Database(':memory:'), 'preview', async () => 'In this sample, you can compare both options before deciding. What matters most to you?');
process.once('exit', () => { fixtureOperations?.close(); cue.close(); firstCue.close(); });
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const subscriptions = new Map<import('ws').WebSocket, string>();
const events = new Set<http.ServerResponse>();
const revision = crypto.randomUUID();
// Presentation fixtures only. This is not the verified helper's durable SQLite journal.
const operationGeneration = crypto.randomUUID();
const operationFixtures = new Map<string, Operation>();
const settings = { theme: null as string | null, updates: 'ask', checkEverySecs: 0, applyAfterSecs: 60 };
const json = (res: http.ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Cue-Recovery-Scope': JSON.stringify([process.env.CUE_PREVIEW_OWNER_ID, 'personal', `fake:${publicURL.origin}`, '/']) });
  res.end(JSON.stringify(data));
};
function refresh() { for (const res of events) res.write('event: drafts\ndata: {}\n\n'); }
function send(chat: Chat, text: string) {
  const messages: Event[] = [
    { method: 'message_added', params: { message: { messageId: `M-${crypto.randomUUID()}`, role: 'user', content: [{ type: 'text', text }] } } },
    { method: 'message_added', params: { message: { messageId: `M-${crypto.randomUUID()}`, role: 'assistant', content: [{ type: 'text', text: 'Preview reply: your message reached the in-memory fixture. No model or Amp thread was used.' }] } } },
    { method: 'agent_state', params: { state: 'idle', agentMode: 'preview' } },
  ];
  chat.events.push(...messages);
  for (const [ws, id] of subscriptions) if (id === chat.id && ws.readyState === ws.OPEN) {
    for (const event of messages) ws.send(JSON.stringify({ type: 'event', event }));
  }
  refresh();
}
server.on('request', async (req, res) => {
  // Public readiness metadata only; never returns account, fixture or identity data.
  if (req.url === '/healthz' && req.method === 'GET' && [publicURL.host, `127.0.0.1:${process.env.PORT}`, `localhost:${process.env.PORT}`].includes(req.headers.host ?? '')) return json(res, 200, { ok: true, fake: true });
  if (!allow(req)) return json(res, 403, { error: 'Owner identity could not be verified. Open this preview through its authenticated Amp portal.' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  // Framed page loads are admitted for Amp's Portal tab; no other site may frame the preview.
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://ampcode.com");
  // The injected review button covers the composer's Send control at narrow margins.
  res.setHeader('X-Amp-Review-Widget', 'off');
  res.setHeader('Permissions-Policy', 'microphone=(), camera=()');
  const url = previewTarget(req, publicURL);
  if (!url) return json(res, 400, { error: 'Invalid request target' });
  // Vite's editor launcher is a side-effecting GET outside its filesystem allowlist.
  if (decodeURIComponent(url.pathname).toLowerCase().startsWith('/__open-in-editor')) return json(res, 403, { error: 'Editor launch is disabled' });
  if (!url.pathname.startsWith('/api/')) return vite.middlewares(req, res);
  const p = url.pathname.slice(4);
  // Startup states to try (?scenario= on the page). The API call's Referer carries it, so the shared client has no
  // preview code: first (a new account, no work yet), slow (opening and catch-up take a while), failed (catch-up
  // fails), signin (Amp no longer confirms the owner), signedout (this computer is not signed in to Amp) and lost (the account connection drops a few seconds after
  // opening, then comes back).
  const scenario = (() => { try { return new URL(req.headers.referer ?? '').searchParams.get('scenario'); } catch { return null; } })();
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
  if (scenario === 'signin') return json(res, 403, { error: 'Owner identity could not be verified (fixture)' });
  if (scenario === 'signedout' && p !== '/settings') return json(res, 503, { error: 'Not signed in to Amp (fixture)', code: 'AMP_SIGNED_OUT' });
  if (scenario === 'lost') {
    const now = Date.now();
    if (now > outage.until + 30_000) outage = { from: now + 4000, until: now + 24_000 };
    if (now >= outage.from && now < outage.until) return json(res, 503, { error: 'Account connection stopped (fixture)', code: 'ACCOUNT_ACCESS_UNAVAILABLE' });
  }
  if ((scenario === 'slow' || scenario === 'first') && (p === '/settings' || p === '/cue')) await wait(p === '/cue' ? 1500 : 900);
  try {
    let body: any = {};
    if (req.method !== 'GET') {
      if (req.headers['content-type'] !== 'application/json') return json(res, 415, { error: 'Expected application/json' });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > 16_384) return json(res, 413, { error: 'Preview input is limited to 16 KB' });
        chunks.push(c);
      }
      body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (req.method === 'POST' && p === '/cue/character') return json(res, 200, { character: chat.character(body) });
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'Expected an object' });
    }
    if (req.method === 'GET') {
      if (p === '/cue/character') return json(res, 200, { character: chat.character() });
      const discussion = /^\/cue\/discussion\/([\w-]+)$/.exec(p);
      if (discussion) {
        const ask = discussion[1];
        return json(res, 200, { turns: await chat.view(ask), provider: 'Preview', character: chat.character(), permission: chat.permission(ask), uncertain: null });
      }
      if (p === '/health') return json(res, 200, { ok: true, fake: true });
      if (p === '/cue') return json(res, 200, scenario === 'first' ? await firstCue.read() : await cue.read());
      if (scenario === 'first' && (p === '/coordinator' || p === '/sidebar')) return json(res, 200, p === '/sidebar' ? { pinned: [], projects: [], spaces: [], recent: [] } : { scope: { kind: 'personal', ownerId: process.env.CUE_PREVIEW_OWNER_ID }, helperId: `fake:${publicURL.origin}`, work: [], conversations: [], coverage: { loaded: 0, limit: 200, complete: true }, observedAt: new Date().toISOString() });
      if (p === '/coordinator') return json(res, 200, { scope: { kind: 'personal', ownerId: process.env.CUE_PREVIEW_OWNER_ID }, helperId: `fake:${publicURL.origin}`, work: coordinatorWork, conversations: [puckConversation, olderPuckConversation], coverage: { loaded: coordinatorWork.length, limit: 200, complete: false }, observedAt: new Date().toISOString() });
      const view = /^\/cue\/directions(?:\/([\w-]+))?$/.exec(p);
      if (view) return json(res, 200, await directions.view(view[1]));
      if (p === '/cue/catch-up') return json(res, 200, { first: scenario === 'first' || watch === null });
      if (p === '/coordinator/operations') return json(res, 200, {generation:operationGeneration, boundaryAcknowledged:false, dispatchEnabled:false, operations:[...operationFixtures.values()]});
      if (p.startsWith('/coordinator/topics/')) {
        const topic = [puckConversation, olderPuckConversation, unlistedPuckConversation].find(t => p === `/coordinator/topics/${t.id}`);
        return json(res, topic ? 200 : 404, topic ?? { error: 'Requested personal Puck topic is unavailable' });
      }
      if (p === '/status') return json(res, 200, { mode: 'preview', fake: true, live: null, buildId: 'fake-preview' });
      if (p === '/settings') return json(res, 200, settings);
      if (p === '/signed-in') return json(res, 200, { ok: true });
      if (p === '/account') return json(res, 200, { name: 'Preview Owner', email: 'owner@example.com', picture: null });
      if (p === '/amp-theme') return json(res, 200, { theme: 'theme-0' });
      if (p === '/composer-settings') return json(res, 200, { sendBehavior: 'steer', enterKey: 'send', suggestedReplies: false });
      if (p === '/models') return json(res, 200, { models: [{ id: 'preview', label: 'Preview Fixture', summary: 'No model calls', description: 'In-memory fake replies', featured: true, staffPick: false, startsNewThreads: true, effort: null, efforts: [], connectionOnly: false, notice: null, enabled: true, billing: null }] });
      if (p === '/sidebar') {
        const rows = [...chats.values()].filter(c => !archivedChats.has(c.id)).map(c => {
          const f = cueFixtures.find(f => f.thread === c.id), project = fixtureProjects[cueFixtures.findIndex(f => f.thread === c.id)];
          return { id: c.id, title: c.title, kind: 'chat', updatedAt: new Date().toISOString(), unread: false, state: 'idle', pinned: c.id === 'T-preview-welcome', projectId: f ? project.id : null, projectName: f ? project.name : null, repo: null, model: 'preview', status: null, archived: false };
        });
        // As server/sidebar.ts: a pinned chat shows only in Pinned; No Project (`recent`) holds the other chats outside a project.
        return json(res, 200, { pinned: rows.filter(row => row.pinned), projects: fixtureProjects.map(project => ({ ...project, spaces: [], chats: rows.filter(row => row.projectId === project.id && !row.pinned) })), spaces: [], recent: rows.filter(row => !row.projectId && !row.pinned) });
      }
      if (p === '/projects') return json(res, 200, fixtureProjects);
      // Fixture schedules on fixture chats, so their markers and header panel render. Nothing runs on them.
      if (p === '/automations') return json(res, 200, [...fixtureSchedules.values()].map(({ prompt, ...a }) => a));
      const sched = /^\/automations\/([\w-]+)$/.exec(p);
      if (sched) return fixtureSchedules.has(sched[1]) ? json(res, 200, fixtureSchedules.get(sched[1])) : json(res, 404, { error: 'Automation not found' });
      if (p === '/archived') return json(res, 200, [...archivedChats].map(id => ({ id, title: chats.get(id)!.title, kind: 'chat', projectName: null, updatedAt: new Date().toISOString() })));
      if (['/projects', '/projects/archived', '/boxes', '/runner/dirs'].includes(p)) return json(res, 200, []);
      if (p === '/puck') return json(res, 200, [puckConversation, olderPuckConversation]);
      // ?avatar=<Amp avatar ID> on the page shows that Amp avatar on Home, as a user who picked it in Amp sees it.
      const avatarID = (() => { try { return new URL(req.headers.referer ?? '').searchParams.get('avatar'); } catch { return null; } })();
      const avatarRoute = /^\/puck\/avatar\/([\w-]+)$/.exec(p);
      if (avatarRoute) return sendPuckAvatar(avatarRoute[1], res);
      if (p === '/puck/settings') return json(res, 200, { avatar: { image: avatarID && /^[\w-]+$/.test(avatarID) ? `/api/puck/avatar/${avatarID}` : '', thumbnail: '' }, model: { model: 'preview' }, pinned: true, fast: false, settingsURL: 'https://ampcode.com/settings' });
      if (p === '/voice/status') return json(res, 200, { state: 'off' });
      if (p === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: hello\ndata: ${JSON.stringify({ buildId: 'fake-preview', uiHash: revision })}\n\n`);
        events.add(res);
        const timer = setInterval(() => res.write(': keepalive\n\n'), 15000);
        req.on('close', () => { clearInterval(timer); events.delete(res); });
        return;
      }
    }
    if (req.method === 'POST') {
      const permission = /^\/cue\/discussion\/([\w-]+)\/permission$/.exec(p);
      if (permission) return json(res, 200, chat.permission(permission[1], body));
      const chatAct = /^\/chats\/(T-[\w-]+)\/(archive|unarchive|rename|delete)$/.exec(p);
      if (chatAct && chats.has(chatAct[1])) {
        const [, id, act] = chatAct;
        await wait(400);
        if (id === REFUSES) return json(res, 502, { error: "Amp didn't answer just now." });
        if (act === 'archive') archivedChats.add(id);
        if (act === 'unarchive') archivedChats.delete(id);
        if (act === 'delete') (chats.delete(id), archivedChats.delete(id));
        if (act === 'rename') {
          if (typeof body.title !== 'string' || !body.title.trim()) return json(res, 400, { error: 'Empty title' });
          chats.get(id)!.title = body.title.trim().slice(0, 256);
        }
        return json(res, 200, { ok: true, fake: true });
      }
      const schedAct = /^\/automations\/([\w-]+)\/(enabled|delete)$/.exec(p);
      if (schedAct) {
        const a = fixtureSchedules.get(schedAct[1]);
        if (!a) return json(res, 404, { error: 'Automation not found' });
        if (schedAct[2] === 'delete') return (fixtureSchedules.delete(a.id), json(res, 200, { ok: true }));
        if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'enabled must be true or false' });
        Object.assign(a, body.enabled ? { enabled: true, disabledReason: null, nextRunAt: a.nextRunAt ?? new Date(Date.now() + 864e5).toISOString() } : { enabled: false, disabledReason: 'user-paused', nextRunAt: null });
        return json(res, 200, a);
      }
      if (p === '/cue') return json(res, 200, await cue.update(body));
      if (p === '/cue/catch-up' && scenario === 'first') { await wait(4000); return json(res, 200, { read: 0, asks: [], skipped: [], checked: 0, waiting: 0, first: true, fixture: true }); }
      if (p === '/cue/catch-up' && scenario === 'failed') { await wait(2500); return json(res, 502, { error: "Puck's reading was not valid JSON; nothing was saved" }); }
      if (p === '/cue/catch-up' && scenario === 'slow') await wait(5000);
      if (p === '/cue/catch-up') return json(res, 200, { ...(await cueCatchUp(cue, { work: async () => fixtureWork(), gapMs: 0,
        report: async thread => { const m = lastMessage(thread); return { message: m.messageId, content: m.content, text: m.content.map((b: any) => b.text ?? '').join('\n') }; },
        interpret: fixtureReader, state: { read: () => watch, write: v => { watch = v; } } })), fixture: true });
      if (p === '/cue/route') {
        const stop = new AbortController();
        res.once('close', () => stop.abort());
        const owner = () => process.env.CUE_PREVIEW_OWNER_ID!;
        return json(res, 200, await routeMessage(body, { owner, knowledge: cue,
          work: async thread => {
            const source = (await cue.read()).record.asks.find(a => a.id === body.ask)?.sources[0];
            const title = cueFixtures.find(f => f.thread === thread)?.title ?? chats.get(thread)?.title;
            return { owner: owner(), thread, title, latest: source?.message ?? '', open: !archivedWork.has(thread), blocked: false };
          },
        }, directions, { chat, signal: AbortSignal.any([stop.signal, chat.disclosureSignal(body.ask)]), generate: async input => {
          await wait(900);
          const { message } = JSON.parse(input.split('\n').at(-1)!);
          if (scenario === 'quote') return JSON.stringify({ intent: 'clarify', quote: message.includes('?') ? 'ask-worker' : 'answer' });
          if (/^ask /i.test(message)) return '{"intent":"ask-worker"}';
          if (/\?|^discuss/i.test(message)) return '{"intent":"discuss"}';
          return '{"intent":"answer","basis":"message"}';
        } }));
      }
      if (p === '/cue/direction/plan') return json(res, 200, await directions.plan(body));
      if (p === '/cue/direction') return json(res, 200, await directions.send(body));
      const leg = /^\/cue\/direction\/legs\/([\w-]{16,100})\/(cancel|approve)$/.exec(p);
      if (leg) return json(res, 200, await (leg[2] === 'approve' ? directions.approve(leg[1]) : directions.cancel(leg[1])));
      if (p === '/cue-preview/delivery') {
        if (!chats.has(body.thread) || !['ok', 'late', 'drop'].includes(body.mode)) return json(res, 400, { error: 'Expected a fixture thread and ok, late or drop' });
        delivery.set(body.thread, body.mode);
        if (body.mode === 'ok') for (const k of [...hiddenReceipts]) if (k.startsWith(`${body.thread}/`)) hiddenReceipts.delete(k);
        await directions.check();
        return json(res, 200, { ok: true, fake: true });
      }
      if (p === '/cue-preview/archive') {
        if (!chats.has(body.thread) || typeof body.archived !== 'boolean') return json(res, 400, { error: 'Expected a fixture thread and archived true or false' });
        if (body.archived) archivedWork.add(body.thread); else archivedWork.delete(body.thread);
        return json(res, 200, { ok: true, fake: true });
      }
      if (p === '/cue-preview/finish') { billingFinished = true; refresh(); return json(res, 200, { ok: true, fake: true }); }
      if (p === '/cue-preview/incoming') {
        const read = await cue.read();
        const old = read.record.asks.find(a => a.id === 'ask-pricing');
        if (!old || old.state === 'resolved') return json(res, 409, { error: 'Pricing fixture is no longer open' });
        const { question, summary } = changedPricing;
        const next = await cue.change(read.generation, read.record.revision, { kind: 'ask', id: old.id, subject: old.subject, content: { question, summary, blocking: 'Tax-inclusive checkout verification', dueAt: null, sources: [{ thread: 'T-preview-client', message: taxMessage.messageId, hash: cueSourceHash(JSON.stringify(taxMessage.content)) }] } });
        refresh();
        return json(res, 200, next);
      }
      if (/^\/projects\/[0-9a-f-]{36}\/rename$/.test(p)) {
        const project = fixtureProjects.find(project => p === `/projects/${project.id}/rename`);
        if (!project) return json(res, 404, { error: 'Unknown fixture project' });
        if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 300) return json(res, 400, { error: 'Give a project name' });
        project.name = body.name.trim(); refresh(); return json(res, 200, { ok: true, fake: true });
      }
      if (p === '/coordinator/operations') {
        const input = body.reservation as Reservation;
        if (body.generation !== operationGeneration) return json(res, 409, {error:'Fixture generation changed. No replacement was made.'});
        if (!input || typeof input.id !== 'string' || typeof input.topic !== 'string' || typeof input.text !== 'string' || !input.text.trim() ||
            Object.keys(input).some(k => !['id','topic','recipient','text','source'].includes(k)) ||
            (input.recipient !== null && ![puckConversation.id, olderPuckConversation.id, unlistedPuckConversation.id].includes(input.recipient)) ||
            (input.source !== null && !chats.get(input.source?.thread)?.events.some(e => e.method === 'message_added' && (e.params.message as any)?.messageId === input.source?.message))) return json(res, 400, {error:'Invalid local fixture reservation'});
        const payload = JSON.stringify({topic:input.topic, recipient:input.recipient, text:input.text, source:input.source ? {thread:input.source.thread, message:input.source.message} : null});
        const hash = crypto.createHash('sha256').update(payload).digest('hex');
        const prior = operationFixtures.get(input.id);
        if (prior && prior.hash !== hash) return json(res, 409, {error:'Immutable fixture reservation differs'});
        if (!prior) {
          if (operationFixtures.size >= 40) return json(res, 409, {error:'Fixture recovery limit reached; restart the preview to reset'});
          operationFixtures.set(input.id, {id:input.id, topic:input.topic, recipient:input.recipient, messageId:`M-${crypto.randomUUID()}`, state:'reserved', payload, hash, created:Date.now(), updated:Date.now()});
        }
        return json(res, 200, operationFixtures.get(input.id));
      }
      if (/^\/coordinator\/operations\/[\w-]+\/(cancel|reconcile)$/.test(p)) {
        const op = operationFixtures.get(p.split('/')[3]);
        if (!op) return json(res, 404, {error:'Fixture operation unavailable'});
        if (p.endsWith('/cancel')) {
          if (op.state !== 'reserved' && op.state !== 'cancelled') return json(res, 409, {error:'Fixture outcome is not known-unsent'});
          op.state = 'cancelled'; op.updated = Date.now();
        }
        return json(res, 200, op);
      }
      if (p === '/coordinator-preview/deliver') {
        const row = coordinatorWork[1];
        row.updatedAt = new Date().toISOString();
        row.waitingOnInput = true;
        row.status = 'Changed question: explicit opt-in for comments?';
        send(chats.get(row.id)!, 'Incoming fixture report while the coordinator draft remains open.');
        return json(res, 200, { ok: true, fake: true });
      }
      if (p === '/settings' && Object.keys(body).length === 1 && Object.hasOwn(body, 'theme') && (body.theme === null || /^theme-[0-6]$/.test(body.theme))) {
        settings.theme = body.theme;
        return json(res, 200, settings);
      }
      if (/^\/chats\/T-[\w-]+\/read$/.test(p)) return json(res, 200, { ok: true });
      if (p === '/chats' || /^\/chats\/T-[\w-]+\/send$/.test(p)) {
        if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 4000 || body.attachments?.length || (body.where && body.where !== 'orb')) return json(res, 400, { error: 'Preview accepts text only, up to 4,000 characters' });
        let chat = p === '/chats' ? undefined : chats.get(p.split('/')[2]);
        if (p !== '/chats' && !chat) return json(res, 404, { error: 'Unknown preview chat' });
        if (!chat) {
          if (chats.size >= 20) return json(res, 409, { error: 'Preview chat limit reached; restart to reset' });
          chat = { id: `T-${crypto.randomUUID()}`, title: body.text.slice(0, 60), events: [] };
          chats.set(chat.id, chat);
        }
        if (chat.events.length >= 120) return json(res, 409, { error: 'Preview message limit reached' });
        send(chat, body.text.trim());
        return json(res, 200, { id: chat.id });
      }
    }
    return json(res, 501, { error: 'Not available in the fake-data preview. No account action was taken.' });
  } catch (e: any) {
    if (!res.headersSent) json(res, e.status ?? 400, { error: e.status ? e.message : 'Invalid preview request' });
  }
});
server.on('upgrade', (req, socket, head) => {
  if (!allow(req, true)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  const url = previewTarget(req, publicURL);
  if (!url) return socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  if (url.pathname === '/__vite_hmr') return void hmrServer.emit('upgrade', req, socket, head);
  if (url.pathname !== '/ws') return socket.destroy();
  const id = url.searchParams.get('thread') ?? '';
  const chat = chats.get(id);
  if (!chat) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  wss.handleUpgrade(req, socket, head, ws => {
    subscriptions.set(ws, id);
    ws.send(JSON.stringify({ type: 'events', events: chat.events }));
    ws.on('close', () => subscriptions.delete(ws));
    ws.on('error', () => ws.close());
  });
});
server.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('Owner-gated fake preview ready; account and voice modules are not loaded'));
