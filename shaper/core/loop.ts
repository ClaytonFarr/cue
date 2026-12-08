import fs from 'node:fs';
import path from 'node:path';
import { elementsText } from './element-context.ts';
import { tail, withLock } from './run.ts';
import type { ShaperAgent } from './agent.ts';
import type { DraftStore, EngineId, Host, PreviewTarget } from './seams.ts';
import * as store from './store.ts';
import type { Draft, ShaperRequest } from './store.ts';

/**
 * The Shaper loop (docs/build-plan.md, "Shaper loop, end to end"): drafts, requests, snapshots,
 * ship, catch-up, discard. It knows the four seams, not Amp, Git commands, launchd or the build.
 */

export type LoopConfig = {
  agent: ShaperAgent;
  /** The engine a new draft starts on. */
  defaultEngine: EngineId;
  drafts: DraftStore;
  preview: PreviewTarget;
  host: Host;
  /** Where draft folders go. */
  draftsDir: string;
  /** The app's name, for Shaper's first message. */
  appName: string;
  /** Folders Shaper must never touch (the live checkout). */
  protectedDirs: string[];
  /** The command Shaper runs before it ends a turn that changed code. */
  checkCommand: string;
  /** Ledger folder inside the repo, one file per shipped draft. */
  ledgerDir: string;
};

let cfg: LoopConfig;
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ended = (d: Draft) => d.state === 'shipped' || d.state === 'discarded';
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
function must(id: string) {
  return store.get(id) ?? fail(404, 'No such draft');
}
function note(d: Draft, line: string) {
  console.log(`[${d.id}] ${line}`);
  if (d.ship) {
    d.ship.step = line;
    d.ship.log.push(`${new Date().toLocaleTimeString()} ${line}`);
  }
  store.save();
}

// ---------- Preview ----------

const starting = new Map<string, Promise<void>>();
export function startPreview(d: Draft): Promise<void> {
  if (ended(d) || d.folderRemoved) return Promise.resolve();
  let p = starting.get(d.id);
  if (!p) {
    p = (async () => {
      store.update(d, { preview: 'starting', previewError: null });
      const r = await cfg.preview.start(d);
      if (r.ok) {
        store.update(d, { preview: 'running' });
        store.logLoop({ draft: d.id, previewStartMs: r.ms });
      } else store.update(d, { preview: 'failed', previewError: r.error });
    })().finally(() => starting.delete(d.id));
    starting.set(d.id, p);
  }
  return p;
}

export async function stopPreview(d: Draft) {
  await cfg.preview.stop(d);
  if (d.preview !== 'stopped') store.update(d, { preview: 'stopped' });
}

export async function restartPreview(id: string) {
  const d = must(id);
  await stopPreview(d);
  await startPreview(d);
}

/** At most two previews run: the selected draft's and the one shown before it. */
let shown: string[] = [];
export async function select(id: string | null) {
  if (id) shown = [id, ...shown.filter((x) => x !== id)].slice(0, 2);
  for (const d of store.all()) if (!ended(d) && !shown.includes(d.id) && d.preview !== 'stopped') await stopPreview(d);
  const d = id ? store.get(id) : undefined;
  if (d && !ended(d) && (d.preview === 'stopped' || d.preview === 'failed')) void startPreview(d);
}

// ---------- Agent session ----------

const watched = new Map<string, () => void>();
function watch(d: Draft) {
  if (!d.chatId || watched.has(d.id)) return;
  watched.set(
    d.id,
    cfg.agent.watch(d.chatId, () => {
      store.events.emit('change');
      void onAgentChange(d.id);
    }),
  );
}
function unwatch(d: Draft) {
  watched.get(d.id)?.();
  watched.delete(d.id);
}

/** A turn has ended when the agent is idle and our message has an answer (or was interrupted). */
function onAgentChange(id: string) {
  return withLock(`draft:${id}`, async () => {
    const d = store.get(id);
    if (!d?.turn || !d.chatId || d.folderRemoved) return;
    const t = cfg.agent.turnEnd(d.chatId, Date.parse(d.turn.sentAt) - 60_000);
    if (!t || t.messageId === d.lastMessage) return;
    if (!t.answered && !d.turn.interrupted) return;
    await turnEnded(d, t.messageId);
  }).catch((e) => console.error(`[${id}] turn end:`, e.message));
}

