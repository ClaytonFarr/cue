import crypto from 'node:crypto';
import { cueSourceHash, type CueRecord } from './cue-store.ts';
import type { CueService } from './cue-service.ts';

/**
 * Cue's ask producer (decided 2026-12-07: Puck produces asks). Puck reads each work thread's newest completed report
 * and says whether it asks the person something. This module owns the prompt, the strict grounding of Puck's answer
 * and the writes. It imports no account code: the helper and the fixture preview supply the ports.
 */

/** One thread's newest completed assistant message. `content` is the exact message content the source hash covers. */
export type CueReport = { thread: string; title: string; project: { id: string | null; name: string } | null; message: string; content: unknown; text: string };
export type CueProducerPorts = {
  /** Newest completed report per work thread, newest thread first, bounded. Excludes Puck conversations. */
  reports: () => Promise<CueReport[]>;
  /** Sends the prompt to Puck and returns its complete reply text. */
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
 * cost does not depend on it, because every new report is read either way, so a catch-up reads all of them in as many
 * consecutive calls as the budget needs. One report gets at most a quarter of the budget; a longer one keeps its start
 * for context and its end, where a report states its question.
 */
export const CUE_READ_CHARS = 60_000;
const REPORT_CHARS = CUE_READ_CHARS / 4, REPORT_HEAD = REPORT_CHARS / 5;
const fit = (text: string) => text.length <= REPORT_CHARS ? text
  : `${text.slice(0, REPORT_HEAD)}\n[middle omitted]\n${text.slice(text.length - (REPORT_CHARS - REPORT_HEAD))}`;
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

export function cueProducerPrompt(reports: CueReport[], record: Pick<CueRecord, 'asks'> & Partial<Pick<CueRecord, 'directions'>>, delivered: Set<string> = new Set()) {
  const open = (thread: string) => record.asks.find(a => a.state !== 'resolved' && a.sources.some(s => s.thread === thread));
  const list = reports.map((r, i) => {
    const prior = open(r.thread);
    // The last direction this work was sent, so a reply that still needs me after it is an ask again, not "unchanged".
    const sent = (record.directions ?? []).flatMap(d => d.legs).filter(l => l.destination === r.thread && delivered.has(l.operation)).at(-1);
    return [`<report n="${i + 1}" project="${r.project?.name ?? 'none'}" thread="${r.title.replace(/"/g, "'")}">`,
      fit(r.text),
      prior ? `<already-open-ask>${prior.question}</already-open-ask>` : '',
      prior && sent ? `<my-direction-to-it>${sent.text}</my-direction-to-it>` : '',
      '</report>'].filter(Boolean).join('\n');
  }).join('\n\n');
  return `Cue ask reading. Do not run tools, change anything, or message any thread. Reply with JSON only.

Each report below is the newest completed message from one of my work threads. For each report, decide whether it asks ME a question or needs a decision from me right now. Only count a question the report states or plainly requires; never invent one. Progress, completed work and questions the agent will answer itself are not asks. If an already-open ask is shown and the report changes it, give the updated ask; if the report leaves it unchanged, give nothing for that report. If my direction to it is also shown, the report may answer that direction: when the report still needs a decision from me after it, even the same question again, give the ask.

Reply exactly in this shape, with at most one ask per report:
{"asks":[{"report":1,"subject":"2-5 word topic","question":"the decision, as one short question","summary":"what I need to know to answer, in 1-3 plain sentences","blocking":"the work that waits on my answer, or null","dueAt":"YYYY-MM-DD only if the report states that date, else null"}]}

${list}`;
}

const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;

/** Strict: unknown reports, extra fields, invented dates and a second ask per report are refused, not repaired. */
export function cueParseInterpretation(reply: string, reports: CueReport[]) {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
  let value: any;
  try { value = JSON.parse(reply.slice(start, end + 1)); } catch { return fail(502, "Puck's reading was not valid JSON; nothing was saved"); }
  if (!value || typeof value !== 'object' || !Array.isArray(value.asks)) fail(502, "Puck's reading had no asks list; nothing was saved");
  const seen = new Set<number>();
  return (value.asks as any[]).map(a => {
    const keys = ['report', 'subject', 'question', 'summary', 'blocking', 'dueAt'];
    if (!a || typeof a !== 'object' || Object.keys(a).some(k => !keys.includes(k))) return fail(502, "Puck's reading had an unexpected field; nothing was saved");
    const n = a.report;
    if (!Number.isInteger(n) || n < 1 || n > reports.length || seen.has(n)) return fail(502, "Puck's reading named a report it was not given; nothing was saved");
    seen.add(n);
    const report = reports[n - 1];
    const subject = str(a.subject, 80), question = str(a.question, 400), summary = str(a.summary, 2000);
    const blocking = a.blocking === null || a.blocking === undefined ? null : str(a.blocking, 200);
    if (!subject || !question || !summary || (a.blocking != null && !blocking)) return fail(502, "Puck's reading left out a subject, question or summary; nothing was saved");
    // A due date counts only when the report states that exact date; age or guesses never make an ask pressing.
    let dueAt: number | null = null;
    if (a.dueAt != null) {
      if (typeof a.dueAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.dueAt) || !report.text.includes(a.dueAt)) dueAt = null;
      else dueAt = Date.parse(`${a.dueAt}T23:59:59Z`);
    }
    return { report, subject, question, summary, blocking, dueAt };
  });
}

