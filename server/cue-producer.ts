import crypto from 'node:crypto';
import { cueSourceHash, cueSourceKey, type CueAsk, type CueRecord, type CueSource } from './cue-store.ts';
import type { CueService } from './cue-service.ts';

/**
 * Cue's ask producer (decided 2026-12-08: Amp's waiting flag first). Work that set Amp's "waiting on you" flag after
 * the person's last message is an ask, built from the flag and the reply itself with no model call. A finished reply
 * without the flag goes to a one-shot Puck reading, because the flag misses real asks and so does a question mark
 * (O 2026-12-08, the owner's account: 3 of 12 asks Puck had found ask for a decision in plain sentences, with no flag
 * and no closing question).
 * This module owns the prompt, the strict grounding of Puck's answer and the writes. It imports no account code: the
 * helper and the fixture preview supply the ports.
 */

/** One completed assistant message or a request-only dialog (message ''). `content` is the source revision. */
export type CueReport = { thread: string; title: string; project: { id: string | null; name: string } | null; message: string; content: unknown; text: string;
  /** Completion time and operation ID verified from this exact reply's parent in work history. */
  at?: number; replyTo?: string;
  /** Actual dialog request ID, or related work verified by the adapter (not the model). */
  dialog?: string; related?: string[];
  /** Amp's status text when the work set its waiting flag after the person's last message; null or absent otherwise. */
  asking?: string | null;
  /** The work's agent stopped with an error: an ask with no model, whatever its reply says (decided 2026-12-08). */
  stopped?: boolean;
  /** When it stopped; part of the source identity, so a later stop on the same reply is a new ask. */
  stoppedAt?: string | null;
  /** The prompt came from another thread. This proves neither delivery nor personal responsibility. */
  relay?: boolean };
/** The question of an ask raised because the work stopped with an error. */
export const CUE_STOP_QUESTION = 'It stopped with an error. Retry it, or give it new direction?';
export type CueProducerPorts = {
  /** Newest completed report per work thread, newest thread first, bounded. Excludes Puck conversations. */
  reports: () => Promise<CueReport[]>;
  /** Sends the prompt to a one-shot Puck reading and returns its complete reply text; called for every report except stops. */
  interpret: (prompt: string, job: 'ask' | 'answer') => Promise<string>;
  /** Last interpreted message:hash per thread. Legacy message-only cursors remain readable. */
  cursor: { read: () => Record<string, string>; write: (next: Record<string, string>) => void };
  /** Operation IDs of direction legs the work received; only those are shown to Puck. Absent: none are shown. */
  delivered?: () => Promise<Set<string>>;
};
export type CueProduced = { read: number; asks: { id: string; subject: string; revision: boolean }[]; skipped: { thread: string; reason: string }[] };

/**
 * Size, not count, bounds a reading (decided 2026-12-07: a count of 12 was arbitrary). One Puck call gets at most
 * CUE_READ_CHARS of report text, about 15k tokens: the prompt stays small and one failed reading loses little. Total
 * cost does not depend on it, because every new report except a stop is read either way, so a catch-up reads all of them in
 * as many consecutive calls as the budget needs. Puck gets at most CUE_REPORT_CHARS of each report: its opening
 * paragraph, clipped, because a report leads with its recommendation, then its end from a paragraph start, where it
 * states what it needs from the person (decided 2026-12-09; before, only the end).
 */
export const CUE_READ_CHARS = 60_000;
/**
 * The blocks of a report an ask may show as they are (decided 2026-12-09, Clayton's approval of richer asks): a code
 * block, an image, a table or a list of at least two items, each at most CUE_BLOCK_CHARS, at most 8 per report. The
 * reading only picks one by number, so what the ask shows is the report's own text, never written by a model.
 */
