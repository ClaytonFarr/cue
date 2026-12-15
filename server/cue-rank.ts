import type { CueAsk, CueRecord } from './cue-store.ts';

export const CUE_STOP_QUESTION = 'It stopped with an error. Retry it, or give it new direction?';
export const cuePressing = (ask: CueAsk, now = Date.now()) => Boolean(ask.blocking || ask.question === CUE_STOP_QUESTION || (ask.dueAt !== null && ask.dueAt <= now + 3 * 86400000));

type RankedRecord = Pick<CueRecord, 'asks' | 'priorities'> & { subjects: { id: string; project?: { id: string | null; name: string } | null }[] };
export function cueOpenAsks(record: RankedRecord, now = Date.now(), pinned = new Set<string>()): CueAsk[] {
  const active = record.priorities.filter(p => p.retiredAt === null && (p.expiresAt === null || p.expiresAt > now)).reverse();
  const priorities = [...active.filter(p => p.origin === 'user'), ...active.filter(p => p.origin === 'assumed')];
  const projects = new Map(record.subjects.map(s => [s.id, s.project]));
  const position = (a: CueAsk, p: CueRecord['priorities'][number]) => {
    const project = projects.get(a.subject);
    if (!project) return Infinity;
    const i = p.projects.length ? p.projects.indexOf(project.id ?? '')
      : p.text.search(new RegExp(`\\b${project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
    return i < 0 ? Infinity : i;
  };
  const preference = (a: CueAsk, b: CueAsk) => {
    for (const p of priorities) {
      const ai = position(a, p), bi = position(b, p);
      if (ai !== bi) return ai - bi;
    }
    return Number(pinned.has(b.sources[0]?.thread)) - Number(pinned.has(a.sources[0]?.thread));
  };
  return record.asks.filter(a => a.state === 'open' || (a.state === 'parked' && a.returnAt !== null && a.returnAt <= now))
    .sort((a, b) => Number(cuePressing(b, now)) - Number(cuePressing(a, now)) || preference(a, b) || a.openedAt - b.openedAt || a.id.localeCompare(b.id));
}
