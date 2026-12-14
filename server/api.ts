import fs from 'node:fs';
import { once } from 'node:events';
import type http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import crypto from 'node:crypto';
import { amp as cli, currentUserId, newOrbChat, newRunnerChat, runner, threadCommands as threads } from './amp/cli.ts';
import { amp, internal, startPuck } from './amp/internal.ts';
import { connections, whoPays, type Billing } from './amp/billing.ts';
import { appSettings, setAppSettings } from './settings.ts';
import { archived, cueDialogs, projects, puckConversation, puckConversations, sidebar, sidebarChanged, spaceIds, spaceThreads } from './sidebar.ts';
import { messageId, threadSocket } from './amp/threadSocket.ts';
import { APP_ROOT, BASE, FALLBACK_FROM, LAST_GOOD, MODE, PATHS, RUNNER_ID, UPDATES } from './config.ts';
import { readJSON, sendJSON } from './http.ts';
import { sendPuckAvatar } from './puck-avatar.ts';
import { apply, buildId, checkNow, deploy, deployNow, launcherState, uiHash, updateSettingsChanged, updateState, events } from './deploy.ts';
import { authFetch, tokenSource } from './token.ts';
import { VERIFIED_AUTH, accountToken, accountUserId, onAccountAuthStop } from './account-auth.ts';
import { coordinatorIdentity } from './coordinator-identity.ts';
import { coordinatorOperations, cueKnowledge, cueCatchUpNow, cueDirections, cueFirstLook, cueClock, cueEvents, cueInterval, cueDeck, cueUrgency, cueWorker } from './coordinator-service.ts';
import { agentSettings, cueDiscussion, directProvider, excludedDiscussion, interactiveJobs } from './cue-discussion-service.ts';
import { speechInstall, launchInstaller, speechCache } from './speech-install.ts';
import { jobPath } from './supervisor.ts';
import { PORT, PORTAL_CHECK } from './config.ts';
import { ACCOUNT_AUTH } from './account-auth.ts';

export type Route = (req: http.IncomingMessage, res: http.ServerResponse, m: RegExpExecArray) => Promise<unknown> | unknown;
const routes: { method: string; re: RegExp; fn: Route }[] = [];
export function route(method: string, pattern: string, fn: Route) {
  routes.push({ method, re: new RegExp(`^${pattern}$`), fn });
}

export async function handleApi(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname.slice(`${BASE}api`.length);
  for (const r of routes) {
    const m = r.re.exec(p);
    if (m && r.method === req.method) {
      // After a write (done or failed), the next sidebar read starts fresh rather than sharing one begun before it.
      const written = () => { if (req.method !== 'GET') sidebarChanged(); };
      try {
        if (VERIFIED_AUTH) res.setHeader('X-Cue-Recovery-Scope', JSON.stringify([accountUserId(), 'personal', coordinatorIdentity(PATHS.state), BASE]));
        const out = await r.fn(req, res, m);
        written();
        if (VERIFIED_AUTH) accountToken();
        if (!res.headersSent) sendJSON(res, 200, out ?? { ok: true });
      } catch (e: any) {
        written();
        if (!res.headersSent) sendJSON(res, e.status ?? 500, { error: e.message ?? String(e), ...(VERIFIED_AUTH && e.status === 503 && accountLost() ? { code: 'ACCOUNT_ACCESS_UNAVAILABLE' } : e.code === 'AMP_SIGNED_OUT' || e.code === 'CUE_NOT_INSTALLED' ? { code: e.code } : {}) });
      }
      return;
    }
  }
  sendJSON(res, 404, { error: `No route ${req.method} ${p}` });
}

/** Only a stopped account session is an account outage; other 503s (such as Cue storage) are ordinary errors. */
function accountLost() { try { accountToken(); return false; } catch { return true; } }

export function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

/** Folders the client manages; never served to regular chats. */
function isManaged(dir: string) {
  const d = path.resolve(dir);
  const managed = [PATHS.live, PATHS.drafts, PATHS.builds];
  return managed.some((m) => d === m || d.startsWith(m + path.sep) || m.startsWith(d + path.sep));
}

async function agentModeOf(id: string) {
  const known = threadSocket(id).mode();
  if (known) return known;
  const meta: any = await amp.metadata(id).catch(() => null);
  return meta?.agentMode ?? meta?.meta?.agentMode ?? 'smart';
}