export const CUE_BLOCK_CHARS = 3_000;
export type CueBlock = { kind: 'code' | 'image' | 'table' | 'list'; text: string };
export function cueBlocks(whole: string): CueBlock[] {
  const lines = body(whole).split('\n'), out: CueBlock[] = [];
  const item = /^\s*(?:[-*+]|\d+[.)])\s+/, add = (kind: CueBlock['kind'], from: number, to: number) => {
    const text = lines.slice(from, to).join('\n').trimEnd();
    if (text.length <= CUE_BLOCK_CHARS) out.push({ kind, text });
  };
  for (let i = 0; i < lines.length && out.length < 8; ) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      let j = i + 1;
      while (j < lines.length && !/^\s*```\s*$/.test(lines[j])) j++;
      if (j < lines.length) { add('code', i, j + 1); i = j + 1; continue; }
      break;
    }
    if (/^\s*!\[[^\]]*\]\([^)]+\)\s*$/.test(l)) { add('image', i, i + 1); i++; continue; }
    if (/^\s*\|/.test(l)) {
      let j = i;
      while (j < lines.length && /^\s*\|/.test(lines[j])) j++;
      if (j - i >= 3) add('table', i, j);
      i = j; continue;
    }
    if (item.test(l)) {
      let j = i, n = 0;
      while (j < lines.length && (item.test(lines[j]) || (/^\s{2,}\S/.test(lines[j]) && j > i))) { if (item.test(lines[j])) n++; j++; }
      if (n >= 2) add('list', i, j);
      i = j; continue;
    }
    i++;
  }
  return out;
}
export const CUE_REPORT_CHARS = 4_000;
const fit = (whole: string) => {
  // Suggested replies are the agent's guesses at the person's answer, not a question; they only use up the budget, and
  // so do link and image addresses: an image keeps its description, a link its text.
  const text = body(whole).replace(/!\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '[image: $1]').replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1');
  if (text.length <= CUE_REPORT_CHARS) return text;
  // The opening paragraph too, because a report leads with its recommendation (decided 2026-12-09), then the end.
  const opening = clip(paragraphs(text)[0] ?? '', CUE_REPORT_CHARS / 5);
  const room = CUE_REPORT_CHARS - opening.length;
  const tail = text.slice(text.length - room), cut = tail.indexOf('\n\n');
  return `${opening}\n[middle omitted]\n${cut >= 0 && cut < room / 2 ? tail.slice(cut + 2) : tail}`;
};
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

/** The reply without its suggested-replies block, which Amp shows as buttons rather than as text. */
const body = (text: string) => text.replace(/<suggested-replies>[\s\S]*?(<\/suggested-replies>|$)/g, '').trim();
const paragraphs = (text: string) => body(text).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
/** Markdown to plain words: links keep their text; headings, emphasis and code marks go. */
const plain = (p: string) => p.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^#+\s*/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
/**
 * The question a reply ends with: the last sentence of its last paragraph, when that ends in "?". Lines wrapped within
 * the paragraph are joined; quote marks go. A paragraph that ends in a list item of a longer list is not one question
 * ("Want me to:\n- push it, or\n- open a PR?"), so the caller falls back to Amp's status text.
 */
export function cueClosingQuestion(text: string): string | null {
  const lines = paragraphs(text).at(-1)?.split('\n').map(l => l.trim().replace(/^>\s*/, '')).filter(Boolean) ?? [];
  const item = /^(?:[-*+]|\d+[.)])\s+/;
  if (!lines.length || (lines.length > 1 && item.test(lines.at(-1)!))) return null;
  let start = lines.length - 1;
  while (start > 0 && !item.test(lines[start - 1])) start--;
  const line = lines.slice(start).join(' ').replace(item, '');
  if (!/\?[\s*_`"”')\]]*$/.test(line)) return null;
  const q = plain(line).replace(/[*_"”')\]\s]+$/, '');
  const last = q.split(/(?<=[.!?])\s+(?=[A-Z])/).at(-1)!.trim();
  // "One question: Should I merge?" keeps the question; "Next lead: Harbor or Ostrander?" keeps its lead-in, whose
  // choices would otherwise lose what they choose between (2026-12-11).
  const m = /^.*:\s+((?:should|shall|do|does|did|can|could|would|will|is|are|was|were|want|may|who|what|which|where|when|why|how)\b.*)$/i.exec(last);
  return m && /^[A-Z]/.test(m[1]) ? m[1] : last;
}
const clip = (t: string, max: number) => t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;

/** An ask from Amp's flag and the reply, with no model: the reply's closing question (else the status) and its opening. */
export function cueFlaggedAsk(report: CueReport, status: string): Proposal {
  const subject = clip(report.title.trim() || 'Untitled', 80);
  if (report.dialog) {
    const detail = report.text.trim() === status.trim() ? '' : report.text.trim();
    const summary = ['Answer in the original chat.', detail].filter(Boolean).join('\n');
    return { report, subject, question: clip(status.trim(), 400), summary: clip(summary, 2000), blocking: null, dueAt: null };
  }
  if (report.stopped) return { report, subject, question: CUE_STOP_QUESTION, summary: clip(status.trim(), 2000), blocking: null, dueAt: null };
  const closing = cueClosingQuestion(report.text);
  const question = clip(closing && closing.length <= 400 ? closing : status.trim(), 400);
  const summary = clip(plain(paragraphs(report.text)[0] ?? '') || question, 2000);
  return { report, subject, question, summary, blocking: null, dueAt: null };
}
type Proposal = { report: CueReport; subject: string; question: string; summary: string; blocking: string | null; dueAt: number | null; show?: string | null };

/**
 * How an ask is written (decided 2026-12-09, Clayton's review of the "D, A or C?" ask): it stands alone, leads with the
 * recommendation and its reason, names and explains each option in one line with its main tradeoff, scans, and reads
 * well aloud, because Talk reads asks. It never points at text Cue does not show ("below", "option D"). The summary is
 * plain lines, one idea each; the ask page keeps the line breaks.
 */
export function cueProducerPrompt(reports: CueReport[], record: Pick<CueRecord, 'asks'> & Partial<Pick<CueRecord, 'directions'>>, delivered: Set<string> = new Set()) {
  const open = (thread: string) => record.asks.filter(a => a.state !== 'resolved' && !evidence(a).some(s => s.dialog) && a.sources.some(s => s.thread === thread));
  const list = reports.map((r, i) => {
    const prior = open(r.thread);
    // The last direction this work was sent, so a reply that still needs me after it is an ask again, not "unchanged".
    const sent = (record.directions ?? []).flatMap(d => d.legs).filter(l => l.destination === r.thread && delivered.has(l.operation)).at(-1);
    const flag = r.asking?.trim();
    return [`<report n="${i + 1}" project="${r.project?.name ?? 'none'}" thread="${r.title.replace(/"/g, "'")}"${flag ? ` waiting-on-me="${flag.replace(/"/g, "'")}"` : ''}${r.relay && !flag ? ' replying-to="another thread"' : ''}>`,
      fit(r.text),
      ...(() => { const b = cueBlocks(r.text); return b.length ? [`<blocks>\n${b.map((x, k) => `<block n="${k + 1}" kind="${x.kind}">${clip(x.text.split('\n').find(l => l.trim() && !/^\s*```/.test(l))?.trim() ?? '', 80)}</block>`).join('\n')}\n</blocks>`] : []; })(),
      ...prior.map(a => `<already-open-ask>${a.question}</already-open-ask>`),
      prior.length && sent ? `<my-direction-to-it>${sent.text}</my-direction-to-it>` : '',
      '</report>'].filter(Boolean).join('\n');
  }).join('\n\n');
  return `Cue ask reading. Do not run tools, change anything, or message any thread. Reply with JSON only.

Each report is the newest completed message from one of my work threads. For each report, decide whether it asks ME a question or needs a decision from me right now. Only count a question the report states or plainly requires; never invent one. Progress, completed work and questions the agent will answer itself are not asks. A report marked replying-to="another thread" answers that thread, which acts on it: count it only when it turns to me itself, by name or as \"you\", and asks me something or says it waits on me; a recommendation or finding for that thread, even one about my preferences, is not an ask. A report marked waiting-on-me waits on me: always give its ask, even when an already-open ask is shown and the report leaves it unchanged. Otherwise, if an already-open ask is shown and the report changes it, give the updated ask; if the report leaves it unchanged, give nothing for that report. If my direction to it is also shown, the report may answer that direction: when the report still needs a decision from me after it, even the same question again, give the ask.

Write each ask the way you would say it aloud to a colleague who has not read the report: short, plain, only what I need to decide.
- question: one short question that makes sense without the report. When I choose between options, end with them as \"…: name, name or name?\", the part before the colon not itself a question and the choices named once (\"Northwind contract role: drop it or keep it?\", not \"Should we drop the role or keep it?: drop it or keep it?\"). Put the recommended option first, then the rest in a sensible order. Name each option by what it is, in 1 to 3 words and at most 28 characters, and use each name exactly as written in the question everywhere in the summary. Keep the report's letters or numbers only when they run in order with none skipped; leave out options the report itself rules out.
- summary: at most 5 lines separated by \\n, each under 20 words.
  First line, when the report recommends an option: \"Work recommends: <name>. <why, in a few words>.\" When it recommends none but its own facts make one clearly better: \"Puck suggests: <name>. <why>.\" Otherwise the one fact the decision turns on.
  Then, for a choice, one line per option in the question's order: \"<name>: <what it means for me>; <its main cost or risk>.\"
  Then, only if it changes the decision, one line: \"Note: <what>.\"
  In a line, wrap at most one phrase in **…**: the fact or cost the choice turns on. Not an option's name, which already stands out; most lines need none.
  When I approve or choose something, the summary says what it is: one line per thing to approve, in its own words, so I can decide without opening the work. Never describe the report or its messages (\"the thread is waiting\", \"this report only says…\").
  Use the report's numbers. Never write \"below\", \"above\", \"as shown\" or anything I cannot see here. No other Markdown, no list marks, no file paths, links or code unless the decision is about them; spell out symbols so it reads well aloud.
- show: the n of one of the report's <blocks> to show beside the ask exactly as written, when seeing it helps me decide: the command to run, the code to review, the items I approve, the table of options, or the picture of a design. null when none would; most asks need none. Never repeat a block in the summary.
- blocking: the work that has stopped and cannot go on until I answer, in a few words. null when the work is not stopped, or when it would only restate the decision.

Reply exactly in this shape. Give a separate entry for each distinct decision, repeating the report number as needed. A question about a different artifact is a new decision even if its wording matches an open one. Keep the exact question of a matching open decision unless clarifying a waiting flag.
{"asks":[{"report":1,"subject":"2-5 word topic","question":"the decision, as one short question","summary":"line 1\\nline 2","show":null,"blocking":"the stopped work, or null","dueAt":"YYYY-MM-DD only if the report states that date, else null"}]}

${list}`;
}

const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;

/**
 * A question never reads "…?: a or b?" (2026-12-09). When the part before the list already offers a choice ("drop it or
 * keep it?"), the list repeats it and goes, at the cost of its answer buttons; otherwise only the stray "?" goes. The prompt
 * asks for "Northwind contract role: drop it or keep it?", so this only cleans up a reading that ignored it.
 */
export function cueQuestion<T extends string | null>(q: T): T {
  if (q === null) return q;
  const m = /^(.+?)\?\s*:\s+(.+)$/s.exec(q);
  return (!m ? q : /\sor\s/i.test(m[1]) ? `${m[1]}?` : `${m[1]}: ${m[2]}`) as T;
}

/** One report can ask several distinct questions, but never repeat the same one. */
export function cueParseInterpretation(reply: string, reports: CueReport[]): Proposal[] {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
  let value: any;
  try { value = JSON.parse(reply.slice(start, end + 1)); } catch { return fail(502, "Puck's reading was not valid JSON; nothing was saved"); }
  if (!value || typeof value !== 'object' || !Array.isArray(value.asks)) fail(502, "Puck's reading had no asks list; nothing was saved");
  const seen = new Set<string>();
  return (value.asks as any[]).map(a => {
    const keys = ['report', 'subject', 'question', 'summary', 'show', 'blocking', 'dueAt'];
    if (!a || typeof a !== 'object' || Object.keys(a).some(k => !keys.includes(k))) return fail(502, "Puck's reading had an unexpected field; nothing was saved");
    const n = a.report;
    if (!Number.isInteger(n) || n < 1 || n > reports.length) return fail(502, "Puck's reading named a report it was not given; nothing was saved");
    const report = reports[n - 1];
    // Lines, one idea each: list marks and blank lines a model adds anyway go.
    const lines = typeof a.summary === 'string' ? a.summary.split('\n').map((l: string) => l.trim().replace(/^(?:[-*\u2022]|\d+[.)])\s+/, '')).filter(Boolean).join('\n') : a.summary;
    // At most 6 lines, clipped rather than refused: a long summary must not fail the whole reading.
    const subject = str(a.subject, 80), question = cueQuestion(str(a.question, 400)), summary = str(typeof lines === 'string' ? clip(lines.split('\n').slice(0, 6).join('\n'), 2000) : lines, 2000);
    const blocking = a.blocking === null || a.blocking === undefined ? null : str(a.blocking, 200);
    if (!subject || !question || !summary || (a.blocking != null && !blocking)) return fail(502, "Puck's reading left out a subject, question or summary; nothing was saved");
    const key = `${n}:${question.toLowerCase()}`;
    if (seen.has(key)) fail(502, 'The same question was repeated');
    seen.add(key);
    // A due date counts only when the report states that exact date; age or guesses never make an ask pressing.
    let dueAt: number | null = null;
    if (a.dueAt != null) {
      if (typeof a.dueAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.dueAt) || !report.text.includes(a.dueAt)) dueAt = null;
      else dueAt = Date.parse(`${a.dueAt}T23:59:59Z`) || null;
    }
    // A block that does not exist shows nothing rather than failing the reading.
    const show = Number.isInteger(a.show) ? cueBlocks(report.text)[a.show - 1]?.text ?? null : null;
    return { report, subject, question, summary, blocking, dueAt, show };
  });
}

type Reading = Omit<CueReport, 'content'> & { hash: string };
const prepare = ({ content, ...r }: CueReport): Reading => ({ ...r, hash: cueSourceHash(JSON.stringify(content)) });
const refOf = (r: Reading): CueSource => ({ thread: r.thread, message: r.message, hash: r.hash,
  ...(r.dialog ? { dialog: r.dialog } : {}), ...(r.stopped ? { stop: r.stoppedAt || r.message } : {}) });
const evidence = (a: CueAsk) => a.pending?.sources ?? a.sources;
const same = (a: CueSource, b: CueSource) => cueSourceKey(a) === cueSourceKey(b);
const unique = (asks: CueAsk[]) => asks.length === 1 ? asks[0] : undefined;

/** Never infer a relationship from subject, order, or thread alone. A parent must be known to the adapter. */
async function writeChoice(service: CueService, p: Proposal, r: Reading, result: CueProduced, provisional: boolean, single = false, target?: string) {
  let read = await service.read();
  const source = refOf(r), linked = (a: CueAsk) => evidence(a).some(s => same(s, source));
  const matches = (a: CueAsk) => (a.pending ?? a).question.trim().toLowerCase() === p.question.toLowerCase();
  const open = read.record.asks.filter(a => a.state !== 'resolved');
  // A repeated question on a new message can refer to a different artifact. Only a live dialog or
  // an adapter-confirmed link to other work can extend a choice across distinct source IDs.
  const request = r.dialog ? unique(open.filter(a => evidence(a).some(s => s.thread === r.thread && s.dialog === r.dialog))) : undefined;
  const related = open.filter(a => !(r.dialog && evidence(a).some(s => s.dialog)) &&
    evidence(a).some(s => s.thread === r.thread ? Boolean(r.dialog || s.dialog) : r.related?.includes(s.thread)));
  const exact = unique(related.filter(a => matches(a) && !r.stopped && !a.sources[0].stop &&
    !read.record.directions.some(d => d.ask === a.id && !d.questionOnly)));
  const fallback = !provisional && single && r.asking ? unique(open.filter(a => a.provisional && linked(a))) : undefined;
  const existing = target ? open.find(a => a.id === target) : request ?? unique(open.filter(a => linked(a) && matches(a))) ?? fallback ?? exact;
  if (target && !existing) return;
  if (provisional && read.record.asks.some(a => linked(a) && (matches(a) || a.provisional))) return;
  if (!provisional && single && r.asking && read.record.asks.some(a => a.state === 'resolved' && a.provisional && linked(a))) return;
  if (!existing && read.record.asks.some(a => linked(a) && matches(a))) return;
  if (existing && linked(existing) && (provisional || !existing.provisional || existing.pending)) return;
  const id = existing?.id ?? `a-${crypto.randomUUID()}`;
  const subject = existing?.subject ?? `s-${id}`;
  if (!existing) read = await service.change(read.generation, read.record.revision, { kind: 'subject', subject: { id: subject, title: p.subject, project: r.project } });
  const sources = existing ? [...evidence(existing)] : [];
  const i = sources.findIndex(s => s.thread === source.thread && s.message === source.message && s.dialog === source.dialog && s.stop === source.stop);
  if (i < 0) sources.push(source); else sources[i] = source;
  const keep = existing && (target || r.dialog || evidence(existing).some(s => s.dialog) || existing.sources[0].thread !== r.thread);
  const base = keep ? existing.pending ?? existing : p;
  // A report can contain several decisions. Match an edited closing question to
  // its own saved version, never to a sibling just because the message ID matches.
  const lead = base.question.match(/^[^:?]+: /)?.[0];
  const prior = target && i === 0 && existing && read.record.reports?.find(report => same(report, evidence(existing)[0]));
  const revised = target && i === 0 && p.question === cueClosingQuestion(r.text) && !r.text.includes(base.question) && (
    (prior && cueClosingQuestion(prior.text) === base.question && prior.text.trimEnd().endsWith(base.question) &&
      r.text.trimEnd() === prior.text.trimEnd().slice(0, -base.question.length) + p.question) ||
    (lead && p.question.startsWith(lead) && open.filter(a => evidence(a).some(s => s.thread === r.thread && s.message === r.message)).length === 1));
  const summary = target ? clip(r.text, 16000) : request ? `The dialog changed: ${p.question}\n${p.summary}` :
    r.dialog && existing && r.text !== r.asking ? clip(`${base.summary}\n${p.summary}`, 16000) : base.summary;
  await service.change(read.generation, read.record.revision, { kind: 'ask', id, subject, provisional, content: {
    question: revised ? p.question : existing?.touched ? existing.question : base.question, summary, blocking: base.blocking, dueAt: base.dueAt, sources, ...(!target && base.show ? { show: base.show } : {}),
  } });
  if (!result.asks.some(a => a.id === id)) result.asks.push({ id, subject, revision: Boolean(existing) });
}

/** Save full evidence before a model call, independently of attribution and delivery. */
async function discover(service: CueService, r: Reading, result: CueProduced, personal = !r.relay) {
  const read = await service.read();
  const direction = r.replyTo && personal && r.at !== undefined ? read.record.directions.find(d => d.createdAt < r.at! && d.legs.some(l => l.operation === r.replyTo && l.destination === r.thread)) : undefined;
  const { thread, message, hash } = r;
  if ((!r.stopped || !personal) && !r.dialog && r.text.trim()) {
    const report = { thread, message, hash, title: clip(r.title.trim() || 'Untitled', 300), text: r.text, at: r.at ?? Date.now(), seen: false, ...(direction && { ask: direction.ask }) };
    const saved = read.record.reports?.find(s => same(s, report));
    if (!saved || (direction && !saved.ask)) await service.change(read.generation, read.record.revision, { kind: 'report', report });
    if (!personal) return;
    // An answer to one part of a report advances the worker's conversation
    // for the other parts too. Review that reply without crediting it to them.
    const answered = direction && read.record.asks.find(a => a.id === direction.ask);
    const affected = read.record.asks.filter(a => a.state !== 'resolved' && (direction?.questionOnly && a.id === direction.ask ||
      (answered && a.id !== answered.id && a.sources[0].thread === thread && same(a.sources[0], answered.sources[0]) &&
        !evidence(a).some(s => same(s, r))) ||
      evidence(a).some(s => s.thread === thread && s.message === message && !s.dialog && !s.stop && s.hash !== hash)));
    for (const a of affected) await writeChoice(service, cueFlaggedAsk({ ...r, content: null }, r.text), r, result, false, false, a.id);
  }
  if (personal && (r.asking?.trim() || r.stopped || r.dialog)) await writeChoice(service, cueFlaggedAsk({ ...r, content: null }, r.asking?.trim() || r.text || 'Open the work to review.'), r, result, true);
}

async function interpret(service: CueService, ports: Pick<CueProducerPorts, 'interpret' | 'delivered'>, batch: Reading[], result: CueProduced) {
  if (!batch.length) return;
  const reports = batch.map(r => ({ ...r, content: null }));
  const first = await service.read();
  const prompt = cueProducerPrompt(reports, first.record, await ports.delivered?.() ?? new Set());
  const proposals = cueParseInterpretation(await ports.interpret(prompt, 'ask'), reports);
  for (const p of proposals) {
    const r = batch[reports.findIndex(x => x === p.report)];
    await writeChoice(service, p, r, result, false, proposals.filter(x => x.report === p.report).length === 1);
  }
}

const cursorFor = (r: Reading) => `${r.message}:${r.hash}`;
export async function cueProduce(service: CueService, ports: CueProducerPorts): Promise<CueProduced> {
  const cursor = ports.cursor.read();
  const reports = (await ports.reports()).map(prepare).filter(r => r.stopped || r.dialog || (cursor[r.thread] !== r.message && cursor[r.thread] !== cursorFor(r)));
  const result: CueProduced = { read: reports.length, asks: [], skipped: [] };
  const batch: Reading[] = [];
  for (const r of reports) {
    try { await discover(service, r, result); }
    catch (e: any) {
      if (e.status !== 409 && e.status !== 404) throw e;
      result.skipped.push({ thread: r.thread, reason: e.message });
      continue;
    }
    if (!r.relay && !r.stopped && !r.dialog && r.text.trim()) batch.push(r);
  }
  await interpret(service, ports, batch, result);
  for (const r of batch) cursor[r.thread] = cursorFor(r);
  if (batch.length) ports.cursor.write(cursor);
  return result;
}

/**
 * What Amp says about an ask's work now. `gone`: archived, deleted or no longer the person's. `answeredAt`: the
 * person's last message to it (Amp's `lastUserMessageAt`; a Cue direction counts too), null when unknown. `latest`: the
 * newest reply the work finished, while it is idle (`meta.lastKnownAgentState`), else null.
 */
export type CueWorkNow = { gone: boolean; answeredAt: string | null; latest: { message: string; at: string } | null; closedDialogs?: string[] };
const CLOCK_SLACK_MS = 60_000;
/** A last-user timestamp is not proof. Match only a persisted reply to the exact received operation. */
export function cueStale(record: Pick<CueRecord, 'asks' | 'directions' | 'reports'>, now: Map<string, CueWorkNow>, legsInFlight: Set<string> = new Set(), received = new Set<string>(), links: Record<string, string> = {}, inactive = new Set<string>()) {
  const out: { id: string; thread: string; outcome: string; reread: boolean }[] = [];
  for (const a of record.asks) {
    if (a.state === 'resolved') continue;
    const thread = a.sources[0].thread, w = now.get(thread);
    if (w?.gone) { out.push({ id: a.id, thread, outcome: 'Settled: its work was archived or is no longer available.', reread: false }); continue; }
    const dialog = evidence(a).filter(s => s.dialog).at(-1);
    if (dialog) {
      if (now.get(dialog.thread)?.closedDialogs?.includes(dialog.dialog!)) out.push({ id: a.id, thread, outcome: 'Settled: the dialog closed.', reread: false });
      continue;
    }
    // A stop ask settles once the work finishes a new reply after it, however it was restarted; that reply is read afresh.
    if (a.question === CUE_STOP_QUESTION && w?.latest && w.latest.message !== a.sources[0].message && Date.parse(w.latest.at) > (Date.parse(a.sources[0].stop ?? '') || a.openedAt)) {
      out.push({ id: a.id, thread, outcome: 'Settled: it ran again.', reread: true }); continue;
    }
    // Only a confirmed cancellation or Not Sent can remove a correction from consideration.
    const d = record.directions.filter(d => d.ask === a.id && d.legs.some(l => l.destination === thread && !inactive.has(l.operation))).at(-1);
    if (!d || d.questionOnly || d.legs.some(l => !inactive.has(l.operation) && legsInFlight.has(l.operation))) continue;
    const leg = d.legs.find(l => l.destination === thread);
    if (leg && received.has(leg.operation) && record.reports?.some(r => r.ask === a.id && r.thread === thread && r.at > d.createdAt && links[cueSourceKey(r)] === leg.operation)) {
      out.push({ id: a.id, thread, outcome: 'Settled: the work replied to your direction.', reread: false });
    }
  }
  return out;
}

/** Settles stale asks; returns the threads whose newest reply catch-up should read afresh. */
export async function cueSettle(service: CueService, now: Map<string, CueWorkNow>, legsInFlight?: Set<string>, onReread?: (thread: string) => void, received?: Set<string>, links?: Record<string, string>, inactive?: Set<string>) {
  const again: string[] = [];
  let read = await service.read();
  for (const s of cueStale(read.record, now, legsInFlight, received, links, inactive)) {
    try { read = await service.change(read.generation, read.record.revision, { kind: 'settle', id: s.id, outcome: s.outcome }); }
    catch (e: any) { if (e.status !== 409 && e.status !== 404) throw e; continue; }
    if (s.reread) { again.push(s.thread); onReread?.(s.thread); }
  }
  return again;
}

/**
 * Something the person wrote themselves, in any of their threads: work, Spaces and Puck chats, archived ones too. Never
 * an agent's relay (a message another thread sent) and never Cue's own readings. `at`: Amp's `meta.sentAt`.
 */
export type CueSaid = { thread: string; title: string; message: string; at: number; text: string };
/**
 * One answer check gets at most CUE_SAID_CHARS of the person's words, each message clipped to CUE_SAID_ONE; more words
 * go to consecutive Puck calls in the same check, like readings. The first check looks back at most CUE_HEARD_DAYS, then each check reads only
 * words it has not read, so its cost follows what the person writes (O 2026-12-09: about 110k characters of his own
 * words in a busy day, most in one Space).
 */
export const CUE_SAID_CHARS = 40_000;
export const CUE_SAID_ONE = 1_500;
export const CUE_HEARD_DAYS = 3;
/** An open ask, its subject's title and when its question was asked. */
type Heard = { ask: CueRecord['asks'][number]; title: string; at: number };
/** Words only, for grounding: case, quote marks, Markdown emphasis and punctuation do not count. */
const words = (t: string) => ` ${t.toLowerCase().replace(/[\u2018\u2019`]/g, "'").replace(/\*\*|__/g, '').replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/'/g, '').trim()} `;
/**
 * The quote is the person's own words in that message, whole words only. A short quote ("no", "yes, do it") proves
 * nothing inside a longer message, so it counts only when it is nearly the whole message.
 */
const grounded = (quote: string, text: string) => {
  const q = words(quote), t = words(text);
  if (q.trim().length < 2 || !t.includes(q)) return false;
  return q.trim().split(' ').length >= 3 && q.trim().length >= 12 || t.trim().length <= q.trim().length + 12;
};

/** One answer check: the asks, then what the person said, oldest first, numbered as given. */
export function cueHeardPrompt(asks: Heard[], said: CueSaid[]) {
  const attr = (t: string) => t.replace(/"/g, "'");
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + 'Z';
  return `Cue answer check. Do not run tools, change anything, or message any thread. Reply with JSON only.

Each ask is a question one of my work threads asked me. Each said is something I wrote myself, in any thread, often a different one. For each ask, decide whether a said written after that ask already answers or decides it, or says it is no longer needed: I chose an option, said yes or no, declined, said to drop it, or said I already did what it asks (\"I ran it and it worked\"). Count only my own clear words about that same question; a passing mention, a question back, a plan to decide later or words about another question are not an answer. Names may be misspelled, because I often dictate. When unsure, leave the ask out.

Reply exactly in this shape, with at most one entry per ask:
{"answered":[{"ask":1,"said":2,"quote":"my words that answer it, copied exactly from that said, misspellings included"}]}

${asks.map((h, i) => `<ask n="${i + 1}" about="${attr(h.title)}" asked="${iso(h.at)}">\n${h.ask.question}\n${h.ask.summary}\n</ask>`).join('\n\n')}

${said.map((s, i) => `<said n="${i + 1}" thread="${attr(s.title)}" at="${iso(s.at)}">\n${clip(s.text.trim(), CUE_SAID_ONE)}\n</said>`).join('\n\n')}`;
}

/**
 * Grounded, never repaired: an entry counts only when it names a given ask and said, the said came after that ask's
 * question, and its quote is the person's own words in that said. Anything else is dropped, so a doubtful entry leaves
 * the ask open rather than settling it.
 */
export function cueParseHeard(reply: string, asks: Heard[], said: CueSaid[]) {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
  let value: any;
  try { value = JSON.parse(reply.slice(start, end + 1)); } catch { return fail(502, "Puck's answer check was not valid JSON; nothing was settled"); }
  if (!value || typeof value !== 'object' || !Array.isArray(value.answered)) fail(502, "Puck's answer check had no answered list; nothing was settled");
  const out: { ask: Heard['ask']; said: CueSaid; quote: string }[] = [];
  for (const e of value.answered as any[]) {
    const h = Number.isInteger(e?.ask) ? asks[e.ask - 1] : undefined, s = Number.isInteger(e?.said) ? said[e.said - 1] : undefined;
    const quote = typeof e?.quote === 'string' ? e.quote.trim().replace(/^["\u201c]+|["\u201d]+$/g, '').trim() : '';
    if (!h || !s || e.ask < 1 || e.said < 1 || !(s.at > h.at) || quote.length > 400 || !grounded(quote, s.text) || /\?|\b(maybe|perhaps|wondering|not sure|might)\b/i.test(s.text)) continue;
    if (out.some(o => o.ask.id === h.ask.id)) continue;
    out.push({ ask: h.ask, said: s, quote });
  }
  return out;
}

/**
 * Asks the person answered somewhere else (decided 2026-12-09). Work often never hears the answer: the person tells
 * Puck or a Space, which records it elsewhere, so its question stays open in Cue (O 2026-12-09: a contract-role ask,
 * declined in a Puck chat on Dec 8 and still open on Dec 9). One Puck reading compares the open asks with what the
 * person wrote since each was asked, in any thread, and settles those it answers, quoting the words. It runs only when
 * an ask is new to it, or when the person wrote something new and the gap has passed, so a quiet day costs nothing.
 */
/**
 * at: the last check. checked: for each ask, the newest words it was checked against (absent: never checked).
 * failed: checks that failed in a row; each one doubles the wait, up to 16 gaps, as readings do.
 */
export type CueHeardState = { at: number; checked: Record<string, number>; failed?: number };
export async function cueHeard(service: CueService, ports: { said: (since: number) => Promise<CueSaid[]>; interpret: CueProducerPorts['interpret'] },
  state: CueHeardState | undefined, now: number, gapMs: number, askedAt: (a: CueRecord['asks'][number]) => number,
  /** False when an ask's question could not be dated from its reply: it is checked but not marked, so a later look can. */
  dated: (a: CueRecord['asks'][number]) => boolean = () => true): Promise<CueHeardState | undefined> {
  const { record } = await service.read();
  // An ask with a Cue direction waits for its work's reply (cueStale), so its receipts and Send a Correction stay.
  const open = record.asks.filter(a => a.state !== 'resolved' && !a.pending && !evidence(a).some(s => s.dialog) && !record.directions.some(d => d.ask === a.id));
  if (!open.length) return { at: now, checked: {} };
  const prior: CueHeardState = state?.checked ? state : { at: 0, checked: {} };
  // An ask the look could not date waits for the gap like the rest, so the hour it waits costs at most one check per gap.
  const fresh = open.some(a => prior.checked[a.id] === undefined && dated(a));
  // A new ask is checked at once, unless the last check failed: then it waits for the gap like the rest.
  if (now - prior.at < gapMs * 2 ** Math.min(prior.failed ?? 0, 4) && !(fresh && !prior.failed)) return state;
  const asks = open.map(ask => {
    const subject = record.subjects.find(s => s.id === ask.subject);
    return { ask, title: subject && 'title' in subject ? subject.title : '', at: askedAt(ask) };
  });
  // Each ask needs only words newer than it was checked against; a minute more covers a device clock behind.
  const seen = (h: Heard) => prior.checked[h.ask.id] ?? -Infinity;
  const from = (h: Heard) => Math.max(h.at, seen(h) - CLOCK_SLACK_MS, now - CUE_HEARD_DAYS * 86_400_000);
  const since = Math.min(...asks.map(from));
  try {
    const said = (await ports.said(since)).filter(s => s.at > since && s.text.trim() && !/^Cue (ask reading|answer check)\./.test(s.text) &&
      !record.directions.some(d => d.legs.some(l => l.destination === s.thread && l.text?.trim() === s.text.trim()))).sort((a, b) => a.at - b.at);
    const newest = Math.max(-Infinity, ...said.map(s => s.at));
    const checked = { ...prior.checked };
    for (const h of asks) checked[h.ask.id] = Math.max(seen(h), newest, h.at);
    // Only asks with words they have not been checked against go to Puck.
    const due = asks.filter(h => said.some(s => s.at > Math.max(h.at, seen(h))));
    const settled = new Set<string>();
    for (let i = 0; i < said.length;) {
      const part: CueSaid[] = [];
      for (let size = 0; i < said.length && (!part.length || size + Math.min(said[i].text.length, CUE_SAID_ONE) <= CUE_SAID_CHARS); i++) {
        part.push(said[i]); size += Math.min(said[i].text.length, CUE_SAID_ONE);
      }
      const these = due.filter(h => !settled.has(h.ask.id) && part.some(s => s.at > from(h)));
      if (!these.length) continue;
      for (const m of cueParseHeard(await ports.interpret(cueHeardPrompt(these, part), 'answer'), these, part)) {
        const read = await service.read();
        if (read.record.directions.some(d => d.ask === m.ask.id) || JSON.stringify(read.record.asks.find(a => a.id === m.ask.id)) !== JSON.stringify(m.ask)) { delete checked[m.ask.id]; continue; }
        const outcome = `Settled: you answered it in ${m.said.title}: "${clip(m.quote, 200)}"`;
        try { await service.change(read.generation, read.record.revision, { kind: 'settle', id: m.ask.id, outcome }); settled.add(m.ask.id); }
        catch (e: any) {
          if (e.status !== 409 && e.status !== 404) throw e;
          // Changed meanwhile: checked again next time, not marked as checked.
          if (prior.checked[m.ask.id] === undefined) delete checked[m.ask.id]; else checked[m.ask.id] = prior.checked[m.ask.id];
        }
      }
    }
    for (const id of Object.keys(checked)) if (!open.some(a => a.id === id) || (prior.checked[id] === undefined && !dated(open.find(a => a.id === id)!))) delete checked[id];
    return { at: now, checked };
  } catch (e: any) {
    // Asks it settled stay settled; the rest is read again after the gap.
    console.error(`cue answer check failed: ${e.message}`);
    return { ...prior, at: now, failed: (prior.failed ?? 0) + 1 };
  }
}

/**
 * Automatic, economical catch-up (decided 2026-12-07). A cheap check with no Puck call compares each work thread's
 * finished-turn signal with the one saved last time; only threads that finished something new are read, newest first,
 * all in one catch-up, split into consecutive Puck calls of at most CUE_READ_CHARS. A catch-up starts at most once per
 * gap, so work that finishes close together is read together. The first check reads only the last CUE_FIRST_DAYS
 * (the return-after-absence case) and marks older threads as seen without reading them; their threads stay in Work.
 */
export type CueWork = { thread: string; title: string; project: { id: string | null; name: string } | null; signal: string; updatedAt: string;
  dialog?: string; related?: string[];
  /** Amp's status text when the work set its waiting flag after the person's last message, else null. */
  asking?: string | null;
  /** The person's last message to the work and when its newest reply finished, when Amp lists them. */
  answeredAt?: string | null; finishedAt?: string | null;
  /** The agent stopped with an error; its `asking` then holds Amp's status text, or a stand-in. */
  stopped?: boolean };
export type CueWatch = { seen: Record<string, string>; cursor: Record<string, string>; lastReadAt: number | null; failures: number;
  pending?: Omit<Reading, 'text'>[]; pendingAt?: number; links?: Record<string, string>; signals?: Record<string, string>;
  /** A newer turn can replace the cursor before a direction's report is linked. */
  readBeforeLink?: Record<string, true>;
  /** The last answer check (cueHeard); absent before the first. */
  heard?: CueHeardState };
export type CueCatchUpPorts = {
  /** Personal helper only: verify the exact source's prompt before discovery and again before deferred reading. */
  personal?: (source: CueSource, current: boolean) => Promise<boolean | 'flag'>;
  /** Finished, idle work threads (no Puck conversations) with their cheap change signal. */
  work: () => Promise<CueWork[]>;
  /** Pending requests from resumed chats, independent of completion and report cursors. */
  dialogs?: () => Promise<CueReport[]>;
  /** The thread's newest completed reply, or for stopped work its newest reply that ended or failed; only called for threads whose signal changed. */
  report: (thread: string, stopped?: boolean) => Promise<Omit<CueReport, 'thread' | 'title' | 'project'> | undefined>;
  /** Search affected history for displaced replies. Return verified parent operation IDs in replyTo. */
  followups?: (directions: CueRecord['directions']) => Promise<CueReport[]>;
  /** true: discovery only; false: drain saved readings only; omitted: combined legacy call. */
  statusOnly?: boolean;
  batchMs?: number;
  interpret: CueProducerPorts['interpret'];
  delivered?: () => Promise<Set<string>>;
  state: { read: () => CueWatch | null; write: (s: CueWatch) => void };
  /** Confirmed archive, later completion and dialog closure; a missing row is not an archive. */
  look?: (threads: string[]) => Promise<Map<string, CueWorkNow>>;
  /** Operation IDs of direction legs still on their way (reserved, sending or not confirmed). */
  inFlight?: () => Promise<Set<string>>;
  /** Confirmed cancelled or Not Sent operation IDs. Unknown operations remain active. */
  inactive?: () => Promise<Set<string>>;
  /** What the person wrote themselves since `since` (ms), in any thread; absent: asks never settle by an answer elsewhere. */
  said?: (since: number) => Promise<CueSaid[]>;
  now?: () => number;
  gapMs?: number;
};
export const CUE_FIRST_DAYS = 7;
export const CUE_GAP_MS = 2 * 60_000;
/** failures: readings that failed in a row; while above 0 the next reading waits longer, so the page keeps saying it couldn't check. */
export type CueCaughtUp = CueProduced & { checked: number; waiting: number; first: boolean; failures: number };

export async function cueCatchUp(service: CueService, ports: CueCatchUpPorts): Promise<CueCaughtUp> {
  const phase = ports.statusOnly === undefined ? 'both' : ports.statusOnly ? 'status' : 'write';
  const now = ports.now?.() ?? Date.now();
  const saved = ports.state.read();
  const first = !saved;
  let state: CueWatch = saved ?? { seen: {}, cursor: {}, lastReadAt: null, failures: 0 };
  const total: CueCaughtUp = { read: 0, asks: [], skipped: [], checked: 0, waiting: 0, first, failures: state.failures };
  const reload = () => state = ports.state.read() ?? state;
  const personal = async (r: Reading, current = false) => !r.relay && (!ports.personal || await ports.personal(refOf(r), current));
  if (phase === 'write' && first) return total;
  let found = new Map<string, CueWorkNow>(), looked = !ports.look;
  if (phase !== 'write') {
    const work = (await ports.work()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 200);
    total.checked = work.length;
    // Re-read after every await. The writer can finish a batch while a status read is in flight (and vice versa).
    const stage = async (r: Reading) => {
      const allowed = await personal(r, !r.replyTo);
      await discover(service, r, total, allowed === true || (allowed === 'flag' && !!r.asking && !r.replyTo));
      reload();
      if (allowed !== true) {
        state.pending = state.pending?.filter(s => s.thread !== r.thread || s.message !== r.message);
        return;
      }
      const key = cueSourceKey(r);
      if (r.replyTo) {
        (state.links ??= {})[key] = r.replyTo;
        if (state.readBeforeLink?.[key]) {
          delete state.readBeforeLink[key];
          return;
        }
      }
      const queued = state.pending?.find(s => same(s, r));
      if (queued) {
        if (r.replyTo) queued.replyTo = r.replyTo;
        else queued.asking = r.asking;
        return;
      }
      if (!r.stopped && !r.dialog && r.text.trim() && state.cursor[r.thread] !== cursorFor(r) && state.cursor[r.thread] !== r.message) {
        const { text, ...ref } = r;
        // Superseded revisions remain available in SQLite; only current evidence is eligible for a new ask.
        state.pending = (state.pending ?? []).filter(s => s.thread !== r.thread || s.message !== r.message);
        if (!state.pending.length) state.pendingAt = now;
        state.pending.push(ref);
      }
    };
    const since = now - CUE_FIRST_DAYS * 86_400_000;
    // Edits and waiting flags can change without changing the message ID. Baseline old watches without recharging.
    const signal = (w: CueWork) => JSON.stringify([w.updatedAt, w.dialog, w.asking]);
    reload();
    const signals = state.signals ??= {};
    // Commit the first-look cutoff before any fallible history read. A restart must not import older work.
    for (const w of work) {
      if (first && Date.parse(w.finishedAt ?? w.updatedAt) < since) state.seen[w.thread] = w.signal;
      if (state.seen[w.thread] === w.signal) signals[w.thread] ??= signal(w);
    }
    const fresh = work.filter(w => state.seen[w.thread] !== w.signal || signals[w.thread] !== signal(w));
    ports.state.write(state);
    for (const r of await ports.dialogs?.() ?? []) {
      if (!r.dialog) continue;
      const item = prepare(r);
      try { if (await personal(item) === true) await discover(service, item, total); }
      catch (e: any) {
        if (e.status !== 409 && e.status !== 404) throw e;
        total.skipped.push({ thread: r.thread, reason: e.message });
      }
    }
    fresh.sort((a, b) => Number(Boolean(b.dialog || b.asking || b.stopped)) - Number(Boolean(a.dialog || a.asking || a.stopped)));
    for (const w of fresh) {
      const at = Date.parse(w.finishedAt ?? w.updatedAt);
      const answered = !w.dialog && w.answeredAt && w.finishedAt && Date.parse(w.answeredAt) > at;
      if (!answered && (!(first || w.stopped) || at >= since)) {
        const reply = await ports.report(w.thread, w.stopped).catch(error => {
          if (error?.code !== 'CUE_INCOMPLETE_WORK' && error?.status !== 404) throw error;
          return undefined;
        });
        if (!reply) { total.skipped.push({ thread: w.thread, reason: 'Reply unavailable' }); continue; }
        const item = prepare({ thread: w.thread, title: w.title, project: w.project, at, asking: w.asking, dialog: w.dialog, related: w.related,
          ...(w.stopped ? { stopped: true, stoppedAt: w.finishedAt ?? w.signal } : {}), ...reply });
        await stage(item);
      } else reload();
      state.seen[w.thread] = w.signal;
      (state.signals ??= {})[w.thread] = signal(w);
      ports.state.write(state);
    }
    const { record } = await service.read();
    // A reviewed Home start or message has a journal entry but no decision leg.
    if (ports.followups) {
      for (const r of await ports.followups(record.directions)) {
        const item = prepare(r);
        if (state.links?.[cueSourceKey(item)]) continue;
        if (!item.replyTo && record.reports?.some(s => same(s, item))) continue;
        await stage(item);
        ports.state.write(state);
      }
    }
  }
  if (ports.look || state.links) {
    try {
      const threads = [...new Set((await service.read()).record.asks.filter(a => a.state !== 'resolved').flatMap(a => evidence(a).map(s => s.thread)))];
      if (threads.length) {
        found = await ports.look?.(threads) ?? found;
        if (phase !== 'write') await cueSettle(service, found, await ports.inFlight?.(), undefined, state.links && await ports.delivered?.(), state.links, state.links && await ports.inactive?.());
      }
      looked = true;
    } catch (e: any) { total.skipped.push({ thread: '', reason: 'Could not check open work' }); console.error(`cue settle skipped: ${e.message}`); }
  }
  reload();
  // Older watches may already have staged relays. Never offer them to the ask writer.
  if (state.pending?.some(s => s.relay)) {
    state.pending = state.pending.filter(s => !s.relay);
    ports.state.write(state);
  }
  total.waiting = state.pending?.length ?? 0;
  if (phase === 'status') return total;
  // Then asks answered in another thread. Its question existed from the reply it came from, when Amp still lists that
  // reply as the work's newest, else from when Cue raised it. Optional like settling: a failure waits for the next gap.
  // Without Amp's look, when each question was asked is unknown, so the check waits for a check that has it.
  const hear = async () => {
    if (!ports.said || !ports.look || !looked) return;
    try {
      const reply = (a: CueRecord['asks'][number]) => { const w = found.get(a.sources[0].thread); return w?.latest && w.latest.message === a.sources[0].message ? w.latest : null; };
      const askedAt = (a: CueRecord['asks'][number]) => { const r = reply(a); return r ? Math.min(a.openedAt, Date.parse(r.at)) : a.openedAt; };
      // Amp's look missed the work: the question may be older than Cue's ask, so it stays unmarked for an hour and a later
      // look can date it. A work that moved on past the reply has no earlier date to wait for.
      const dated = (a: CueRecord['asks'][number]) => found.has(a.sources[0].thread) || now - a.openedAt > 3_600_000;
      const heard = await cueHeard(service, { said: ports.said, interpret: ports.interpret }, state.heard, now, ports.gapMs ?? CUE_GAP_MS, askedAt, dated);
      if (heard && heard !== state.heard) { reload(); state.heard = heard; ports.state.write(state); }
    } catch (e: any) { console.error(`cue answer check skipped: ${e.message}`); }
  };
  const gap = (ports.gapMs ?? CUE_GAP_MS) * 2 ** Math.min(state.failures, 4);
  if (!state.pending?.length || (state.lastReadAt !== null && now - state.lastReadAt < gap) || now - (state.pendingAt ?? 0) < (ports.batchMs ?? (phase === 'write' ? 30_000 : 0))) {
    await hear();
    return total;
  }
  const { record } = await service.read();
  const pending = state.pending.flatMap(s => {
    const report = record.reports?.find(r => same(s, r));
    if (!report) { total.skipped.push({ thread: s.thread, reason: 'Saved report unavailable' }); return []; }
    return [{ ...s, text: report.text }];
  });
  try {
    while (pending.length) {
      const batch: Reading[] = [];
      let size = 0;
      while (pending.length) {
        const chars = fit(pending[0].text).length;
        if (batch.length && size + chars > CUE_READ_CHARS) break;
        batch.push(pending.shift()!);
        size += chars;
      }
      reload();
      state.lastReadAt = now;
      ports.state.write(state);
      // A saved watch is not proof, including after restart or an upgrade.
      const allowed: Reading[] = [];
      for (const r of batch) if (await personal(r, !r.replyTo) === true) allowed.push(r);
      await interpret(service, ports, allowed, total);
      reload();
      for (const r of allowed) {
        state.cursor[r.thread] = cursorFor(r);
        if (!state.links?.[cueSourceKey(r)] && record.directions.some(d => d.legs.some(l => l.destination === r.thread))) {
          (state.readBeforeLink ??= {})[cueSourceKey(r)] = true;
        }
      }
      state.pending = state.pending?.filter(s => !batch.some(r => same(s, r)));
      state.failures = total.failures = 0;
      ports.state.write(state);
      total.read += allowed.length;
    }
  } catch (e) {
    // Batches already read stay saved; the rest is read again after the longer gap.
    reload();
    state.failures++;
    ports.state.write(state);
    throw e;
  }
  // New asks are checked in the same catch-up (O 2026-12-09: on a fresh install a contract-role ask Clayton had declined
  // showed for a minute, until the next check). Their work is looked at first, so each question dates from its reply.
  const raised = total.asks.filter(a => !a.revision);
  if (raised.length && ports.said && ports.look && looked) {
    try {
      const { record } = await service.read();
      const threads = [...new Set(record.asks.filter(a => raised.some(r => r.id === a.id)).map(a => a.sources[0].thread))];
      if (threads.length) for (const [t, w] of await ports.look(threads)) found.set(t, w);
    } catch (e: any) { console.error(`cue answer check skipped: ${e.message}`); }
  }
  await hear();
  total.waiting = reload().pending?.length ?? 0;
  return total;
}
