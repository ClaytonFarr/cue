import type { CueService } from './cue-service.ts';

export type Focus = { generation: string; revision: number; ask: string };

/** The helper verifies the account and destination. Sharing does not change who owns a thread. */
export type AskAccess = {
  owner: () => string;
  knowledge: Pick<CueService, 'read'>;
  work: (thread: string) => Promise<{ thread: string; owner: string; open: boolean; latest: string; blocked: boolean } | null>;
};

export async function currentAsk(access: AskAccess, focus: Focus, owner: string) {
  if (!owner || access.owner() !== owner) return null;
  const read = await access.knowledge.read(a => a.id === focus.ask);
  if (access.owner() !== owner || read.generation !== focus.generation || read.record.revision !== focus.revision) return null;
  const ask = read.record.asks.find(a => a.id === focus.ask);
  if (!ask || ask.state !== 'open' || ask.pending || read.provisional.includes(ask.id) || ask.sources.length !== 1
    || read.unavailable.subjects.includes(ask.subject) || read.record.directions.some(d => d.ask === ask.id)) return null;
  const source = ask.sources[0];
  if (read.staleSources.some(s => s.thread === source.thread) || read.record.asks.some(a => a.id !== ask.id && a.state !== 'resolved'
    && a.sources.some(s => s.thread === source.thread))) return null;
  const work = await access.work(source.thread);
  if (access.owner() !== owner || !work || work.owner !== owner || work.thread !== source.thread || work.open !== true
    || work.blocked !== false || work.latest !== source.message) return null;
  return ask;
}
