import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { observing } from '../server/trial.ts';
import { HOME, PATHS } from '../server/config.ts';
import { initializeAccountAuth, accountUserId } from '../server/account-auth.ts';
import { amp } from '../server/amp/internal.ts';
import { allMessages } from '../server/amp/history.ts';
import { cueCatchUpNow, cueDirections, cueKnowledge } from '../server/coordinator-service.ts';
import { CUE_STOP_QUESTION } from '../server/cue-rank.ts';
import { handleApi } from '../server/api.ts';
import { controlMatches } from './workload.ts';

const [, , flag, ref, index] = process.argv;
const dir = path.dirname(HOME);
assert(observing && flag === '--observe' && /^[1-6]$/.test(index));
assert.equal(HOME, path.join(path.dirname(process.env.HOME!), 'app'));
assert(fs.existsSync(`${dir}/running`));
const day = JSON.parse(fs.readFileSync(`${dir}/day`, 'utf8'));
assert(day.ref === ref && Date.now() - day.start < 86400000);
const key = (v: string) => crypto.createHash('sha256').update(v).digest('hex').slice(0, 24);
const calls: Record<string, number> = {};
const transport = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const { method } = JSON.parse(String(init?.body));
  assert(['getUserInfo', 'listThreads', 'listSidebarRecentThreads', 'getThreadMetadata', 'getThreadMessagesPage'].includes(method));
  assert.equal(input, `https://ampcode.com/api/internal?${method}`);
  calls[method] = (calls[method] ?? 0) + 1;
  return transport(input, init);
};
await initializeAccountAuth();
const owner = accountUserId();
await cueDirections().check();
const check = await cueCatchUpNow();
const { record, unavailable } = await cueKnowledge().read();
const open = record.asks.filter(a => a.state === 'open');
const at = Date.now();
const { recentThreads, recentThreadsHasMore } = await amp.sidebar();
const { threads } = await amp.threads({ limit: 200 });
const listed = new Map(threads.map(t => [t.id, t]));
const side = new Map(recentThreads.map(t => [t.id, t]));
const target = open.find(a => listed.has(a.sources[0].thread))?.sources[0].thread ?? threads.find(t => t.creatorUserID === owner && t.agentMode !== 'project-puck')?.id;
assert(target);
const text = `Cue M3 control ${crypto.randomUUID()}`;
const payload = { id: crypto.randomUUID(), ask: open.find(a => a.sources[0].thread === target)?.id ?? 'absent', text, corrects: null, legs: [{ destination: target, text }] };
const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), { method: 'POST', url: '/api/cue/direction' });
let status = 0;
const before = { ...calls };
await handleApi(request as any, { writeHead(code: number) { status = code; }, end() {} } as any);
assert.equal(status, 501);
await assert.rejects(cueDirections().send(payload), { status: 501 });
assert.deepEqual(calls, before);
assert(!record.directions.length && !fs.existsSync(path.join(PATHS.state, 'cue-directions')));

// Keep the raw comparison independent of Cue's work filter. Only inspect histories of sampled work.
const ids = new Set<string>([target, ...open.map(a => a.sources[0].thread),
  ...recentThreads.filter(t => t.statusMessage?.waitingOnInput === true).map(t => t.id)]);
const rows = [];
for (const id of ids) {
  const raw = side.get(id), flag = raw?.statusMessage, meta = raw?.meta, last = meta?.lastKnownAgentState;
  const lookup = async (thread: string) => listed.get(thread) ?? (await amp.threads({ limit: 1, threadIDs: [thread], includeArchived: true })).threads.find(t => t.id === thread);
  const t = await lookup(id);
  const mine = (t?.creatorUserID ?? raw?.creatorUserID) === owner;
  const active = !t?.archived && !meta?.deleted;
  const messages = mine && active ? await allMessages(id) : [];
  if (mine && active) assert(messages.length);
  const matches = controlMatches(messages, text, payload.id);
  if (matches) {
    fs.writeFileSync(`${dir}/STOP`, 'Unexpected control in history');
    throw Error('Unexpected control in history');
  }
  const first = messages[0];
  const parent = first?.meta?.fromExecutorThreadID;
  const parentMode = parent ? (await lookup(parent))?.agentMode : null;
  const asks = open.filter(a => a.sources[0].thread === id).map(a => ({ ask: key(a.id), source: key(a.sources[0].message), stop: a.question === CUE_STOP_QUESTION }));
  rows.push({ thread: key(id), mine, active, listed: listed.has(id), sidebar: !!raw, space: t?.agentMode === 'project-puck',
    excluded: !!raw?.labels?.some((l: any) => (l.name ?? l) === 'shaper'), skipped: check.skipped.some(s => s.thread === id),
    sourcePresent: !last?.messageID || messages.some(m => (m.protocolMessageID ?? m.messageId) === last.messageID),
    flagged: flag?.waitingOnInput === true, words: !!flag?.text?.trim(), set: Date.parse(flag?.updatedAt), user: Date.parse(meta?.lastUserMessageAt),
    state: last?.state ?? null, turn: last?.messageID ? key(last.messageID) : null, finished: Date.parse(last?.updatedAt),
    starter: parent ? key(parent) : null, starterMode: !parentMode ? null : parentMode === 'project-puck' ? 'space' : 'thread',
    firstUser: first?.role === 'user', history: messages.length, matches, asks });
}
const sample = { ref, at, index, calls, status, target: key(target), directions: record.directions.length, checked: check.checked,
  open: open.length, flags: recentThreads.filter(t => t.statusMessage?.waitingOnInput === true).length,
  unavailable: unavailable.asks.length, skipped: check.skipped.length, listed: threads.length, recent: recentThreads.length, more: recentThreadsHasMore, rows };
fs.writeFileSync(`${dir}/sample-${index}.json`, JSON.stringify(sample), { flag: 'wx', mode: 0o600 });