async function turnEnded(d: Draft, messageId: string) {
  const turn = d.turn!;
  const snap = await snapshot(d, { summary: turn.summary, message: messageId, interrupted: turn.interrupted });
  store.logLoop({ draft: d.id, kind: turn.kind, sentAt: turn.sentAt, turnMs: Date.now() - Date.parse(turn.sentAt) });
  store.update(d, { turn: null, lastMessage: messageId });
  if (d.state === 'shipping' && d.ship) {
    if (d.ship.stopRequested) return stopShip(d, 'Ship stopped', true);
    const kind = d.ship.awaitingFix;
    if (kind) {
      d.ship.awaitingFix = null;
      if (kind === 'ledger') d.ship.ledgerDone = true;
      store.save();
      if (kind === 'conflict' && snap.conflict) return stopShip(d, 'Shaper did not resolve the merge conflict', true);
      runShip(d.id);
    }
    return;
  }
  if (d.state === 'open') await sendNext(d);
}

function intro(d: Draft) {
  return `You are Shaper's agent: you shape this app, ${cfg.appName}, from inside it. You work on one draft.

Draft folder: ${d.folder} (branch ${d.branch}). Its preview runs with hot reload, so UI changes show at once. Server changes need "Restart preview", which the user clicks.

Rules:
- Work only in this folder. Never touch ${cfg.protectedDirs.join(', ')} or other draft folders.
- You may commit, but never rebase, reset, amend, switch branches, push or force-push.
- The client makes a snapshot commit after each of your turns, and runs ship and catch-up.
- Don't start dev servers; the preview already runs.
- Run \`${cfg.checkCommand}\` before you end a turn that changed code.
- Read AGENTS.md and docs/ when the request needs context. The Shaper core is in shaper/ (see shaper/README.md).
- Requests come from the person through the app. You cannot ask questions mid-turn: if a request is unclear, say what you need and end the turn.`;
}

function requestText(d: Draft, req: ShaperRequest) {
  const parts = req.items.map((s) => s.trim()).filter(Boolean);
  if (req.elements.length) parts.push(elementsText(req.elements));
  if (req.images.length) {
    // Saved inside the draft folder (ignored by Git), where the agent can open them.
    const dir = path.join(d.folder, '.shaper-tmp/shots');
    fs.mkdirSync(dir, { recursive: true });
    const files = req.images.map((img, i) => {
      const ext = img.mediaType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
      const f = path.join(dir, `${req.id}-${i + 1}.${ext}`);
      fs.writeFileSync(f, Buffer.from(img.data, 'base64'));
      return f;
    });
    parts.push('Screenshots (open them with view_media):\n' + files.join('\n'));
  }
  return parts.join('\n\n');
}

const summaryOf = (req: ShaperRequest | null) => {
  const first = (req?.items.find((s) => s.trim()) ?? (req?.elements.length ? 'Picked elements' : 'Request')).trim().split('\n')[0];
  return first.length > 64 ? first.slice(0, 63) + '…' : first;
};

async function sendRequest(d: Draft, req: ShaperRequest | null, kind: 'request' | 'fix', fixText?: string) {
  const text = fixText ?? requestText(d, req!);
  const summary = `Snapshot: ${kind === 'fix' ? fixText!.split('\n')[0].slice(0, 60) : summaryOf(req)}`;
  store.update(d, { turn: { requestId: req?.id ?? null, summary, sentAt: now(), interrupted: false, kind, request: req ?? undefined }, error: null });
  if (req) (d.history ??= []).push({ requestId: req.id, summary: summaryOf(req), text: req.items.join('\n\n'), at: now() });
  try {
    if (!d.chatId) {
      const id = await cfg.agent.startSession({ folder: d.folder, instructions: intro(d), prompt: text, engine: d.engine ?? cfg.defaultEngine });
      store.update(d, { chatId: id });
      watch(d);
    } else {
      await cfg.agent.prompt(d.chatId, text);
    }
  } catch (e: any) {
    if (req && kind === 'request') {
      d.queue.unshift(req);
      d.history?.pop();
    }
    store.update(d, { turn: null, error: `Could not send to Shaper: ${e.message}` });
    throw e;
  }
}

