import type { CueAsk, CueSavedReport } from './cue-store.ts';

export const dependentWords = (text: string) => /^(?:(?:ok|okay|yes)[, ]+)?(?:do that|use that idea|same as before)[.!]*$/i.test(text.trim());

// The worker sees the answer text alone. A competing question or a later
// revision makes the original labels unsafe even after the update is reviewed.
export function needsFullAnswer(ask: CueAsk, asks: CueAsk[]) {
  return !!ask.priorSources?.length || ask.sources.length > 1 || asks.some(a =>
    a.id !== ask.id && a.state !== 'resolved' && a.sources[0].thread === ask.sources[0].thread);
}

/** Two to four short choices, optionally after a lead-in. Don't split a clause like “Ship it now or later?”. */
export function answers(q: string) {
  const m = q.trim().match(/^(?:([^:?]*):\s+)?([^:?]+)\?$/);
  if (m && /\sor\s/.test(m[2])) {
    const parts = [...new Map(m[2].split(/\s*,\s*(?:or\s+)?|\s+or\s+/).map(p => p.trim().replace(/[.!]$/, '')).filter(Boolean).map(p => [p.toLowerCase(), p] as const)).values()];
    const words = m[1] ? 4 : 2;
    if (parts.length < 2 || parts.length > 4 || parts.some(p => p.split(/\s+/).length > words || p.length > 28 || /^(not|neither|both|either)$/i.test(p)
      || /^(should|shall|do|does|did|can|could|would|will|is|are|was|were|want|who|what|which|where|when|why|how)\b/i.test(p))) return [];
    return parts;
  }
  const last = q.trim().split(/(?<=[.!?])\s+/).at(-1) ?? '';
  return last.endsWith('?') && !/\sor\s/i.test(last) && !/\b(who|whom|whose|what|which|where|when|why|how)\b/i.test(last) ? ['Yes', 'No'] : [];
}

const normalized = (text: string) => text.trim().replace(/[?!.]+$/, '').trimEnd().replace(/\s+/g, ' ').toLowerCase();

export function shorthand(text: string) {
  const statement = normalized(text);
  return dependentWords(statement) || /^(?:(?:ok(?:ay)?|yes)[, ]+)?(?:do (?:it|this)|go ahead|same|that|this|it)$/i.test(statement);
}

export function ambiguousAnswer(ask: CueAsk, asks: CueAsk[], text: string, reports: CueSavedReport[] = []) {
  if (shorthand(text)) return true;
  if (!needsFullAnswer(ask, asks)) return false;
  const label = normalized(text);
  const named = (question: string) => answers(question).some(option => normalized(option) === label);
  if (/^(?:yes|no|ok(?:ay)?|sure|[a-z]|option [a-z0-9])$/.test(label) || named(ask.question)) return true;
  return !!ask.priorSources?.some(s => {
    const prior = reports.find(r => r.thread === s.thread && r.message === s.message && r.hash === s.hash);
    return prior?.text.split('\n').some(named);
  });
}