// `build`: the build this process runs from, so `pnpm mac:update` can tell the new build from a fallback to an older one.
route('GET', '/health', () => ({ ok: true, mode: MODE, base: BASE, pid: process.pid, build: MODE === 'live' ? path.basename(APP_ROOT) : null }));
route('GET', '/status', async () => ({ mode: MODE, base: BASE, token: tokenSource(), authentication: VERIFIED_AUTH ? { ownerId: accountUserId(), credentialPolicy: 'restart-only' } : null, runnerId: RUNNER_ID, lastGood: LAST_GOOD, buildId: buildId(), live: liveState() }));
/** Who is signed in, as Settings > Account shows it: the name, email and picture from Amp's profile. */
route('GET', '/account', async () => {
  const u = await internal<{ firstName?: string; lastName?: string; username?: string; email?: string; profilePictureUrl?: string }>('getUserInfo', {});
  return { name: [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || null, email: u.email ?? null, picture: u.profilePictureUrl ?? null };
});

/** What the sidebar's foot says about the live app: a deploy that did not go live, or a fallback build. */
function liveState() {
  if (!UPDATES) return null;
  const l = FALLBACK_FROM ? launcherState() : null;
  return {
    deployError: deploy.error ? { sha: deploy.failedSha ?? null, at: deploy.at, message: deploy.error } : null,
    fallback: FALLBACK_FROM ? { from: FALLBACK_FROM, running: buildId(), reason: l?.reason ?? null } : null,
    update: updateState(),
  };
}
route('GET', '/settings', () => appSettings());
// Cheap check for the page's sign-in screen: throws AMP_SIGNED_OUT until this computer is signed in to Amp.
route('GET', '/signed-in', () => ({ ok: Boolean(tokenSource()) }));
route('POST', '/settings', async (req) => {
  const patch = await readJSON<Record<string, unknown>>(req);
  const next = setAppSettings(patch);
  if (['updates', 'checkEverySecs', 'applyAfterSecs'].some((k) => Object.hasOwn(patch, k))) updateSettingsChanged();
  return next;
});

/** Updates (server/deploy.ts): Check Now, and Update: apply a ready update, or prepare and apply an available one. Only the live app updates itself. */
function updatesHere() {
  if (!UPDATES) throw httpError(409, 'Only the live app updates itself');
}
route('POST', '/update/check', () => (updatesHere(), checkNow()));
route('POST', '/update/apply', async (req) => {
  updatesHere();
  const { sha } = await readJSON<{ sha?: string }>(req);
  if (deploy.ready && (!sha || deploy.ready.sha === sha)) return apply(sha);
  if (!deploy.available || (sha && deploy.available.sha !== sha)) throw httpError(409, 'That update is no longer the one shown');
  const r = await deployNow({ retry: true });
  if (r.error) throw httpError(500, `The update didn't install: ${r.error.split('\n')[0]}`);
  return r;
});

/** Server-sent events: the build and UI hash on connect (pages reload when the UI hash changes), update state changes, deploys. */
route('GET', '/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  const send = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  send('hello', { buildId: buildId(), uiHash: uiHash() });
  let pending: NodeJS.Timeout | undefined;
  const onChange = () => (pending ??= setTimeout(() => ((pending = undefined), send('update', {})), 200));
  const onDeploy = (x: unknown) => send('deploy', x);
  const query = new URL(req.url!, 'http://x').searchParams;
  const visible = VERIFIED_AUTH && query.get('visible') === '1';
  const release = visible ? cueClock().visible() : undefined;
  const notices = query.get('notices');
  const disconnect = VERIFIED_AUTH && (notices === 'mac' || notices === 'web')
    ? cueUrgency.connect({ visible, mac: notices === 'mac', send }) : undefined;
  const changed = () => send('cue', {});
  if (visible) cueEvents.on('change', changed);
  events.on('change', onChange);
  events.on('deploy', onDeploy);
  const keep = setInterval(() => res.write(':\n\n'), 25_000);
  const unwatch = VERIFIED_AUTH ? onAccountAuthStop(() => { send('access-refused', {}); res.end(); }) : () => {};
  req.on('close', () => {
    release?.();
    disconnect?.();
    cueEvents.off('change', changed);
    unwatch();
    clearInterval(keep);
    clearTimeout(pending);
    events.off('change', onChange);
    events.off('deploy', onDeploy);
  });
});

type Attachment = { name: string; mediaType: string; data: string };
const IMAGE = /^image\/(png|jpeg|gif|webp)$/;
const TEXT_MAX = 200_000;

/** Saved for `amp --attach`, which uploads them with the first message. */
function saveUploads(files: Attachment[]) {
  const dir = path.join(PATHS.home, 'uploads', crypto.randomBytes(6).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });
  return files.map((f) => {
    const p = path.join(dir, path.basename(f.name) || 'file');
    fs.writeFileSync(p, Buffer.from(f.data, 'base64'));
    return p;
  });
}

/** Content blocks for a later message: images as image blocks; text files inlined. Amp takes no other kinds. */
function blocks(text: string, files: Attachment[]) {
  const parts = [text.trim()];
  const images: unknown[] = [];
  for (const f of files) {
    if (IMAGE.test(f.mediaType)) images.push({ type: 'image', source: { type: 'base64', mediaType: f.mediaType, data: f.data }, sourcePath: f.name });
    else {
      const body = Buffer.from(f.data, 'base64');
      if (body.length > TEXT_MAX || body.includes(0)) throw httpError(400, `${f.name}: only images and text files up to 200 KB can be added to a running chat`);
      parts.push(`Attached file ${f.name}:\n\n\`\`\`\n${body.toString('utf8')}\n\`\`\``);
    }
  }
  return [{ type: 'text', text: parts.filter(Boolean).join('\n\n') }, ...images];
}