/** One request per turn: the next one goes after the snapshot. */
async function sendNext(d: Draft) {
  if (d.turn || d.state !== 'open' || !d.queue.length || d.folderRemoved) return;
  const req = d.queue.shift()!;
  store.save();
  await sendRequest(d, req, 'request');
}

// ---------- Snapshots ----------

async function push(d: Draft) {
  const ok = await cfg.drafts.push(d);
  store.update(d, { pushPending: !ok });
  return ok;
}

/** Commits every change, even when nothing changed, then pushes. */
async function snapshot(d: Draft, o: { summary: string; message?: string; interrupted?: boolean }) {
  const trailers: Record<string, string> = { 'Shaper-Draft': d.id };
  if (d.chatId) trailers['Shaper-Chat'] = d.chatId;
  if (o.message) trailers['Shaper-Message'] = o.message;
  if (o.interrupted) trailers['Shaper-Interrupted'] = 'true';
  const r = await cfg.drafts.snapshot(d, o.summary, trailers);
  await push(d);
  return r;
}

/** What a snapshot covers: the draft's code, not the agent's chat or app data. */
export const SNAPSHOT_COVERS = "The draft folder's files that Git tracks: code, docs and config. Not the agent's chat, not Amp data, not app data.";

export async function snapshots(id: string) {
  const d = must(id);
  return { covers: SNAPSHOT_COVERS, snapshots: await cfg.drafts.snapshots(d) };
}

// ---------- Drafts ----------

async function newDraft(req: ShaperRequest, engine: EngineId): Promise<Draft> {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const used = new Set(store.all().map((d) => d.id));
  let n = 1;
  while (used.has(`d-${date}-${n}`) || (await cfg.drafts.branchExists(`shaper/${date}-${n}`))) n++;
  const ports = new Set(store.all().filter((d) => !ended(d)).map((d) => d.port));
  let port = 4400;
  while (ports.has(port)) port++;
  const d: Draft = {
    id: `d-${date}-${n}`,
    name: summaryOf(req),
    base: 'main',
    branch: `shaper/${date}-${n}`,
    chatId: null,
    engine,
    folder: path.join(cfg.draftsDir, `d-${date}-${n}`),
    port,
    preview: 'stopped',
    previewError: null,
    state: 'open',
    createdAt: now(),
    updatedAt: now(),
    endedAt: null,
    queue: [req],
    turn: null,
    lastMessage: null,
    history: [],
    ship: null,
    pushPending: false,
    folderRemoved: false,
    folderError: null,
    error: null,
  };
  store.add(d);
  return d;
}

/** Folder from the latest base, dependencies, attached to the agent, preview started. Safe to repeat. */
async function setupDraft(d: Draft) {
  await cfg.drafts.create(d);
  const t0 = Date.now();
  await cfg.preview.prepare(d.folder);
  store.logLoop({ draft: d.id, installMs: Date.now() - t0 });
  await cfg.agent.attachFolder(d.folder);
  shown = [d.id, ...shown.filter((x) => x !== d.id)].slice(0, 2);
  void startPreview(d);
}

export async function request(draftId: string | null, req: ShaperRequest, engine?: EngineId) {
  if (draftId) {
    const d = must(draftId);
    if (d.state !== 'open') fail(409, 'This draft takes no requests while it ships');
    d.queue.push(req);
    store.save();
    await withLock(`draft:${d.id}`, () => sendNext(d));
    return d.id;
  }
  const d = await newDraft(req, engine ?? cfg.defaultEngine);
  void (async () => {
    try {
      await setupDraft(d);
      await withLock(`draft:${d.id}`, () => sendNext(d));
    } catch (e: any) {
      store.update(d, { error: e.message });
    }
  })();
  return d.id;
}

/** Switch the draft's engine at a turn boundary; the next turn resumes from the chat record. */
export function setEngine(id: string, engine: EngineId) {
  const d = must(id);
  if (d.turn) fail(409, 'Switch engines when the agent is idle (at a turn boundary)');
  if (d.chatId) cfg.agent.setEngine(d.chatId, engine);
  store.update(d, { engine });
}

