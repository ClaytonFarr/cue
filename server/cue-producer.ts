import crypto from 'node:crypto';
import { cueSourceHash, type CueRecord } from './cue-store.ts';
import type { CueService } from './cue-service.ts';
import { CUE_STOP_QUESTION } from './cue-rank.ts';

/**
 * Cue's ask producer (decided 2026-12-08: Amp's waiting flag first). Work that set Amp's "waiting on you" flag after
 * the person's last message is an ask, built from the flag and the reply itself with no model call. A finished reply
 * without the flag goes to a one-shot Puck reading, because the flag misses real asks and so does a question mark
 * (O 2026-12-08, the owner's account: 3 of 12 asks Puck had found ask for a decision in plain sentences, with no flag
 * and no closing question).
 * This module owns the prompt, the strict grounding of Puck's answer and the writes. It imports no account code: the
 * helper and the fixture preview supply the ports.
 */

/** One thread's newest completed assistant message. `content` is the exact message content the source hash covers. */
export type CueReport = { thread: string; title: string; project: { id: string | null; name: string } | null; message: string; content: unknown; text: string;
  /** Amp's status text when the work set its waiting flag after the person's last message; null or absent otherwise. */
  asking?: string | null;
  /** The work's agent stopped with an error: an ask with no model, whatever its reply says (decided 2026-12-08). */
  stopped?: boolean;
  /** When it stopped; part of the ask's ID, so a later stop on the same reply is a new ask. */
  stoppedAt?: string | null;
  /** The reply answers a message another thread sent, so it goes back to that thread (decided 2026-12-09). */
  relay?: boolean };