route('GET', '/sidebar', () => sidebar());
if (process.platform === 'darwin' && MODE !== 'preview' && !PORTAL_CHECK && !ACCOUNT_AUTH) {
  const setup = speechInstall(PORT, () => { if (VERIFIED_AUTH) accountToken(); },
    action => launchInstaller(MODE === 'live' ? PATHS.live : APP_ROOT, speechCache, jobPath(), action));
  route('GET', '/voice/models', setup.handle);
  route('POST', '/voice/models', setup.handle);
  onAccountAuthStop(setup.cancel);
  process.once('exit', setup.cancel);
}
route('GET', '/cue', cueDeck);
route('POST', '/cue/suggest', async (req, res) => {
  const stop = new AbortController();
  res.once('close', () => stop.abort());
  return cueKnowledge().suggest(await readJSON(req, 4096), interactiveJobs(stop.signal), async () => (await sidebar()).work);
});
route('POST', '/cue/screen', async req => cueKnowledge().screen(await readJSON(req, 32768), cueDeck));
route('GET', '/cue/preferences', () => agentSettings());
route('POST', '/cue/preferences', async req => agentSettings(await readJSON(req, 32768)));
route('GET', '/cue/chatgpt', () => ({ connection: directProvider()?.status() ?? null }));
route('POST', '/cue/chatgpt', async req => {
  const body = await readJSON(req, 1024);
  const provider = directProvider();
  if (!provider) throw Object.assign(Error('Requires the local Mac app.'), { status: 409 });
  return provider.update(body);
});
route('POST', '/cue/gap', async req => {
  const body = await readJSON(req, 1024);
  if (VERIFIED_AUTH && typeof body?.token === 'string') {
    accountToken();
    cueUrgency.gap(body.token, body.sequence, body.ready === true, body.focused === true,
      typeof body.displayed === 'boolean' ? body.displayed : undefined);
  }
});
route('POST', '/cue/interval', async req => {
  const body = await readJSON(req, 1024);
  return cueInterval(body?.interval, body?.migrate === true);
});
route('GET', '/cue/discussion', req => cueDiscussion(cueKnowledge()).read(new URL(req.url!, 'http://x').searchParams.get('ask')));
route('POST', '/cue/discussion/end-call', async req => {
  const { call } = await readJSON(req, 256);
  cueDiscussion(cueKnowledge()).endCall(call);
  return { ok: true };
});
route('POST', '/cue/discussion', async (req, res) => {
  const stop = new AbortController();
  res.once('close', () => stop.abort());
  // Commit headers only on a verified direct delta. Puck, history and
  // pre-stream errors still take the ordinary JSON path.
  const delta = async (text: string) => {
    stop.signal.throwIfAborted();
    accountToken();
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    if (!res.write(JSON.stringify({ text }) + '\n')) await once(res, 'drain', { signal: stop.signal });
  };
  try {
    const lines = await cueDiscussion(cueKnowledge()).submit(await readJSON(req, 32768), stop.signal,
      req.headers.accept === 'application/x-ndjson' ? delta : undefined);
    if (!res.headersSent) return lines;
    stop.signal.throwIfAborted();
    accountToken();
    res.end(JSON.stringify({ lines }) + '\n');
  } catch (error) {
    if (!res.headersSent) throw error;
    // EOF without a durable transcript is always an interruption.
    if (!res.destroyed) res.end();
  }
});
route('POST', '/cue', async req => {
  const result = await cueKnowledge().update(await readJSON(req, 131072));
  cueEvents.emit('change');
  return result;
});
// Cheap check first; Puck (the person's Amp usage) runs only for newly finished work, at most once per gap.
route('POST', '/cue/catch-up', async req => cueCatchUpNow((await readJSON(req, 1024))?.now === true));
// Whether the next catch-up is the first look, so Home can say so while it runs.
route('GET', '/cue/catch-up', () => ({ first: cueFirstLook() }));
// Direction on an ask. Sending is on unless CUE_SENDING=0 (then planning and sending return 501).
route('GET', '/cue/directions', async () => {
  const view = await cueDirections().view();
  return { ...view, workers: view.enabled ? cueWorker().view() : [] };
});
route('POST', '/cue/worker/review', async req => cueWorker().review(await readJSON(req, 65536)));
route('POST', '/cue/worker/confirm', async req => cueWorker().confirm(await readJSON(req, 1024)));
route('POST', '/cue/direction/plan', async req => cueDirections().plan(await readJSON(req, 65536)));
route('POST', '/cue/direction', async req => cueDirections().send(await readJSON(req, 131072)));
route('POST', '/cue/direction/legs/([\\w-]{16,100})/(cancel|dismiss)', (_q, _r, m) => cueDirections().leg(m[1], m[2] as 'cancel' | 'dismiss'));
/** Incremental coordinator read slice. No new dispatch route is enabled here. */
route('GET', '/coordinator', async req => {
  if (!VERIFIED_AUTH) throw httpError(503, 'Coordinator scope is not verified on this helper');
  const ownerId = accountUserId();
  const workOnly = new URL(req.url!, 'http://x').searchParams.get('workOnly') === '1';
  const [work, conversations] = await Promise.all([sidebar(), workOnly ? [] : puckConversations()]);
  if (accountUserId() !== ownerId) throw httpError(403, 'Coordinator scope changed');
  return { scope: { kind: 'personal', ownerId }, helperId: coordinatorIdentity(PATHS.state), work: work.work, coverage: work.coverage, conversations: conversations.filter(c => !excludedDiscussion(c.id)), observedAt: new Date().toISOString() };
});
route('GET', '/coordinator/topics/(T-[\\w-]+)', async (_q, _r, m) => {
  if (!VERIFIED_AUTH) throw httpError(503, 'Coordinator scope is not verified on this helper');
  const ownerId = accountUserId();
  const topic = await puckConversation(m[1], ownerId);
  if (accountUserId() !== ownerId) throw httpError(403, 'Coordinator scope changed');
  if (!topic || excludedDiscussion(topic.id)) throw httpError(404, 'Requested personal Puck topic is unavailable');
  return topic;
});
// Server-verified scope only. There is deliberately no coordinator dispatch/retry HTTP route.
route('GET', '/coordinator/operations', () => coordinatorOperations().discover());
route('POST', '/coordinator/operations', async req => {
  const operations = coordinatorOperations();
  const value = await readJSON(req, 262144);
  if (!value || typeof value !== 'object' || Object.keys(value).some(k => !['generation','reservation'].includes(k)) || typeof value.generation !== 'string') throw httpError(400, 'Expected recovery generation and reservation');
  return operations.reserve(value.reservation, value.generation);
});
route('POST', '/coordinator/operations/acknowledge', async req => {
  const operations = coordinatorOperations();
  const value = await readJSON(req, 1024);
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || typeof value.generation !== 'string') throw httpError(400, 'Expected only the current recovery generation');
  return operations.acknowledge(value.generation);
});
route('POST', '/coordinator/operations/([\\w-]{16,100})/cancel', (_q, _r, m) => coordinatorOperations().cancel(m[1]));
route('POST', '/coordinator/operations/([\\w-]{16,100})/reconcile', (_q, _r, m) => coordinatorOperations().reconcile(m[1]));
route('GET', '/spaces/(T-[\\w-]+)/threads', (_q, _r, m) => spaceThreads(m[1]));
/**
 * "Since you've been gone" for a Space: its threads that changed since the Space was last read. Amp's own card
 * text comes from a web-session call the access token cannot use (docs/capability-map.md, Spaces), so this is built from data.
 */