export function chat(id: string) {
  const d = must(id);
  return d.chatId ? cfg.agent.record(d.chatId) : { meta: null, entries: [] };
}

export const engines = () => cfg.agent.engines();

/** Sends the next queued request again, after a send error. */
export async function retrySend(id: string) {
  const d = must(id);
  store.update(d, { error: null });
  await withLock(`draft:${id}`, () => sendNext(d));
}

export function removeQueued(id: string, requestId: string) {
  const d = must(id);
  store.update(d, { queue: d.queue.filter((q) => q.id !== requestId) });
}

export async function interrupt(id: string) {
  const d = must(id);
  if (!d.turn || !d.chatId) return;
  d.turn.interrupted = true;
  store.save();
  await cfg.agent.cancel(d.chatId);
}

/** Removing a folder never loses work: snapshot and push come first, and the store refuses a dirty folder. */
export async function endDraft(d: Draft) {
  await stopPreview(d).catch(() => {});
  unwatch(d);
  if (d.folderRemoved) return;
  if (!fs.existsSync(d.folder)) return void store.update(d, { folderRemoved: true, folderError: null });
  if (d.pushPending && !(await push(d))) return void store.update(d, { folderError: 'The push failed; the folder stays until the branch is pushed' });
  if (await cfg.drafts.changes(d.folder)) return void store.update(d, { folderError: 'The folder has uncommitted changes' });
  await cfg.agent.detachFolder(d.folder).catch(() => {});
  const err = await cfg.drafts.remove(d);
  store.update(d, err ? { folderError: err.slice(0, 500) } : { folderRemoved: true, folderError: null });
}

/** An interrupted tool can keep writing after the turn ends (observed: about 12 s). */
async function waitQuiet(d: Draft, maxMs = 30_000) {
  let last = '';
  let same = 0;
  for (const t0 = Date.now(); Date.now() - t0 < maxMs && same < 3; await sleep(1000)) {
    const c = await cfg.drafts.changes(d.folder);
    same = c === last ? same + 1 : 0;
    last = c;
  }
}

export async function retryFolder(id: string) {
  const d = must(id);
  if (!ended(d)) fail(409, 'The draft is still open');
  await withLock(`draft:${id}`, async () => {
    if (fs.existsSync(d.folder) && (await cfg.drafts.changes(d.folder))) await snapshot(d, { summary: 'Snapshot before folder removal' });
    await endDraft(d);
  });
}

/** Ends the agent session so it leaves the person's lists (ship and discard). */
async function closeSession(d: Draft, reason: 'shipped' | 'discarded') {
  if (d.chatId) await cfg.agent.close(d.chatId, reason).catch((e) => console.error(`[${d.id}] close session:`, e.message));
}

export async function discard(id: string) {
  const d = must(id);
  if (d.state === 'shipping') fail(409, 'Stop the ship first');
  if (ended(d)) fail(409, 'The draft has ended');
  store.update(d, { queue: [] });
  if (d.turn && d.chatId) {
    await interrupt(id).catch(() => {});
    for (let i = 0; i < 120 && d.turn; i++) await sleep(500);
  }
  await withLock(`draft:${id}`, async () => {
    if (fs.existsSync(d.folder)) {
      await waitQuiet(d);
      await snapshot(d, { summary: 'Snapshot at discard', interrupted: Boolean(d.turn) });
    }
    store.update(d, { state: 'discarded', endedAt: now(), turn: null });
    await endDraft(d);
    await closeSession(d, 'discarded');
  });
}

function conflictText(why: string, base: string, files: string[]) {
  return `${why}: merging the latest ${base} into this draft gave conflicts in:
${files.join('\n')}

Resolve every conflict marker so both sides' changes work together, then run \`${cfg.checkCommand}\`. Don't commit, abort the merge, or run git merge or rebase; the client commits when your turn ends.`;
}

/** Catch up with the base: merge it in. A conflict goes to Shaper; its snapshot completes the merge. */
export async function catchUp(id: string) {
  const d = must(id);
  if (d.state !== 'open') fail(409, 'Only an open draft can catch up');
  if (d.turn) fail(409, 'Wait for Shaper to finish');
  return withLock(`draft:${id}`, async () => {
    const m = await cfg.drafts.mergeBase(d);
    if (m.ok) {
      await push(d);
      return { result: m.upToDate ? 'Already up to date' : 'Merged' };
    }
    if (!m.files.length) throw new Error(`Merge failed: ${m.out.slice(0, 1000)}`);
    await sendRequest(d, null, 'fix', conflictText('Catching up with main', d.base, m.files));
    return { result: 'Conflict sent to Shaper' };
  });
}

