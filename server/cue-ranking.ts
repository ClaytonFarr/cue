import type { CueAsk, CueRecord, CueSubject } from './cue-store.ts';

export type DeckChoice = { project: string; name: string; mode: 'only' | 'first' };

export function deckRequest(text: string) {
  if (/^(?:show all asks|clear (?:filter|order))$/i.test(text)) return { mode: 'reset' } as const;
  const waiting = /^what( else)? (?:waits|is waiting) on ([^?\n]+?)\??$/i.exec(text);
  if (waiting) return { mode: 'waiting', name: waiting[2].trim(), others: !!waiting[1] } as const;
  const only = /^show (?:me )?(.+?)(?:['’]s)? asks$/i.exec(text);
  if (only) return { mode: 'only', name: only[1] } as const;
  const first = /^(?:do |put )(?:the )?(.+?)(?: ones| asks)? first$/i.exec(text);
  if (first) return { mode: 'first', name: first[1] } as const;
}

/** Session changes never alter the saved priorities or the ordering of peers. */
export function sessionDeck<T>(deck: T[], choice: DeckChoice | null, project: (item: T) => string, urgent: (item: T) => boolean) {
  if (!choice) return deck;
  const matches = (item: T) => project(item) === choice.project;
  if (choice.mode === 'only') return deck.filter(matches);
  return [...deck].sort((a, b) => Number(urgent(b)) - Number(urgent(a)) || Number(matches(b)) - Number(matches(a)));
}

/** No clock mutation is needed to recover parked work after a restart or absence. */
type RankingRecord = Pick<CueRecord, 'asks' | 'priorities' | 'directions'> & { subjects: (CueSubject | { id: string; unavailable: true })[] };
export function activePriorities(list: CueRecord['priorities'], now: number) {
  return list.filter(p => p.retiredAt === null && (p.expiresAt === null || p.expiresAt > now))
    .reverse().sort((a, b) => Number(b.origin === 'user') - Number(a.origin === 'user'));
}
export function cueOpenAsks(record: RankingRecord, now = Date.now(), pins: ReadonlySet<string> = new Set()): CueAsk[] {
  const priorities = activePriorities(record.priorities, now);
  const projects = new Map(record.subjects.map(s => [s.id, 'project' in s ? s.project?.id : null]));
  const preference = (a: CueAsk, b: CueAsk) => {
    // Newer user corrections precede older assumptions. Unmentioned projects tie, not outrank a named project.
    for (const p of priorities) {
      const ai = p.projects.indexOf(projects.get(a.subject) ?? ''), bi = p.projects.indexOf(projects.get(b.subject) ?? '');
      if (ai !== bi) return (ai < 0 ? p.projects.length : ai) - (bi < 0 ? p.projects.length : bi);
    }
    return 0;
  };
  const answered = new Set(record.directions.filter(d => !d.questionOnly).map(d => d.ask));
  const pinned = (a: CueAsk) => Number(pins.has(a.sources[0].thread));
  return record.asks.filter(a => !answered.has(a.id) && (a.state === 'open' || (a.state === 'parked' && a.returnAt !== null && a.returnAt <= now)))
    .sort((a, b) => Number(cuePressing(b, now)) - Number(cuePressing(a, now)) || preference(a, b) || pinned(b) - pinned(a) || a.openedAt - b.openedAt || a.id.localeCompare(b.id));
}
export const cuePressing = (ask: CueAsk, now = Date.now()) => Boolean(ask.blocking || (ask.pending?.sources ?? ask.sources).some(s => s.dialog || s.stop) || (ask.dueAt !== null && ask.dueAt <= now + 3 * 24 * 60 * 60 * 1000));