route('GET', '/spaces/(T-[\\w-]+)/catchup', async (_q, _r, m) => {
  const side = await amp.sidebar();
  const since: string | null = side.recentThreads.find((t: any) => t.id === m[1])?.readThrough ?? null;
  if (!since) return { since: null, threads: [] };
  const kids = await spaceThreads(m[1]);
  return {
    since,
    threads: kids.filter((k) => k.updatedAt > since).map((k) => ({ id: k.id, title: k.title, status: k.status, state: k.state, archived: k.archived, updatedAt: k.updatedAt })),
  };
});
// Schedules show on the chat or Space they wake (docs/build-plan.md, "Schedules on their work"). Pause, resume and
// delete go to Amp; a new time or task is asked of the thread, as Amp's own panel does.
const automation = async (a: any, spaces?: Map<string, string>) => ({
  id: a.id,
  title: a.title,
  schedule: a.trigger?.scheduleLabel ?? null,
  enabled: Boolean(a.enabled),
  disabledReason: a.disabledReason ?? null,
  nextRunAt: a.nextRunAt ?? null,
  lastRunAt: a.lastRunAt ?? null,
  lastRunError: a.lastRunError ?? null,
  threadId: a.targetThreadID ?? null,
  threadTitle: a.targetThreadTitle ?? null,
  spaceId: a.targetThreadID ? ((spaces ?? (await spaceIds().catch(() => null)))?.get(a.targetThreadID) ?? null) : null,
  ...(typeof a.prompt === 'string' ? { prompt: a.prompt } : {}),
});
const AUTOMATION = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
route('GET', '/automations', async () => {
  const [list, spaces] = await Promise.all([amp.automations(), spaceIds().catch(() => new Map<string, string>())]);
  return Promise.all(list.map((a) => automation(a, spaces)));
});
route('GET', `/automations/${AUTOMATION}`, async (_q, _r, m) => automation(await amp.automation(m[1])));
route('POST', `/automations/${AUTOMATION}/enabled`, async (req, _r, m) => {
  const { enabled } = await readJSON<{ enabled: unknown }>(req);
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false'), { status: 400 });
  return automation(await amp.setAutomationEnabled(m[1], enabled));
});
route('POST', `/automations/${AUTOMATION}/delete`, async (_q, _r, m) => (await amp.deleteAutomation(m[1]), { ok: true }));
// Only known fields: a box's full shape is unknown until one exists, and it may carry URLs or settings.
route('GET', '/boxes', async () => {
  const out = JSON.parse(await cli(['boxes', 'list']));
  const list: any[] = Array.isArray(out) ? out : (out?.machines ?? out?.boxes ?? []);
  return list.map((b) => ({ id: b.id ?? null, name: b.name ?? null, namespace: b.namespace ?? b.owner ?? null }));
});
route('GET', '/archived', () => archived());
route('GET', '/projects', () => projects());
route('POST', '/projects', async (req) => {
  const { source } = await readJSON<{ source: string }>(req);
  const s = source?.trim();
  if (!s) throw httpError(400, 'Give a repository URL or a name');
  // A URL or owner/repo maps an existing repository; a bare name makes a new Amp-hosted one.
  const args = /[/:]/.test(s) ? ['projects', 'create', s, '--json'] : ['projects', 'create', '--amp-hosted', '--personal', '--name', s, '--json'];
  const out = await cli(args, { timeoutMs: 120_000 });
  await projects(true);
  return JSON.parse(out);
});

// New Space from the sidebar's Spaces group: a Space with no project, as Amp's New Space makes it.
route('POST', '/spaces', async (req) => {
  const name = (await readJSON<{ name: string }>(req)).name?.trim();
  if (!name) throw httpError(400, 'Give a name');
  return JSON.parse(await cli(['spaces', 'create', name, '--json'], { timeoutMs: 60_000 }));
});

const PROJECT = '([0-9a-f-]{36})';
route('GET', '/projects/archived', async () =>
  JSON.parse(await cli(['projects', 'list', '--include-archived', '--json'])).filter((p: any) => p.archived),
);
route('POST', `/projects/${PROJECT}/rename`, async (req, _r, m) => {
  const name = (await readJSON<{ name: string }>(req)).name?.trim();
  if (!name) throw httpError(400, 'Give a name');
  await cli(['projects', 'update', m[1], '--name', name, '--json']);
  await projects(true);
});
for (const op of ['archive', 'unarchive'])
  route('POST', `/projects/${PROJECT}/${op}`, async (_q, _r, m) => {
    await cli(['projects', op, m[1], '--json']);
    await projects(true);
  });