export type CueProducerPorts = {
  /** Newest completed report per work thread, newest thread first, bounded. Excludes Puck conversations. */
  reports: () => Promise<CueReport[]>;
  /** Sends the prompt to a one-shot Puck reading and returns its complete reply text; called for every report except stops. */
  interpret: (prompt: string) => Promise<string>;
  /** Last interpreted message per thread. Saved only after a run's writes finish. */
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
/** Never form a quote across separate text parts, hidden content or tool results. */
export function reportBlocks(content: unknown): CueBlock[] {
  const blocks: CueBlock[] = [];
  if (Array.isArray(content)) for (const part of content) {
    if (part?.type !== 'text' || part.hidden || typeof part.text !== 'string') continue;
    blocks.push(...cueBlocks(part.text));
    if (blocks.length >= 8 || part.text.includes('<suggested-replies>')) break;
  }
  return blocks.slice(0, 8);
}
export function cueBlocks(whole: string): CueBlock[] {
  // Suggested replies end the report. Drop the entire marker line, never splice a quote.
  const lines = whole.split('\n'), out: CueBlock[] = [];
  const end = lines.findIndex(line => line.includes('<suggested-replies>'));
  if (end >= 0) lines.length = end;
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

// A worker can ask first and explain the tradeoff afterwards. Only use an opening question
// when the worker is explicitly waiting and there is no competing question in the reply.
function flaggedQuestion(text: string) {
  const words = plain(body(text)).replace(/^@user_[A-Za-z0-9]+,?\s+/, '');
  const opening = /^([^.!?]+\?)(?:\s+[^?]+)?$/.exec(words)?.[1];
  return opening ?? cueClosingQuestion(text)?.replace(/^@user_[A-Za-z0-9]+,?\s+/, '');
}

/** An ask from Amp's flag and the reply, with no model. */
export function cueFlaggedAsk(report: CueReport, status: string): Proposal {
  const subject = clip(report.title.trim() || 'Untitled', 80);
  if (report.stopped) return { report, subject, question: CUE_STOP_QUESTION, summary: clip(status.trim(), 2000), blocking: null, dueAt: null };
  const original = flaggedQuestion(report.text);
  const question = clip(original && original.length <= 400 ? original : status.trim(), 400);
  const parts = paragraphs(report.text);
  const first = plain(parts[0] ?? '').replace(/^@user_[A-Za-z0-9]+,?\s+/, '');
  const summary = clip((first.startsWith(question) ? first.slice(question.length).trim() || plain(parts[1] ?? '') : first) || question, 2000);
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
  const open = (thread: string) => record.asks.find(a => a.state !== 'resolved' && a.sources.some(s => s.thread === thread));
  const list = reports.map((r, i) => {
    const prior = open(r.thread);
    // The last direction this work was sent, so a reply that still needs me after it is an ask again, not "unchanged".
    const sent = (record.directions ?? []).flatMap(d => d.legs).filter(l => l.destination === r.thread && delivered.has(l.operation)).at(-1);
    const flag = r.asking?.trim();
    return [`<report n="${i + 1}" project="${r.project?.name ?? 'none'}" thread="${r.title.replace(/"/g, "'")}"${flag ? ` waiting-on-me="${flag.replace(/"/g, "'")}"` : ''}${r.relay && !flag ? ' replying-to="another thread"' : ''}>`,
      fit(r.text),
      ...(() => { const b = reportBlocks(r.content); return b.length ? [`<blocks>\n${b.map((x, k) => `<block n="${k + 1}" kind="${x.kind}">${clip(x.text.split('\n').find(l => l.trim() && !/^\s*```/.test(l))?.trim() ?? '', 80)}</block>`).join('\n')}\n</blocks>`] : []; })(),
      prior ? `<already-open-ask>${prior.question}</already-open-ask>` : '',
      prior && sent ? `<my-direction-to-it>${sent.text}</my-direction-to-it>` : '',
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

Reply exactly in this shape, with at most one ask per report:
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

/** Strict: unknown reports, extra fields, invented dates and a second ask per report are refused, not repaired. */
export function cueParseInterpretation(reply: string, reports: CueReport[]): Proposal[] {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
  let value: any;
  try { value = JSON.parse(reply.slice(start, end + 1)); } catch { return fail(502, "Puck's reading was not valid JSON; nothing was saved"); }
  if (!value || typeof value !== 'object' || !Array.isArray(value.asks)) fail(502, "Puck's reading had no asks list; nothing was saved");
  const seen = new Set<number>();
  return (value.asks as any[]).map(a => {
    const keys = ['report', 'subject', 'question', 'summary', 'show', 'blocking', 'dueAt'];
    if (!a || typeof a !== 'object' || Object.keys(a).some(k => !keys.includes(k))) return fail(502, "Puck's reading had an unexpected field; nothing was saved");
    const n = a.report;
    if (!Number.isInteger(n) || n < 1 || n > reports.length || seen.has(n)) return fail(502, "Puck's reading named a report it was not given; nothing was saved");
    seen.add(n);
    const report = reports[n - 1];
    // Lines, one idea each: list marks and blank lines a model adds anyway go.
    const lines = typeof a.summary === 'string' ? a.summary.split('\n').map((l: string) => l.trim().replace(/^(?:[-*\u2022]|\d+[.)])\s+/, '')).filter(Boolean).join('\n') : a.summary;
    // At most 6 lines, clipped rather than refused: a long summary must not fail the whole reading.
    const subject = str(a.subject, 80), question = cueQuestion(str(a.question, 400)), summary = str(typeof lines === 'string' ? clip(lines.split('\n').slice(0, 6).join('\n'), 2000) : lines, 2000);
    const blocking = a.blocking === null || a.blocking === undefined ? null : str(a.blocking, 200);
    if (!subject || !question || !summary || (a.blocking != null && !blocking)) return fail(502, "Puck's reading left out a subject, question or summary; nothing was saved");
    // A due date counts only when the report states that exact date; age or guesses never make an ask pressing.
    let dueAt: number | null = null;
    if (a.dueAt != null) {
      if (typeof a.dueAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.dueAt) || !report.text.includes(a.dueAt)) dueAt = null;
      else dueAt = Date.parse(`${a.dueAt}T23:59:59Z`);
    }
    // A block that does not exist shows nothing rather than failing the reading.
    const show = Number.isInteger(a.show) ? reportBlocks(report.content)[a.show - 1]?.text ?? null : null;
    return { report, subject, question, summary, blocking, dueAt, show };
  });
}

/**
 * Turns new reports into grounded asks through the same service checks as the browser. One Puck reading writes every
 * ask, flagged ones too (decided 2026-12-09: an ask from the reply's first paragraph and last sentence pointed at text
 * Cue does not show, \"D, A or C?\" with \"option D below\"). A flagged report always becomes an ask: when the reading
 * leaves it out or fails, it is built from the flag and the reply with no model, so a failed reading never holds it back.
 * A stop needs no reading.
 */
export async function cueProduce(service: CueService, ports: CueProducerPorts): Promise<CueProduced> {
  const cursor = ports.cursor.read();
  const reports = (await ports.reports()).filter(r => r.stopped || cursor[r.thread] !== r.message);
  const result: CueProduced = { read: reports.length, asks: [], skipped: [] };
  if (!reports.length) return result;
  const stopped = reports.filter(r => r.stopped);
  const read = reports.filter(r => !r.stopped);
  const flagged = read.filter(r => r.asking?.trim());
  const done = (list: CueReport[]) => {
    const skipped = new Set(result.skipped.map(s => s.thread));
    for (const r of list) if (!skipped.has(r.thread)) cursor[r.thread] = r.message;
    ports.cursor.write(cursor);
  };
  await cueWrite(service, stopped.map(r => cueFlaggedAsk(r, r.asking ?? '')), result, cursor);
  done(stopped);
  if (!read.length) return result;
  let proposals: Proposal[];
  try {
    const first = await service.read();
    proposals = cueParseInterpretation(await ports.interpret(cueProducerPrompt(read, first.record, await ports.delivered?.() ?? new Set())), read);
  } catch (e) {
    await cueWrite(service, flagged.map(r => cueFlaggedAsk(r, r.asking!)), result, cursor);
    done(flagged);
    throw e;
  }
  const given = new Set(proposals.map(p => p.report));
  await cueWrite(service, proposals, result, cursor, 'reading');
  await cueWrite(service, flagged.filter(r => !given.has(r)).map(r => cueFlaggedAsk(r, r.asking!)), result, cursor);
  done(read);
  return result;
}

async function cueWrite(service: CueService, proposals: Proposal[], result: CueProduced, cursor: Record<string, string>, phase?: 'flag' | 'reading') {
  for (const p of proposals) {
    const { report } = p;
    let read = await service.read();
    const existing = read.record.asks.find(a => a.state !== 'resolved' && a.sources.some(s => s.thread === report.thread));
    // Enrich the explanation without paraphrasing an actual question published from this turn.
    if (phase === 'reading' && existing && read.provisional.includes(existing.id) && existing.sources[0].message === report.message && flaggedQuestion(report.text)) p.question = existing.question;
    if (existing && phase === 'flag') continue; // New turns on an open ask still require evidence review.
    const fresh = `a-${crypto.createHash('sha256').update(`${report.thread}\n${report.message}${report.stopped ? `\nerror:${report.stoppedAt ?? ''}` : ''}`).digest('hex').slice(0, 24)}`;
    // This exact reply was already an ask the person settled: handled, never raised again.
    if (!existing && read.record.asks.some(a => a.id === fresh && a.state === 'resolved')) continue;
    // The subject is the one an unresolved ask from this thread already has, else the thread's own. A new decision after
    // the thread's earlier ask settled gets its own subject, so it never shows under that ask's title (2026-12-09).
    const own = `s-${report.thread}`.slice(0, 100);
    const subject = existing?.subject ?? (read.record.asks.some(a => a.subject === own) ? `s-${fresh}` : own);
    if (read.unavailable.subjects.includes(subject)) { result.skipped.push({ thread: report.thread, reason: 'Subject history is unavailable' }); continue; }
    if (!read.record.subjects.some(s => s.id === subject)) {
      await service.change(read.generation, read.record.revision, { kind: 'subject', subject: { id: subject, title: p.subject, project: report.project } });
      read = await service.read();
    }
    const unresolved = existing ?? read.record.asks.find(a => a.subject === subject && a.state !== 'resolved');
    const id = unresolved?.id ?? fresh;
    const source = { thread: report.thread, message: report.message, hash: cueSourceHash(JSON.stringify(report.content)) };
    // A fallback for an already saved turn isn't new evidence. Never put it on hold for review.
    if (!phase && !report.stopped && unresolved?.sources.some(s => s.thread === source.thread && s.message === source.message && s.hash === source.hash)) {
      result.asks.push({ id, subject, revision: !read.provisional.includes(id) });
      continue;
    }
    try {
      await service.change(read.generation, read.record.revision, { kind: 'ask', id, subject, content: { question: p.question, summary: p.summary, blocking: p.blocking, dueAt: p.dueAt, sources: [source], ...(p.show ? { show: p.show } : {}) } }, phase);
      result.asks.push({ id, subject, revision: Boolean(unresolved) && !read.provisional.includes(id) });
    } catch (e: any) {
      // A source that changed since it was read waits for the next run; other failures stop the run.
      if (e.status !== 409 && e.status !== 404) throw e;
      result.skipped.push({ thread: report.thread, reason: e.message });
      delete cursor[report.thread];
    }
  }
}

/**
 * What Amp says about an ask's work now. `gone`: archived, deleted or no longer the person's. `answeredAt`: the
 * person's last message to it (Amp's `lastUserMessageAt`; a Cue direction counts too), null when unknown. `latest`: the
 * newest reply the work finished, while it is idle (`meta.lastKnownAgentState`), else null.
 */
export type CueWorkNow = { gone: boolean; answeredAt: string | null; latest: { message: string; at: string } | null };
/**
 * Asks whose work moved on without Cue (decided 2026-12-08): its work is archived or gone, or the person wrote to it
 * after the reply the ask came from (or, when that reply's time is unknown, after Cue raised the ask), in Amp or through
 * a Cue direction. An ask whose source is already the work's newest
 * reply, finished after that message, is current and stays. No model call. An ask with a direction leg still on its way
 * waits, so Check Again stays in reach. Unknown work (outside Amp's recent list and not archived) is left alone.
 * `reread`: the work has finished a reply since the person's message, so catch-up reads that reply afresh.
 */
const CLOCK_SLACK_MS = 60_000;
export function cueStale(record: Pick<CueRecord, 'asks' | 'directions'>, now: Map<string, CueWorkNow>, legsInFlight: Set<string> = new Set()) {
  const out: { id: string; thread: string; outcome: string; reread: boolean }[] = [];
  for (const a of record.asks) {
    if (a.state === 'resolved') continue;
    const thread = a.sources[0].thread, w = now.get(thread);
    if (!w) continue;
    if (w.gone) { out.push({ id: a.id, thread, outcome: 'Settled: its work was archived or is no longer available.', reread: false }); continue; }
    // A stop ask settles once the work finishes a new reply after it, however it was restarted; that reply is read afresh.
    if (a.question === CUE_STOP_QUESTION && w.latest && w.latest.message !== a.sources[0].message && Date.parse(w.latest.at) > a.openedAt) {
      out.push({ id: a.id, thread, outcome: 'Settled: it ran again.', reread: true }); continue;
    }
    // A message after the ask's own reply counts even when it came before Cue wrote the ask (while Puck was reading).
    const replied = Math.min(a.openedAt, w.latest && a.sources[0].message === w.latest.message ? Date.parse(w.latest.at) : a.openedAt);
    // A direction counts for this ask when it was given on it, or reached its work through Send to More Work after
    // that reply; an older direction to the same work answered an earlier reply. A minute of slack covers a Cue clock
    // behind Amp's, which would otherwise drop a later direction and settle the ask wrongly.
    const directed = record.directions.filter(d => d.ask === a.id || (d.createdAt >= replied - CLOCK_SLACK_MS && d.legs.some(l => l.destination === thread)));
    if (directed.some(d => d.legs.some(l => legsInFlight.has(l.operation)))) continue;
    const answered = w.answeredAt ? Date.parse(w.answeredAt) : NaN;
    if (!(answered > replied)) continue;
    const since = Boolean(w.latest && Date.parse(w.latest.at) > answered);
    if (since && a.sources[0].message === w.latest!.message) continue;
    // A Cue direction also moves Amp's last-message time; that ask stays (with its receipts and Correct This) until the
    // work replies to it.
    if (directed.length && !since) continue;
    out.push({ id: a.id, thread, outcome: directed.length ? 'Settled: the work replied to your direction.' : 'Settled: you replied in its work.', reread: since });
  }
  return out;
}

/** Settles stale asks; returns the threads whose newest reply catch-up should read afresh. */
export async function cueSettle(service: CueService, now: Map<string, CueWorkNow>, legsInFlight?: Set<string>, onReread?: (thread: string) => void) {
  const again: string[] = [];
  for (const s of cueStale((await service.read()).record, now, legsInFlight)) {
    const read = await service.read();
    try { await service.change(read.generation, read.record.revision, { kind: 'settle', id: s.id, outcome: s.outcome }); }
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
    // Words in the ask's own work are settling's job (cueStale), which keeps an ask with a direction until the work replies.
    if (!h || !s || e.ask < 1 || e.said < 1 || !(s.at > h.at) || s.thread === h.ask.sources[0].thread || quote.length > 400 || !grounded(quote, s.text)) continue;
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
export async function cueHeard(service: CueService, ports: { said: (since: number) => Promise<CueSaid[]>; interpret: (prompt: string) => Promise<string> },
  state: CueHeardState | undefined, now: number, gapMs: number, askedAt: (a: CueRecord['asks'][number]) => number,
  /** False when an ask's question could not be dated from its reply: it is checked but not marked, so a later look can. */
  dated: (a: CueRecord['asks'][number]) => boolean = () => true): Promise<CueHeardState | undefined> {
  const { record } = await service.read();
  // An ask with a Cue direction waits for its work's reply (cueStale), so its receipts and Send a Correction stay.
  const open = record.asks.filter(a => a.state !== 'resolved' && !record.directions.some(d => d.ask === a.id || d.legs.some(l => l.destination === a.sources[0].thread && d.createdAt >= askedAt(a) - CLOCK_SLACK_MS)));
  if (!open.length) return state;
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
    const said = (await ports.said(since)).filter(s => s.at > since && s.text.trim()).sort((a, b) => a.at - b.at);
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
      for (const m of cueParseHeard(await ports.interpret(cueHeardPrompt(these, part)), these, part)) {
        const read = await service.read();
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
  /** Amp's status text when the work set its waiting flag after the person's last message, else null. */
  asking?: string | null;
  /** The person's last message to the work and when its newest reply finished, when Amp lists them. */
  answeredAt?: string | null; finishedAt?: string | null;
  /** The agent stopped with an error; its `asking` then holds Amp's status text, or a stand-in. */
  stopped?: boolean };
export type CueWatch = { seen: Record<string, string>; cursor: Record<string, string>; lastReadAt: number | null; failures: number;
  /** The last answer check (cueHeard); absent before the first. */
  heard?: CueHeardState };
export type CueCatchUpPorts = {
  startedAt?: number;
  flagsOnly?: boolean;
  onFlag?: () => void;
  /** Finished, idle work threads (no Puck conversations) with their cheap change signal. */
  work: () => Promise<CueWork[]>;
  /** The thread's newest completed reply, or for stopped work its newest reply that ended or failed; only called for threads whose signal changed. */
  report: (thread: string, stopped?: boolean) => Promise<{ message: string; content: unknown; text: string } | undefined>;
  interpret: (prompt: string) => Promise<string>;
  delivered?: () => Promise<Set<string>>;
  state: { read: () => CueWatch | null; write: (s: CueWatch) => void };
  /** What Amp says now about the work of open asks, read before anything else; absent: asks never settle by themselves. */
  look?: (threads: string[]) => Promise<Map<string, CueWorkNow>>;
  /** Operation IDs of direction legs still on their way (reserved, sending or not confirmed). */
  inFlight?: () => Promise<Set<string>>;
  /** What the person wrote themselves since `since` (ms), in any thread; absent: asks never settle by an answer elsewhere. */
  said?: (since: number) => Promise<CueSaid[]>;
  now?: () => number;
  gapMs?: number;
};
export const CUE_FIRST_DAYS = 7;
export const CUE_GAP_MS = 5 * 60_000;
/** failures: readings that failed in a row; while above 0 the next reading waits longer, so the page keeps saying it couldn't check. */
export type CueCaughtUp = CueProduced & { checked: number; waiting: number; first: boolean; failures: number };

export async function cueCatchUp(service: CueService, ports: CueCatchUpPorts): Promise<CueCaughtUp> {
  const now = ports.now?.() ?? Date.now();
  const saved = ports.state.read();
  const first = !saved;
  const state: CueWatch = saved ?? { seen: {}, cursor: {}, lastReadAt: null, failures: 0 };
  // Settle first, with no model call and before the gap: a stale ask goes even when no reading is due, and a reading
  // never shows Puck an ask the person already answered. A reply the work finished after the person's message is read
  // afresh (at no model cost when flagged) instead of staying folded into the settled ask.
  // Settling is optional: a failed look skips it for this check and never blocks producing asks.
  let found = new Map<string, CueWorkNow>(), looked = !ports.look;
  if (ports.look) {
    try {
      const threads = [...new Set((await service.read()).record.asks.filter(a => a.state !== 'resolved').map(a => a.sources[0].thread))];
      if (threads.length) {
        let inFlight: Set<string>;
        [found, inFlight] = await Promise.all([ports.look(threads), ports.inFlight ? ports.inFlight() : Promise.resolve(new Set<string>())]);
        // Each settled thread is marked for a re-read as it settles, so a later failure cannot lose it.
        await cueSettle(service, found, inFlight, t => { delete state.seen[t]; delete state.cursor[t]; ports.state.write(state); });
      }
      looked = true;
    } catch (e: any) { console.error(`cue settle skipped: ${e.message}`); }
  }
  // Then asks answered in another thread. Its question existed from the reply it came from, when Amp still lists that
  // reply as the work's newest, else from when Cue raised it. Optional like settling: a failure waits for the next gap.
  // Without Amp's look, when each question was asked is unknown, so the check waits for a check that has it.
  const hear = async (write: boolean) => {
    if (!ports.said || !looked) return;
    try {
      const reply = (a: CueRecord['asks'][number]) => { const w = found.get(a.sources[0].thread); return w?.latest && w.latest.message === a.sources[0].message ? w.latest : null; };
      const askedAt = (a: CueRecord['asks'][number]) => { const r = reply(a); return r ? Math.min(a.openedAt, Date.parse(r.at)) : a.openedAt; };
      // Amp's look missed the work: the question may be older than Cue's ask, so it stays unmarked for an hour and a later
      // look can date it. A work that moved on past the reply has no earlier date to wait for.
      const dated = (a: CueRecord['asks'][number]) => found.has(a.sources[0].thread) || now - a.openedAt > 3_600_000;
      const heard = await cueHeard(service, { said: ports.said, interpret: ports.interpret }, state.heard, now, ports.gapMs ?? CUE_GAP_MS, askedAt, dated);
      // A first look saves its state as it finishes, so a failure before then still counts as the first look.
      if (heard && heard !== state.heard) { state.heard = heard; if (write) ports.state.write(state); }
    } catch (e: any) { console.error(`cue answer check skipped: ${e.message}`); }
  };
  // A waiting flag can arrive after the idle turn was already read as a report.
  const work = (await ports.work()).filter(w => ports.startedAt === undefined || Date.parse(w.finishedAt ?? w.updatedAt) >= ports.startedAt)
    .map(w => w.asking && !w.stopped ? { ...w, signal: `waiting:${w.signal}` } : w)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  let fresh = work.filter(w => state.seen[w.thread] !== w.signal);
  // The person already wrote to this work after its newest reply (decided 2026-12-08): that reply is handled, not an
  // ask, and costs no reading. The work's next reply moves its signal and is read then.
  const answered = (w: CueWork) => Boolean(w.answeredAt && w.finishedAt && Date.parse(w.answeredAt) > Date.parse(w.finishedAt));
  for (const w of fresh) if (answered(w)) state.seen[w.thread] = w.signal;
  fresh = fresh.filter(w => !answered(w));
  if (first) {
    const since = now - CUE_FIRST_DAYS * 86_400_000;
    for (const w of fresh) if (!w.asking && Date.parse(w.updatedAt) < since) state.seen[w.thread] = w.signal;
    fresh = fresh.filter(w => w.asking || Date.parse(w.updatedAt) >= since);
  }
  // Publish all waiting turns before either kind of model call, even inside the reading cooldown.
  fresh.sort((a, b) => Number(Boolean(b.asking?.trim())) - Number(Boolean(a.asking?.trim())));
  const early = new Map<CueWork, CueReport>();
  const raisedNow: CueProduced = { read: 0, asks: [], skipped: [] };
  for (const w of fresh) {
    if (!w.asking?.trim()) continue;
    const r = await ports.report(w.thread, w.stopped);
    if (!r || (!w.stopped && !r.text)) continue;
    const report = { thread: w.thread, title: w.title, project: w.project, asking: w.asking, ...(w.stopped ? { stopped: true, stoppedAt: w.finishedAt ?? null } : {}), ...r };
    early.set(w, report);
    const before = raisedNow.asks.length;
    await cueWrite(service, [cueFlaggedAsk(report, w.asking)], raisedNow, state.cursor, w.stopped ? undefined : 'flag');
    if (raisedNow.asks.length > before) {
      delete state.cursor[w.thread];
      ports.onFlag?.();
    }
  }
  // The read-only trial stops before either Puck pass. Keep successful flags across samples.
  if (ports.flagsOnly) {
    for (const w of early.keys()) if (!raisedNow.skipped.some(s => s.thread === w.thread)) state.seen[w.thread] = w.signal;
    ports.state.write(state);
    return { ...raisedNow, checked: work.length, first, failures: 0, waiting: 0 };
  }
  await hear(!first);
  const quiet = (waiting: number): CueCaughtUp => ({ read: 0, asks: [], skipped: [], checked: work.length, waiting, first, failures: state.failures });
  // After a failure the gap doubles, up to 16 times, so a broken reading cannot call Puck every few minutes.
  const gap = (ports.gapMs ?? CUE_GAP_MS) * 2 ** Math.min(state.failures, 4);
  // Nothing left to read (the failed work was answered or archived since): no reading is still failing, so the page
  // must not keep saying it couldn't check.
  if (!fresh.length && state.failures) { state.failures = 0; ports.state.write(state); }
  if (!fresh.length || (state.lastReadAt !== null && now - state.lastReadAt < gap)) {
    if (first || raisedNow.asks.length) ports.state.write(state);
    return { ...quiet(fresh.length), asks: raisedNow.asks };
  }
  const total: CueCaughtUp = { read: 0, asks: [], skipped: [], checked: work.length, waiting: 0, first, failures: 0 };
  type Item = { work: CueWork; report: CueReport };
  let next = 0, held: Item | null = null;
  try {
    while (held || next < fresh.length) {
      const batch: Item[] = [];
      let size = 0;
      while (held || next < fresh.length) {
        let item: Item | null = held;
        held = null;
        if (!item) {
          const w = fresh[next++];
          const r = early.get(w) ?? await ports.report(w.thread, w.stopped);
          // No reply yet, or the same reply read before (a title change moves the signal too): seen, without Puck.
          // A new stop is news even on a reply read before, and its failed reply may have no text.
          if (!r || (!w.stopped && !r.text)) {
            if (!w.asking) state.seen[w.thread] = w.signal;
            continue;
          }
          if (!w.stopped && state.cursor[w.thread] === r.message) { state.seen[w.thread] = w.signal; continue; }
          item = { work: w, report: { thread: w.thread, title: w.title, project: w.project, asking: w.asking ?? null, ...(w.stopped ? { stopped: true, stoppedAt: w.finishedAt ?? null } : {}), ...r } };
        }
        // A stop costs no reading; every other report counts against a reading's size.
        const chars = item.report.stopped ? 0 : fit(item.report.text).length;
        if (batch.length && size + chars > CUE_READ_CHARS) { held = item; break; }
        batch.push(item);
        size += chars;
      }
      if (!batch.length) break;
      state.lastReadAt = now;
      // Producing a fallback saves an ask even on failure. Only commit the batch cursor with a successful reading,
      // or the next check will mistake those provisional asks for reports Puck already read.
      let cursor = { ...state.cursor };
      const result = await cueProduce(service, {
        reports: async () => batch.map(b => b.report), interpret: ports.interpret, delivered: ports.delivered,
        cursor: { read: () => cursor, write: c => { cursor = c; } },
      });
      state.cursor = cursor;
      const skipped = new Set(result.skipped.map(s => s.thread));
      for (const b of batch) if (!skipped.has(b.work.thread)) state.seen[b.work.thread] = b.work.signal;
      state.failures = 0;
      ports.state.write(state);
      total.read += result.read; total.asks.push(...result.asks); total.skipped.push(...result.skipped);
    }
  } catch (e) {
    // Batches already read stay saved; the rest is read again after the longer gap.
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
      await hear(true);
    } catch (e: any) { console.error(`cue answer check skipped: ${e.message}`); }
  }
  ports.state.write(state);
  return total;
}
