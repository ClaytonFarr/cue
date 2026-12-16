type Reading = { question: string; summary: string };

/**
 * The options a question names, such as "D, A or C?", "Light or dark?" or "Next round: small agencies or solo
 * freelancers?": 2 to 4 short options joined by "or", else none. Without a lead-in ("Next round: ") each option is at
 * most two words, so a sentence such as "Ship it now or later?" is not split into answers; an option that reads as a
 * clause ("should I merge") means the question is not a list.
 */
const choices = (q: string) => {
  const m = q.trim().match(/^(?:([^:?]*):\s+)?([^:?]+)\?$/);
  if (!m || !/\sor\s/.test(m[2])) return [];
  const parts = [...new Map(m[2].split(/\s*,\s*(?:or\s+)?|\s+or\s+/).map(p => p.trim().replace(/[.!]$/, '')).filter(Boolean).map(p => [p.toLowerCase(), p] as const)).values()];
  const words = m[1] ? 4 : 2;
  if (parts.length < 2 || parts.length > 4 || parts.some(p => p.split(/\s+/).length > words || p.length > 28 || /^(not|neither|both|either)$/i.test(p)
    || /^(should|shall|do|does|did|can|could|would|will|is|are|was|were|want|who|what|which|where|when|why|how)\b/i.test(p))) return [];
  return parts;
};
/**
 * The answers an ask offers as buttons: the options its question names, else Yes and No when its last sentence is a
 * yes/no question (no "or", and no who/what/which/where/when/why/how anywhere in it), else none.
 */
export const answers = (q: string) => {
  const opts = choices(q);
  if (opts.length) return opts;
  const last = q.trim().split(/(?<=[.!?])\s+/).at(-1) ?? '';
  return last.endsWith('?') && !/\sor\s/i.test(last) && !/\b(who|whom|whose|what|which|where|when|why|how)\b/i.test(last) ? ['Yes', 'No'] : [];
};
/**
 * An ask's summary, read as the reading writes it (decided 2026-12-09): "Work recommends: name. why." (or "Puck
 * suggests:" when the report gives none), one "name: line" per option its question names, and "Note: …". Any other
 * line, such as a summary written before or without a model, shows as plain text.
 */
export type SumLine = { kind: 'rec'; by: 'work' | 'puck'; name: string; why: string } | { kind: 'opt' | 'note' | 'text'; name: string; text: string };
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const sumLines = (a: Reading): SumLine[] => {
  const opts = answers(a.question);
  return a.summary.split('\n').filter(Boolean).map((l): SumLine => {
    let m = /^(Work recommends|Puck suggests):\s*(.+)$/.exec(l);
    if (m) {
      // The name is one of the question's options when it is ("Node 24.1" before "Node 24"), else up to a full stop.
      // A name already stands out, so bold around it is dropped.
      const rest = m[2].replace(/^\*\*([^*]+)\*\*/, '$1'), by = m[1].startsWith('Work') ? 'work' as const : 'puck' as const;
      const o = [...opts].sort((x, y) => y.length - x.length).find(x => rest.toLowerCase().startsWith(`${x.toLowerCase()}.`) || same(rest, x));
      if (o) return { kind: 'rec', by, name: o, why: rest.slice(o.length + 1).trim() };
      const n = /^(.+?)\.(?:\s+(.*))?$/.exec(rest);
      return { kind: 'rec', by, name: (n?.[1] ?? rest).trim(), why: (n?.[2] ?? '').trim() };
    }
    if ((m = /^Note:\s*(.+)$/.exec(l))) return { kind: 'note', name: 'Note', text: m[1] };
    if ((m = /^(?:\*\*)?([^:*]{1,40})(?:\*\*)?:\s+(.+)$/.exec(l)) && opts.some(o => same(o, m![1]))) return { kind: 'opt', name: m[1].trim(), text: m[2] };
    return { kind: 'text', name: '', text: l };
  });
};
/** The option the ask recommends, as its question names it, else null. */
export const recommended = (a: Reading) => { const r = sumLines(a).find(l => l.kind === 'rec'); return r ? answers(a.question).find(o => same(o, r.name)) ?? null : null; };

export const screenOrder = (options: string[], pick: string | null) => pick ? [pick, ...options.filter(o => o !== pick)] : options;