/**
 * The model menu (docs/build-plan.md, "Model menu"): Amp's own picker list, so the top models, their one-line
 * summaries, the Staff Pick and the model new chats start on follow Amp's Model Selector settings as they change.
 */
export type PickerModel = {
  id: string; label: string; summary: string; description: string; featured: boolean; staffPick: boolean;
  startsNewThreads: boolean; effort: string | null; efforts: string[]; connectionOnly: boolean;
  /** Amp's notice for the row, or for `disabled` its own "Mode not available" one; destructive ones grey the row out. */
  notice: Notice | null;
  /** False when Amp sends `disabled` ("insufficient-credits") or a destructive notice. */
  enabled: boolean;
  /** Who pays (derived from the CLI's connections); null when they cannot be read. */
  billing: Billing | null;
};
export type Notice = { variant: string; title: string; message: string; action: { label: string; url: string } | null };
let models: { at: number; list: PickerModel[] } | null = null;
/** The user's composer settings in Amp: what Enter does, and steer or queue while the agent works. */
let composer: { at: number; v: { sendBehavior: string; enterKey: string; suggestedReplies: boolean } } | null = null;
route('GET', '/composer-settings', async () => {
  if (composer && Date.now() - composer.at < 60_000) return composer.v;
  const { settings } = await internal<{ settings: { key: string; value: any }[] }>('getAgentSettings', {});
  const get = (k: string) => settings.find((x) => x.key === k)?.value;
  const v = { sendBehavior: get('message_send_behavior') ?? 'steer', enterKey: get('enter_key_behavior') ?? 'send', suggestedReplies: get('suggested_replies_enabled') !== false };
  composer = { at: Date.now(), v };
  return v;
});

/** The color theme chosen in Amp (`color_theme`, an ID such as "theme-0"); the client shows it unless this Mac sets its own.
 *  Not cached: the page asks on load and when its window comes back, which is when a change just made in Amp must show. */
route('GET', '/amp-theme', async () => {
  const { settings } = await internal<{ settings: { key: string; value: any }[] }>('getAgentSettings', { keys: ['color_theme'] });
  return { theme: settings.find((x) => x.key === 'color_theme')?.value ?? null };
});

route('GET', '/models', async () => {
  if (models && Date.now() - models.at < 60_000) return { models: models.list };
  const [r, conns] = await Promise.all([amp.agentModes(), connections()]);
  const list = r
    .filter((m: any) => m.pickerModel && !m.dial)
    .map((m: any): PickerModel => {
      // As Amp's picker: a destructive notice wins, else `disabled` gets Amp's own notice with its link.
      const n = m.notice?.variant === 'destructive' ? m.notice
        : m.disabled ? { variant: 'destructive', title: 'Mode not available', message: m.disabled.message, action: { label: 'Upgrade or Add Credits', url: 'https://ampcode.com/pay' } }
        : m.notice;
      return {
        id: m.key,
        label: m.label,
        summary: m.pickerModel.summary ?? '',
        description: m.description ?? '',
        featured: Boolean(m.pickerModel.featured),
        staffPick: Boolean(m.pickerModel.staffPick),
        startsNewThreads: Boolean(m.pickerModel.startsNewThreads),
        effort: m.pickerModel.reasoningEffort ?? null,
        efforts: m.pickerModel.reasoningEfforts ?? [],
        connectionOnly: Boolean(m.pickerModel.connectionOnly),
        notice: n ? { variant: n.variant ?? 'default', title: n.title ?? '', message: n.message ?? '', action: n.action?.url ? { label: n.action.label, url: n.action.url } : null } : null,
        enabled: !m.disabled && n?.variant !== 'destructive',
        billing: conns ? whoPays(m.key, conns) : null,
      };
    })
    // Amp leaves out connection-only models that no connection of yours serves.
    .filter((m: PickerModel) => !m.connectionOnly || m.billing?.kind !== 'amp');
  models = { at: Date.now(), list };
  return { models: list };
});