// ---------- Ship ----------

export async function ship(id: string) {
  const d = must(id);
  if (d.state !== 'open') fail(409, 'The draft is not open');
  if (d.turn || d.queue.length) fail(409, 'Wait for Shaper to finish');
  await cfg.drafts.refresh();
  if (!(await cfg.drafts.differs(d))) fail(409, 'Nothing to ship: the draft matches main');
  store.update(d, {
    state: 'shipping',
    error: null,
    ship: { queuedAt: now(), step: 'Queued', awaitingFix: null, fixes: { conflict: 0, check: 0 }, pushRetries: 0, log: [] },
  });
  runShip(id);
}

function runShip(id: string) {
  void withLock('ship', () => shipSteps(id)).catch(async (e) => {
    const d = store.get(id);
    if (d?.state === 'shipping') await stopShip(d, e.message).catch(() => {});
  });
}

export async function requestStopShip(id: string) {
  const d = must(id);
  if (d.state !== 'shipping' || !d.ship) fail(409, 'The draft is not shipping');
  d.ship.stopRequested = true;
  store.save();
  if (d.turn) await interrupt(id);
  else if (d.ship.awaitingFix) await withLock(`draft:${id}`, () => stopShip(d, 'Ship stopped'));
}

async function stopShip(d: Draft, reason: string, snapshotted = false) {
  if (!snapshotted && fs.existsSync(d.folder)) {
    if ((await cfg.drafts.merging(d.folder)) || (await cfg.drafts.changes(d.folder))) await snapshot(d, { summary: 'Snapshot at ship stop' });
  }
  console.log(`[${d.id}] ship stopped: ${reason}`);
  store.update(d, { state: 'open', ship: null, error: reason });
}

async function askShaper(d: Draft, kind: 'conflict' | 'check' | 'ledger', text: string, line: string) {
  d.ship!.awaitingFix = kind;
  if (kind !== 'ledger') d.ship!.fixes[kind]++;
  note(d, line);
  await sendRequest(d, null, 'fix', text);
}

/** The customization ledger: one file per shipped draft. The client fills the facts; Shaper writes what, why and how to check. */
function ledgerFile(d: Draft) {
  return path.join(cfg.ledgerDir, `${d.id}.md`);
}
function writeLedgerTemplate(d: Draft) {
  const reqs = (d.history ?? []).map((h, i) => `${i + 1}. ${h.text.split('\n')[0].slice(0, 200) || h.summary}`).join('\n');
  const body = `# ${d.name}

- Draft: ${d.id}, branch \`${d.branch}\`, shipped ${now().slice(0, 10)}
- Chat: ${d.chatId ?? 'none'} (${d.chatId?.startsWith('T-') ? 'Amp thread' : 'workbench chat record'})
- Requests:
${reqs.replace(/^/gm, '  ') || '  (none)'}

## What changed

TODO

## Why

TODO

## How to check

TODO
`;
  const f = path.join(d.folder, ledgerFile(d));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
}