/** Reads new reports with Puck and writes grounded asks through the same service checks as the browser. */
export async function cueProduce(service: CueService, ports: CueProducerPorts): Promise<CueProduced> {
  const cursor = ports.cursor.read();
  const reports = (await ports.reports()).filter(r => cursor[r.thread] !== r.message);
  const result: CueProduced = { read: reports.length, asks: [], skipped: [] };
  if (!reports.length) return result;
  const first = await service.read();
  const proposals = cueParseInterpretation(await ports.interpret(cueProducerPrompt(reports, first.record, await ports.delivered?.() ?? new Set())), reports);
  for (const p of proposals) {
    const { report } = p;
    let read = await service.read();
    // The subject is the one an unresolved ask from this thread already has, else one per thread.
    const existing = read.record.asks.find(a => a.state !== 'resolved' && a.sources.some(s => s.thread === report.thread));
    const subject = existing?.subject ?? `s-${report.thread}`.slice(0, 100);
    if (read.unavailable.subjects.includes(subject)) { result.skipped.push({ thread: report.thread, reason: 'Subject history is unavailable' }); continue; }
    if (!read.record.subjects.some(s => s.id === subject)) {
      await service.change(read.generation, read.record.revision, { kind: 'subject', subject: { id: subject, title: p.subject, project: report.project } });
      read = await service.read();
    }
    const unresolved = existing ?? read.record.asks.find(a => a.subject === subject && a.state !== 'resolved');
    const id = unresolved?.id ?? `a-${crypto.createHash('sha256').update(`${report.thread}\n${report.message}`).digest('hex').slice(0, 24)}`;
    const source = { thread: report.thread, message: report.message, hash: cueSourceHash(JSON.stringify(report.content)) };
    try {
      await service.change(read.generation, read.record.revision, { kind: 'ask', id, subject, content: { question: p.question, summary: p.summary, blocking: p.blocking, dueAt: p.dueAt, sources: [source] } });
      result.asks.push({ id, subject, revision: Boolean(unresolved) });
    } catch (e: any) {
      // A source that changed since it was read waits for the next run; other failures stop the run.
      if (e.status !== 409 && e.status !== 404) throw e;
      result.skipped.push({ thread: report.thread, reason: e.message });
      delete cursor[report.thread];
      continue;
    }
  }
  const skipped = new Set(result.skipped.map(s => s.thread));
  for (const r of reports) if (!skipped.has(r.thread)) cursor[r.thread] = r.message;
  ports.cursor.write(cursor);
  return result;
}