route('POST', '/chats', async (req) => {
  const b = await readJSON<{ text: string; where: 'orb' | 'mac'; dir?: string; project?: string; space?: string; model?: string; effort?: string; fast?: boolean; attachments?: Attachment[] }>(req);
  if (!b.text?.trim()) throw httpError(400, 'Empty message');
  const o = { project: b.project, space: b.space, model: b.model, effort: b.effort, fast: b.fast };
  if (b.where === 'mac') {
    if (!b.dir) throw httpError(400, 'Pick a folder');
    if (isManaged(b.dir)) throw httpError(400, 'That folder belongs to the client (live checkout or drafts)');
    if (b.attachments?.length) throw httpError(400, 'Attachments work for orb chats; on the Mac, add them after the chat starts');
    const id = RUNNER_ID;
    const served = await runner.dirs(id);
    if (!served.includes(path.resolve(b.dir))) throw httpError(400, 'The runner does not serve that folder');
    return { id: await newRunnerChat(b.text, b.dir, [], o, id) };
  }
  return { id: await newOrbChat(b.text, { ...o, attach: b.attachments?.length ? saveUploads(b.attachments) : [] }) };
});
route('POST', '/chats/(T-[\\w-]+)/send', async (req, _res, m) => {
  const b = await readJSON<{ text: string; model?: string; effort?: string; fast?: boolean; steer?: boolean; attachments?: Attachment[] }>(req);
  if (!b.text?.trim() && !b.attachments?.length) throw httpError(400, 'Empty message');
  // One message ID for every retry, so a resend after a dropped socket is the same message.
  const mid = messageId();
  const mode = await agentModeOf(m[1]);
  if (mode === 'project-puck') {
    // A post takes the same text and image blocks as a message (Amp's schema for client_post_space_chat_message).
    const [first, ...images] = blocks(b.text ?? '', b.attachments ?? []);
    const post = (first as { text: string }).text ? [first, ...images] : images;
    if (!post.length) throw httpError(400, 'Empty post');
    return threadSocket(m[1]).call((s) => s.postSpace(post, mid));
  }
  const content = blocks(b.text ?? '', b.attachments ?? []);
  // A model or effort change applies from this message on (meta.modelSwitch, as Amp's app does).
  const sw = b.model ? { agentMode: b.model, ...(b.effort ? { reasoningEffort: b.effort } : {}) } : null;
  return threadSocket(m[1]).call(async (s) => {
    // Speed is a thread feature; a change applies from this message on, like the model.
    if (typeof b.fast === 'boolean') await s.request('client_update_thread_feature', { feature: 'fast', enabled: b.fast });
    const r = await s.sendBlocks(content, sw?.agentMode ?? mode, { messageId: mid, meta: sw ? { modelSwitch: sw } : undefined });
    // Steer: a message sent while the agent works is queued; this moves it into the running turn. When the
    // agent was idle the message is not queued and the steer call fails, which is fine.
    if (b.steer) await s.steerQueued(mid).catch(() => {});
    return r;
  });
});
// Amp's Retry on an error banner: runs the failed turn again (WebSocket `client_retry`).
route('POST', '/chats/(T-[\\w-]+)/retry', (_q, _r, m) => threadSocket(m[1]).call((s) => s.request('client_retry', {})));
route('POST', '/chats/(T-[\\w-]+)/rename', async (req, _r, m) => {
  const { title } = await readJSON<{ title: string }>(req);
  if (!title?.trim()) throw httpError(400, 'Empty title');
  return threads.rename(m[1], title.trim().slice(0, 256));
});
route('POST', '/chats/(T-[\\w-]+)/pin', async (req, _r, m) => amp.update(m[1], { pinned: Boolean((await readJSON(req)).pinned) }));
route('POST', '/chats/(T-[\\w-]+)/unread', (_q, _r, m) => amp.markUnread(m[1]));
route('POST', '/chats/(T-[\\w-]+)/unarchive', (_q, _r, m) => threads.unarchive(m[1]));
route('POST', '/chats/(T-[\\w-]+)/delete', (_q, _r, m) => threads.remove(m[1]));

route('GET', '/puck', async () => (await puckConversations()).filter(c => !VERIFIED_AUTH || !excludedDiscussion(c.id)));
/**
 * Puck's look and model from Amp's settings (docs/capability-map.md, Puck): the avatar picked in Amp, and the model
 * and speed every Puck conversation runs on. Amp lets only its settings page change the model, so the URL comes along.
 */
let puckSettings: { at: number; v: Promise<unknown> } | null = null;
/**
 * The model (`usage.model`, such as `claude-opus-5-5`) of the latest Puck reply. `listThreads` leaves Puck
 * conversations out, so they come from the CLI's search, as Puck's list does (sidebar.ts, puckConversations).
 */