async function shipSteps(id: string): Promise<void> {
  const d = store.get(id);
  if (!d || d.state !== 'shipping' || !d.ship || d.ship.awaitingFix) return;
  const stopped = () => (d.ship?.stopRequested ? (stopShip(d, 'Ship stopped'), true) : false);
  if (stopped()) return;

  note(d, 'Snapshot');
  if (await cfg.drafts.changes(d.folder)) await snapshot(d, { summary: 'Snapshot before ship' });
  if (stopped()) return;

  note(d, `Merge ${d.base} into the draft`);
  const m = await cfg.drafts.mergeBase(d);
  if (!m.ok) {
    if (!m.files.length) throw new Error(`Merge failed: ${m.out.slice(0, 1000)}`);
    if (d.ship.fixes.conflict >= 1) return stopShip(d, `Merge conflict in:\n${m.files.join('\n')}`);
    return askShaper(d, 'conflict', conflictText('Shipping this draft', d.base, m.files), 'Shaper resolves the merge conflict');
  }
  if (stopped()) return;

  if (!d.ship.ledgerDone) {
    writeLedgerTemplate(d);
    return askShaper(
      d,
      'ledger',
      `Shipping this draft: complete its customization ledger entry, ${ledgerFile(d)}. Replace the three TODOs, briefly:
- What changed: the behavior a person notices, and the main files.
- Why: the goal behind the requests, in the person's words where you can.
- How to check: one or two steps a person or a test can run to confirm it still works.
Change nothing else. Don't commit; the client commits when your turn ends.`,
      'Shaper writes the ledger entry',
    );
  }

  note(d, 'Checks');
  const c = await cfg.host.checks(d.folder);
  const markers = c.ok ? await cfg.drafts.conflictMarkers(d) : [];
  if (!c.ok || markers.length) {
    const out = c.ok ? `Conflict markers:\n${markers.join('\n')}` : c.out;
    if (d.ship.fixes.check >= 1) return stopShip(d, `Checks failed:\n${tail(out, 3000)}`);
    return askShaper(
      d,
      'check',
      `Shipping this draft: the checks failed. Fix the cause, then run \`${cfg.checkCommand}\` and the build. Don't commit; the client commits when your turn ends.\n\n\`\`\`\n${tail(out)}\n\`\`\``,
      'Shaper fixes the checks',
    );
  }
  if (stopped()) return;

  note(d, `Merge into ${d.base}`);
  const pushed = await cfg.drafts.mergeIntoBase(d, `Ship: ${d.name}`);
  if (pushed !== true) {
    if (d.ship.pushRetries >= 1) return stopShip(d, `Push of ${d.base} rejected: ${pushed}`);
    d.ship.pushRetries++;
    store.save();
    return shipSteps(id);
  }

  note(d, 'Push the draft branch');
  await push(d);
  note(d, 'Shipped');
  store.update(d, { state: 'shipped', endedAt: now() });
  await endDraft(d);
  await closeSession(d, 'shipped');
  await cfg.host.deploy();
}

// ---------- List and start ----------

export async function list() {
  return Promise.all(
    store.all().map(async (d) => {
      const { ahead, behind } = ended(d) ? { ahead: 0, behind: 0 } : await cfg.drafts.aheadBehind(d).catch(() => ({ ahead: 0, behind: 0 }));
      const { queue, turn, history, ...rest } = d;
      return {
        ...rest,
        queue: queue.map((q) => ({ id: q.id, summary: summaryOf(q) })),
        working: Boolean(turn),
        turnKind: turn?.kind ?? null,
        agentState: d.chatId ? cfg.agent.state(d.chatId) : null,
        engine: d.engine ?? (d.chatId?.startsWith('T-') ? 'amp' : cfg.defaultEngine),
        ahead,
        behind,
      };
    }),
  );
}

/** At start: reconcile previews, resume watching, finish turns that ended while the server was down, resume ships. */
export async function init(config: LoopConfig) {
  cfg = config;
  for (const d of store.all()) {
    if (ended(d)) {
      if (!d.folderRemoved) void endDraft(d);
      continue;
    }
    if (await cfg.preview.alive(d)) {
      if (d.preview !== 'running') store.update(d, { preview: 'running' });
      shown.push(d.id);
    } else if (d.preview !== 'stopped') store.update(d, { preview: 'stopped' });
    if (d.turn && !d.chatId) {
      // The session was never created: put the request back.
      const req = d.turn.request;
      store.update(d, { turn: null });
      if (req) d.queue.unshift(req);
      store.save();
    }
    watch(d);
    if (!fs.existsSync(path.join(d.folder, 'node_modules'))) {
      void setupDraft(d)
        .then(() => withLock(`draft:${d.id}`, () => sendNext(d)))
        .catch((e) => store.update(d, { error: e.message }));
      continue;
    }
    if (d.state === 'shipping' && d.ship && !d.ship.awaitingFix) runShip(d.id);
    if (d.state === 'open' && !d.turn && d.queue.length) void withLock(`draft:${d.id}`, () => sendNext(d)).catch(() => {});
  }
  shown = shown.slice(0, 2);
}