/**
 * Automatic, economical catch-up (decided 2026-12-07). A cheap check with no Puck call compares each work thread's
 * finished-turn signal with the one saved last time; only threads that finished something new are read, newest first,
 * all in one catch-up, split into consecutive Puck calls of at most CUE_READ_CHARS. A catch-up starts at most once per
 * gap, so work that finishes close together is read together. The first check reads only the last CUE_FIRST_DAYS
 * (the return-after-absence case) and marks older threads as seen without reading them; their threads stay in Work.
 */
export type CueWork = { thread: string; title: string; project: { id: string | null; name: string } | null; signal: string; updatedAt: string };
export type CueWatch = { seen: Record<string, string>; cursor: Record<string, string>; lastReadAt: number | null; failures: number };
export type CueCatchUpPorts = {
  /** Finished, idle work threads (no Puck conversations) with their cheap change signal. */
  work: () => Promise<CueWork[]>;
  /** The thread's newest completed reply; only called for threads whose signal changed. */
  report: (thread: string) => Promise<{ message: string; content: unknown; text: string } | undefined>;
  interpret: (prompt: string) => Promise<string>;
  delivered?: () => Promise<Set<string>>;
  state: { read: () => CueWatch | null; write: (s: CueWatch) => void };
  now?: () => number;
  gapMs?: number;
};
export const CUE_FIRST_DAYS = 7;
export const CUE_GAP_MS = 5 * 60_000;
export type CueCaughtUp = CueProduced & { checked: number; waiting: number; first: boolean };

export async function cueCatchUp(service: CueService, ports: CueCatchUpPorts): Promise<CueCaughtUp> {
  const now = ports.now?.() ?? Date.now();
  const saved = ports.state.read();
  const first = !saved;
  const state: CueWatch = saved ?? { seen: {}, cursor: {}, lastReadAt: null, failures: 0 };
  const work = (await ports.work()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  let fresh = work.filter(w => state.seen[w.thread] !== w.signal);
  if (first) {
    const since = now - CUE_FIRST_DAYS * 86_400_000;
    for (const w of fresh) if (Date.parse(w.updatedAt) < since) state.seen[w.thread] = w.signal;
    fresh = fresh.filter(w => Date.parse(w.updatedAt) >= since);
  }
  const quiet = (waiting: number): CueCaughtUp => ({ read: 0, asks: [], skipped: [], checked: work.length, waiting, first });
  // After a failure the gap doubles, up to 16 times, so a broken reading cannot call Puck every few minutes.
  const gap = (ports.gapMs ?? CUE_GAP_MS) * 2 ** Math.min(state.failures, 4);
  if (!fresh.length || (state.lastReadAt !== null && now - state.lastReadAt < gap)) {
    if (first) ports.state.write(state);
    return quiet(fresh.length);
  }
  const total: CueCaughtUp = { read: 0, asks: [], skipped: [], checked: work.length, waiting: 0, first };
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
          const r = await ports.report(w.thread);
          // No reply yet, or the same reply read before (a title change moves the signal too): seen, without Puck.
          if (!r?.text || state.cursor[w.thread] === r.message) { state.seen[w.thread] = w.signal; continue; }
          item = { work: w, report: { thread: w.thread, title: w.title, project: w.project, ...r } };
        }
        const chars = fit(item.report.text).length;
        if (batch.length && size + chars > CUE_READ_CHARS) { held = item; break; }
        batch.push(item);
        size += chars;
      }
      if (!batch.length) break;
      state.lastReadAt = now;
      const result = await cueProduce(service, { reports: async () => batch.map(b => b.report), interpret: ports.interpret, delivered: ports.delivered, cursor: { read: () => ({ ...state.cursor }), write: c => { state.cursor = c; } } });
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
  ports.state.write(state);
  return total;
}