async function latestPuckModel(): Promise<string | null> {
  const found: { id: string; updatedAt: string }[] = JSON.parse(await cli(['threads', 'search', 'puck:true', '--json', '--limit', '10']));
  const ids = found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((f) => f.id);
  if (!ids.length) return null;
  const owner = await currentUserId();
  const { threads } = await amp.threads({ limit: ids.length, threadIDs: ids, includeArchived: true });
  const t = ids.map((id) => threads.find((x) => x.id === id)).find((x) => x?.agentMode === 'puck' && x.messageCount > 0 && (!owner || x.creatorUserID === owner));
  if (!t) return null;
  const { messages } = await amp.messagesPage(t.id, Math.max(0, t.messageCount - 6), 6);
  return [...messages].reverse().find((x) => x.role === 'assistant' && x.usage?.model)?.usage.model ?? null;
}
route('GET', '/puck/settings', () => {
  // One read at a time: several pickers ask at once when the window comes back into focus.
  if (puckSettings && Date.now() - puckSettings.at < 30_000) return puckSettings.v;
  const v = readPuckSettings();
  puckSettings = { at: Date.now(), v };
  v.catch(() => (puckSettings = null));
  return v;
});
async function readPuckSettings() {
  const { settings } = await internal<{ settings: { key: string; value: any; settingsURL?: string }[] }>('getAgentSettings', {
    keys: ['puck_avatar', 'puck_speed', 'mode_model_overrides', 'workspace_mode_model_overrides'],
  });
  const get = (k: string) => settings.find((x) => x.key === k);
  const pin = (k: string) => {
    try {
      return JSON.parse(get(k)?.value ?? 'null')?.puck?.main ?? null;
    } catch {
      return null;
    }
  };
  // A custom "texture" Puck is drawn by Amp's web app from a texture only a signed-in ampcode.com session can read
  // (O 2026-12-07: the account token gets 401/sign-in), so it shows as Amp's classic Puck here, as Amp's own fallback does.
  const picked = get('puck_avatar')?.value || 'classic';
  const avatar = encodeURIComponent(picked.startsWith('texture-') ? 'classic' : picked);
  const m = pin('mode_model_overrides') ?? pin('workspace_mode_model_overrides');
  // Without a pin, Amp picks Puck's model itself (its docs: Opus 5.5 while a Claude subscription is linked) and no token
  // route says which. The model that wrote the latest reply in your latest Puck conversation is what it really runs.
  const ran = m?.model ? null : await latestPuckModel().catch(() => null);
  const v = {
    // The image comes from Cue's origin, so Home can find Puck's eyes in it (ui/lib/live-puck.ts).
    avatar: { image: `${BASE}api/puck/avatar/${avatar}`, thumbnail: `https://ampcode.com/puck/avatars/${avatar}/thumbnail` },
    model: m?.model ? { model: m.model, reasoningEffort: m.effort ?? undefined } : ran ? { model: ran } : null,
    /** True when the model is pinned in Amp's settings; false when it is read from the latest reply. */
    pinned: Boolean(m?.model),
    fast: get('puck_speed')?.value === 'fast',
    settingsURL: get('mode_model_overrides')?.settingsURL ?? 'https://ampcode.com/settings',
  };
  return v;
}
route('GET', '/puck/avatar/([\\w-]+)', (_q, res, m) => sendPuckAvatar(m[1], res));
route('POST', '/puck', async (req) => {
  const { text, attachments } = await readJSON<{ text: string; attachments?: Attachment[] }>(req);
  if (!text?.trim()) throw httpError(400, 'Empty message');
  const content = blocks(text, attachments ?? []);
  const id = await startPuck();
  const mid = messageId();
  await threadSocket(id).call((s) => s.sendBlocks(content, 'puck', { messageId: mid }));
  // Puck chats started this way get no title; name it after the first message, as a topic.
  const first = text.trim().split('\n')[0];
  await amp.update(id, { title: first.length > 60 ? first.slice(0, 59) + '…' : first }).catch(() => {});
  return { id };
});
route('POST', '/chats/(T-[\\w-]+)/cancel', async (_q, _r, m) => threadSocket(m[1]).call((s) => s.cancel()));
route('POST', '/chats/(T-[\\w-]+)/dialog', async (req, _r, m) => {
  const { requestId, revision, result, clicked } = await readJSON<{ requestId: string; revision: string; result: unknown; clicked?: unknown }>(req);
  return threadSocket(m[1]).call(s => {
    const request = cueDialogs(s).pending.get(requestId);
    if (!request || JSON.stringify(request.content.slice(1, 3)) !== revision) throw httpError(409, 'The dialog changed or closed. Check the current question.');
    const [, method, options] = request.content;
    // Only the UI can check event trust. This assertion is not a delivery receipt.
    const choices = options as { options?: unknown; allowOther?: boolean; requireHuman?: boolean } | undefined;
    if (choices?.requireHuman && clicked !== true) throw httpError(400, 'Choose an answer in the original dialog.');
    const valid = method === 'ui.confirm' ? typeof result === 'boolean' : typeof result === 'string' &&
      (method === 'ui.input' || (method === 'ui.select' && (choices?.allowOther === true ||
        (Array.isArray(choices?.options) && choices.options.includes(result)))));
    if (!valid) throw httpError(400, 'Choose an answer offered by the dialog.');
    return s.respondDialog(requestId, result);
  });
});
route('POST', '/chats/(T-[\\w-]+)/queued/([\\w-]+)/steer', (_q, _r, m) => threadSocket(m[1]).call((s) => s.steerQueued(m[2])));
route('POST', '/chats/(T-[\\w-]+)/queued/reorder', async (req, _r, m) => {
  const { ids } = await readJSON<{ ids: string[] }>(req);
  return threadSocket(m[1]).call((s) => s.reorderQueued(ids));
});
// Edit a queued text message: Amp has no edit call for queued messages, so remove it, queue the new text, and put it back in place.
route('POST', '/chats/(T-[\\w-]+)/queued/([\\w-]+)/edit', async (req, _r, m) => {
  const { text, order } = await readJSON<{ text: string; order: string[] }>(req);
  if (!text?.trim()) throw httpError(400, 'Empty message');
  const mode = await agentModeOf(m[1]);
  const mid = messageId();
  return threadSocket(m[1]).call(async (s) => {
    await s.removeQueued(m[2]);
    await s.sendBlocks([{ type: 'text', text: text.trim() }], mode, { messageId: mid });
    if (order.length > 1) await s.reorderQueued(order.map((q) => (q === m[2] ? mid : q))).catch(() => {});
    return { id: mid };
  });
});
route('POST', '/chats/(T-[\\w-]+)/messages/(M-\\w+)/edit', async (req, _r, m) => {
  const { text } = await readJSON<{ text: string }>(req);
  if (!text?.trim()) throw httpError(400, 'Empty message');
  const mode = await agentModeOf(m[1]);
  if (mode === 'project-puck') throw httpError(400, 'Space posts cannot be edited');
  return threadSocket(m[1]).call((s) => s.editMessage(m[2], text.trim(), mode));
});
route('POST', '/chats/(T-[\\w-]+)/queued/([\\w-]+)/remove', async (_q, _r, m) => threadSocket(m[1]).call((s) => s.removeQueued(m[2])));
route('POST', '/chats/(T-[\\w-]+)/read', (_q, _r, m) => amp.markRead(m[1]));
route('POST', '/chats/(T-[\\w-]+)/archive', (_q, _r, m) => threads.archive(m[1]));
route('POST', '/chats/(T-[\\w-]+)/label', async (req, _r, m) => {
  const { label } = await readJSON(req);
  if (!label?.trim()) throw httpError(400, 'Empty label');
  return threads.label(m[1], label);
});

