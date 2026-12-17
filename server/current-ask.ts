import timers from 'node:timers/promises';
import type { CueService } from './cue-service.ts';

/** Retry only a read, never the submission or the append that preceded it. */
export async function readAfterThrottle<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (!(error instanceof Error && 'ampCode' in error && error.ampCode === 'rate-limit-exceeded')) throw error;
    console.info('cue routing: history throttled, waiting 60s');
    await timers.setTimeout(60_000, undefined, { signal });
    signal.throwIfAborted();
    return read();
  }
}

export type Focus = { generation: string; revision: number; ask: string };

/** The helper verifies the account and destination. Sharing does not change who owns a thread. */
export type AskAccess = {
  owner: () => string;
  knowledge: Pick<CueService, 'read'> & Partial<Pick<CueService, 'revision'>>;
  work: (thread: string, hash: string) => Promise<{ thread: string; owner: string; open: boolean; latest: string; blocked: boolean; workerText?: string; title?: string } | null>;
};

export async function currentAsk(access: AskAccess, focus: Focus, owner: string, reserved?: string) {
  if (!owner || access.owner() !== owner) return null;
  const read = await access.knowledge.read(a => a.id === focus.ask);
  if (access.owner() !== owner || read.generation !== focus.generation || read.record.revision !== focus.revision) return null;
  const ask = read.record.asks.find(a => a.id === focus.ask);
  if (!ask || ask.state !== 'open' || ask.pending || read.provisional.includes(ask.id) || ask.sources.length !== 1
    || read.unavailable.subjects.includes(ask.subject) || read.record.directions.some(d => d.ask === ask.id && d.id !== reserved)) return null;
  const source = ask.sources[0];
  if (read.staleSources.some(s => s.thread === source.thread) || read.record.asks.some(a => a.id !== ask.id && a.state !== 'resolved'
    && a.sources.some(s => s.thread === source.thread))) return null;
  const work = await access.work(source.thread, source.hash);
  if (access.owner() !== owner || !work || work.owner !== owner || work.thread !== source.thread || work.open !== true
    || work.blocked !== false || work.latest !== source.message
    || (access.knowledge.revision && access.knowledge.revision() !== focus.revision)) return null;
  return { ...ask, workerText: work.workerText, workerTitle: work.title };
}