/**
 * Amp's private attachment images, fetched with the client's token, so a browser that is not signed in to
 * ampcode.com still shows them. Only `https://ampcode.com/user-content/attachments/<name>` (checked after the URL is
 * parsed, so `..` cannot reach other routes with the token), only for the client's own page, and only images.
 */
const ATTACHMENT = /^\/user-content\/attachments\/[A-Za-z0-9._-]+$/;
route('GET', '/media', async (req, res) => {
  // Browsers mark cross-site requests; another site's page must not use the token through this route.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw httpError(403, 'Only for the client page');
  let u: URL;
  try {
    u = new URL(new URL(req.url ?? '/', 'http://x').searchParams.get('url') ?? '');
  } catch {
    throw httpError(400, 'Not an Amp attachment');
  }
  if (u.protocol !== 'https:' || u.host !== 'ampcode.com' || u.username || u.password || u.search || !ATTACHMENT.test(u.pathname)) throw httpError(400, 'Not an Amp attachment');
  const r = await authFetch(u.origin + u.pathname, { redirect: 'error' });
  if (!r.ok) throw httpError(r.status, `Attachment: ${r.status}`);
  const type = r.headers.get('content-type') ?? '';
  if (!type.startsWith('image/')) throw httpError(415, 'Not an image');
  const image = Buffer.from(await r.arrayBuffer());
  if (VERIFIED_AUTH) accountToken();
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened on its own runs no script, and other sites cannot embed it.
    'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(image);
});

/** What link chips and thread cards show about linked threads: title, kind, state, status, commits. Archived threads too. */
route('POST', '/titles', async (req) => {
  const ids = ((await readJSON<{ ids: string[] }>(req)).ids ?? []).filter((i) => /^T-[\w-]+$/.test(i)).slice(0, 50);
  if (!ids.length) return {};
  const [{ threads }, side] = await Promise.all([amp.threads({ limit: ids.length, threadIDs: ids, includeArchived: true }), amp.sidebar().catch(() => ({ recentThreads: [] as any[] }))]);
  const sideById = new Map(side.recentThreads.map((t: any) => [t.id, t]));
  return Object.fromEntries(
    threads.map((t: any) => {
      const s: any = sideById.get(t.id);
      return [
        t.id,
        {
          title: t.title ?? '',
          space: t.agentMode === 'project-puck',
          archived: Boolean(t.archived),
          state: s?.meta?.lastKnownAgentState?.state ?? null,
          status: s?.statusMessage?.text ?? null,
          commits: s?.linkedCommitCount ?? null,
          updatedAt: s?.updatedAt ?? (t.userLastInteractedAt ? new Date(t.userLastInteractedAt).toISOString() : null),
        },
      ];
    }),
  );
});

route('GET', '/runner/dirs', async () => (await runner.dirs(RUNNER_ID)).filter((d) => !isManaged(d)));
route('POST', '/runner/dirs', async (req) => {
  const { dir } = await readJSON<{ dir: string }>(req);
  const d = path.resolve(dir.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
  if (isManaged(d)) throw httpError(400, 'That folder belongs to the client (live checkout or drafts)');
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw httpError(400, 'No such folder');
  await runner.add(d, RUNNER_ID);
  return { dir: d };
});

/** Hover prefetch: open the chat's socket now, so a click finds it loaded. Held for 30 s, then the usual idle close. */
route('POST', '/chats/(T-[\\w-]+)/prefetch', (_q, _r, m) => {
  const s = threadSocket(m[1]);
  const release = s.hold();
  s.open()
    .catch(() => {})
    .finally(() => setTimeout(release, 30_000));
});

/**
 * Browser WebSocket for one chat. `events` replaces the chat's state: first a preview (`partial`, the latest
 * messages or the last log) while the server connects, then the full log; later events stream one by one.
 */
export const wss = new WebSocketServer({ noServer: true });
wss.on('connection', async (ws, req) => {
  if (VERIFIED_AUTH) { try { accountToken(); } catch { return ws.close(1008, 'account unavailable'); } }
  const id = new URL(req.url ?? '/', 'http://x').searchParams.get('thread') ?? '';
  if (!/^T-[\w-]+$/.test(id)) return ws.close(1008, 'bad thread');
  const s = threadSocket(id);
  const release = s.hold();
  const send = (o: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));
  const unwatch = VERIFIED_AUTH ? onAccountAuthStop(() => {
    send({ type: 'error', error: 'Account connection stopped; restart the helper', status: 403 });
    ws.close(1008, 'account unavailable');
  }) : () => {};
  // Same tick as each check: the log so far, then every later event, with no gap or duplicate.
  // While the server (re)connects, events are held back: the full log that follows has them.
  const unsub = s.subscribe((e) => {
    if (e.method === 'cue_preview') send({ type: 'events', events: s.preview, partial: true });
    else if (e.method === 'cue_reset') send({ type: 'reset' });
    else if (e.method === 'cue_resumed') send({ type: 'events', events: s.log });
    else if (s.resumed) send({ type: 'event', event: e });
  });
  ws.on('close', () => {
    unwatch();
    unsub();
    release();
  });
  if (s.resumed) return send({ type: 'events', events: s.log });
  if (s.preview) send({ type: 'events', events: s.preview, partial: true });
  try {
    await s.open();
  } catch (e: any) {
    send({ type: 'error', error: e.message, status: e.status ?? null });
  }
});
