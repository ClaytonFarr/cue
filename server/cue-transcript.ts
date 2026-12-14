import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DISCUSSION_CONTEXT_CHARS, type Discussion } from './cue-conversation.ts';
import type { CueService } from './cue-service.ts';
import { activePriorities } from './cue-ranking.ts';
import { cueSourceHash, cueSourceKey, type CueAsk, type CueSavedReport, type CueSource } from './cue-store.ts';
import { evidenceCopy } from '../ui/lib/cue-evidence.ts';
import { citationTarget, exactWords, screenIndex, validMove, type ScreenMove } from '../ui/lib/cue-screen.ts';

type ReportRef = Pick<CueSource, 'thread' | 'message' | 'hash'>;
type Line = { role: 'user' | 'agent'; text: string; at: number; report?: ReportRef; shown?: ScreenMove; selection?: string; spoken?: string; direct?: boolean; citation?: ScreenMove; currentEvidence?: boolean };
type Submission = { id: string; ask: string | null; text: string; provider?: Discussion['provider']; generation: string; revision: number; report?: ReportRef; shown?: ScreenMove; call?: string; playback?: 'verbatim' | 'condensed'; screen?: 'home' | 'overview' | 'ask' | 'details' | 'talk' };
type Snapshot = Awaited<ReturnType<CueService['read']>>;
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const changed = () => fail(409, 'The discussion changed. Refresh Cue before continuing.');
const validAsk = (ask: unknown) => ask === null || (typeof ask === 'string' && /^[\w-]{1,100}$/.test(ask));

function submission(input: unknown): Submission {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.keys(input).every(k => ['id', 'ask', 'text', 'provider', 'generation', 'revision', 'report', 'shown', 'call', 'playback', 'screen'].includes(k))) fail(400, 'Invalid discussion');
  const { id, ask, text, provider, generation, revision, report, shown, call, playback, screen } = input as Submission;
  if (playback !== undefined && (!call || (playback !== 'verbatim' && playback !== 'condensed'))) fail(400, 'Invalid playback');
  if (report !== undefined && (!report || typeof report !== 'object' || Array.isArray(report) ||
      Object.keys(report).some(k => !['thread', 'message', 'hash'].includes(k)) ||
      typeof report.thread !== 'string' || !/^T-[\w-]+$/.test(report.thread) ||
      typeof report.message !== 'string' || !/^M-[\w-]+$/.test(report.message) ||
      typeof report.hash !== 'string' || !/^[a-f0-9]{64}$/.test(report.hash))) fail(400, 'Invalid report');
  if (provider !== undefined && provider !== 'puck' && provider !== 'cue') fail(400, 'Invalid discussion provider');
  if (call !== undefined && (typeof call !== 'string' || !/^[a-f0-9-]{36}$/.test(call))) fail(400, 'Invalid call');
  if (screen !== undefined && !['home', 'overview', 'ask', 'details', 'talk'].includes(screen)) fail(400, 'Invalid screen');
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
      !validAsk(ask) || typeof text !== 'string' || !text.trim() || text.length > 4000 ||
      typeof generation !== 'string' || !generation || !Number.isSafeInteger(revision) || revision < 0) fail(400, 'Invalid discussion');
  if (shown !== undefined && (!shown || typeof shown !== 'object' || Array.isArray(shown))) fail(400, 'Invalid selection');
  return { id, ask, text, provider, generation, revision, report, shown, call, playback, screen };
}

// The client supplies an address. Only the helper can supply the quotation.
function selection(source: CueSource, text: string, shown: ScreenMove) {
  const index = screenIndex({ text, message: source.message, revision: source.hash });
  if (shown.action === 'clear' || !validMove(index, shown)) changed();
  const block = index.blocks.find(b => b.id === shown.blockId) ?? changed();
  const quote = shown.words ?? evidenceCopy(block, shown.part) ?? changed();
  const label = shown.part?.replace(/^cell-(\d+)-(\d+)$/, 'row $1, column $2').replaceAll('-', ' ') ?? block.kind;
  return `Selected ${label}: ${quote.length > 1200 ? quote.slice(0, 1200) + '…' : quote}`;
}

// Keep a selection narrow; otherwise prefer paragraphs matching this turn when
// the whole report won't fit. This is a quotation budget, not a second reading.
function discussionContext(ask: CueAsk | undefined, report: CueSavedReport | undefined, text: string, excerpt?: string) {
  let context = excerpt ?? '';
  const append = (part: string) => {
    if (!part || context.includes(part) || context.length >= DISCUSSION_CONTEXT_CHARS) return;
    context = (context ? `${context}\n${part}` : part).slice(0, DISCUSSION_CONTEXT_CHARS);
  };
  if (ask) {
    append(ask.question);
    append(ask.summary);
  }
  if (excerpt) return context;
  if (ask?.show && (!report || context.length + ask.show.length < DISCUSSION_CONTEXT_CHARS / 2)) append(ask.show);
  if (!report || context.length >= DISCUSSION_CONTEXT_CHARS) return context;
  const body = report.text.replace(/<suggested-replies>[\s\S]*?(<\/suggested-replies>|$)/g, '');
  const paragraphs = body.split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean);
  if (context.length + body.length + 1 > DISCUSSION_CONTEXT_CHARS) {
    const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu));
    const terms = words(text);
    const scores = new Map(paragraphs.map(p => [p, [...words(p)].filter(w => terms.has(w)).length]));
    paragraphs.sort((a, b) => scores.get(b)! - scores.get(a)!);
  }
  for (const paragraph of paragraphs) {
    if (context.length >= DISCUSSION_CONTEXT_CHARS) break;
    append(paragraph);
  }
  return context;
}

/** The generation and ask identify the durable conversation. The exact evidence
 * and the authorization of earlier sources bind only a single provider session. */
function bind(view: Snapshot, ask: string | null, submitting: boolean) {
  const session = cueSourceHash(JSON.stringify([view.generation, ask]));
  if (ask === null) return { session, key: session, binding: session, sources: [] as string[], allowed: new Set<string>(), touched: true };
  const a = view.record.asks.find(a => a.id === ask) ?? fail(404, 'This discussion is unavailable.');
  const sources = a.sources.map(cueSourceKey);
  const stale = new Set(view.staleSources.map(cueSourceKey));
  if (!sources.length || a.pending || (submitting && a.state === 'resolved') || sources.some(s => stale.has(s))) changed();
  const allowed = new Set([...sources, ...(a.priorSources ?? []).map(cueSourceKey).filter(s => !stale.has(s))]);
  const key = cueSourceHash(JSON.stringify([view.generation, ask, a.subject, sources, a.question, a.summary, a.show, a.blocking, a.dueAt]));
  const binding = cueSourceHash(JSON.stringify([key, [...allowed].sort()]));
  return { session, key, binding, sources, allowed, touched: a.touched };
}

/** One private directory per account scope. The provider journal owns temporary chat IDs;
 * here an unfinished reservation prevents replay but never contributes a history line. */
export class CueTranscript {
  private db: Database.Database;
  private stop = new AbortController();
  private busy = new Set<string | null>();
  // Only completed discussions in this helper can contribute a topic. No client-supplied summaries.
  private calls = new Map<string, { cue: Map<string, string>; puck: Map<string, string>; stop: AbortController }>();

  constructor(directory: string, private service: CueService, private discuss: (input: Discussion) => Promise<string>,
    private playback?: (text: string, signal: AbortSignal, guard: (current: () => boolean) => void) => Promise<string> | undefined) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, 'cue-transcript.sqlite');
    this.db = new Database(file);
    chmodSync(file, 0o600);
    this.db.exec(`CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY, binding TEXT NOT NULL, request TEXT NOT NULL, submitted INTEGER NOT NULL,
      question TEXT, answer TEXT, completed INTEGER, session TEXT, refs TEXT, shown TEXT
    ); CREATE INDEX IF NOT EXISTS discussion ON turns(binding)`);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='session'").get()) {
      this.db.transaction(() => this.db.exec('ALTER TABLE turns ADD COLUMN session TEXT; ALTER TABLE turns ADD COLUMN refs TEXT'))();
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='shown'").get()) this.db.exec('ALTER TABLE turns ADD COLUMN shown TEXT');
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name='direct'").get()) this.db.exec('ALTER TABLE turns ADD COLUMN direct INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS ask_history ON turns(session)');
  }

  private history({ session, sources, key, allowed }: Pick<ReturnType<typeof bind>, 'session' | 'sources' | 'key' | 'allowed'>, dependencies?: Set<string>, direct?: boolean): Line[] {
    // Old rows have only a one-way hash. Attach references only on an exact
    // authorized match; never infer the ask from text or a shared thread.
    this.db.prepare('UPDATE turns SET session=?,refs=? WHERE session IS NULL AND binding=?').run(session, JSON.stringify(sources), key);
    const rows = this.db.prepare('SELECT binding,question,answer,submitted,completed,refs,shown,direct FROM turns WHERE session=? AND completed IS NOT NULL ORDER BY rowid').all(session) as
      { binding: string; question: string; answer: string; submitted: number; completed: number; refs: string; shown: string | null; direct: number | null }[];
    return rows.flatMap(row => {
      // A legacy row has no verified provider. Display it locally but never rebrief it.
      if (direct !== undefined && row.direct !== Number(direct)) return [];
      const refs: string[] = JSON.parse(row.refs);
      if (!refs.every(ref => allowed.has(ref))) return [];
      // A follow-up can quote earlier evidence. Withhold dependent replies too
      // if access to any part of the supplied history is later revoked.
      for (const ref of refs) dependencies?.add(ref);
      const current = key !== session && row.binding === key ? { currentEvidence: true } : {};
      return [
        { role: 'user', text: row.question, at: row.submitted, ...current, ...(row.shown && JSON.parse(row.shown)) },
        { role: 'agent', text: row.answer, at: row.completed, ...current, ...(row.direct !== null && { direct: !!row.direct }) },
      ];
    });
  }

  endCall(id: string) {
    this.calls.get(id)?.stop.abort();
    this.calls.delete(id);
  }

  private async inspect(ask: string | null, turn?: Submission) {
    const { text, shown, call, screen, report } = turn ?? {};
    const reportKey = report && cueSourceKey(report);
    const topics = call && this.calls.get(call)?.[turn?.provider ?? 'cue'];
    const related = new Set<string>();
    const view = await this.service.readDiscussion(ask, (generation, asks) => {
      this.stop.signal.throwIfAborted();
      related.clear();
      const session = cueSourceHash(JSON.stringify([generation, ask]));
      const previous = this.db.prepare('SELECT DISTINCT refs FROM turns WHERE session=? AND completed IS NOT NULL').all(session) as { refs: string }[];
      for (const row of previous) for (const ref of JSON.parse(row.refs)) related.add(ref);
      if (reportKey) related.add(reportKey);
      if (topics) for (const a of asks) if (a.id !== ask && topics.has(a.id)) for (const s of a.sources) related.add(cueSourceKey(s));
      return related;
    });
    this.stop.signal.throwIfAborted();
    const current = view.record.asks.find(a => a.id === ask);
    const bound = bind(view, ask, !!turn && !report);
    const stale = new Set([...view.staleSources, ...(view.earlierReports ?? [])].map(cueSourceKey));
    for (const saved of view.record.reports ?? []) {
      const ref = cueSourceKey(saved);
      if (related.has(ref) && !stale.has(ref)) bound.allowed.add(ref);
    }
    for (const a of view.record.asks) for (const s of [...a.sources, ...(a.priorSources ?? [])]) {
      const ref = cueSourceKey(s);
      if (related.has(ref) && !stale.has(ref)) bound.allowed.add(ref);
    }
    const earlier: string[] = [];
    if (topics) for (const [id, key] of topics) {
      const a = view.record.asks.find(a => a.id === id);
      if (!a || id === ask || a.pending || a.sources.some(s => !bound.allowed.has(cueSourceKey(s))) || bind(view, id, false).key !== key) continue;
      earlier.push(a.question.slice(0, 160));
      bound.sources.push(...a.sources.map(cueSourceKey));
    }
    const source = report ?? current?.sources[0];
    const saved = source && view.record.reports?.find(r => cueSourceKey(r) === cueSourceKey(source));
    if (reportKey) {
      if (!saved || stale.has(reportKey) || !bound.allowed.has(reportKey) ||
          (current && saved.ask !== ask && cueSourceKey(current.sources[0]) !== reportKey)) changed();
      if (!bound.sources.includes(reportKey)) bound.sources.push(reportKey);
    }
    const subject = view.record.subjects.find(s => s.id === current?.subject);
    const priorities = activePriorities(view.record.priorities, Date.now()).slice(0, 5).map(p => p.text.slice(0, 200));
    const briefing = { screen, mode: call ? 'voice' : 'text', work: report ? saved?.title : subject && 'title' in subject ? subject.title : undefined,
      source: source?.thread, priorities, earlier };
    const excerpt = shown && selection(source ?? changed(), saved?.text ?? current?.show ?? changed(), shown);
    const context = source && text ? discussionContext(report ? undefined : current, saved, text, excerpt) : undefined;
    // Mode is briefed on every turn. A call ID controls cancellation, not evidence access.
    const binding = cueSourceHash(JSON.stringify([bound.binding, [...bound.allowed].sort(), earlier, priorities, briefing.work, reportKey]));
    return { ...bound, binding, context, excerpt, briefing, saved, revision: view.record.revision };
  }

  async read(ask: string | null): Promise<Line[]> {
    if (!validAsk(ask)) fail(400, 'Invalid discussion');
    this.stop.signal.throwIfAborted();
    return this.history(await this.inspect(ask));
  }

  async submit(input: unknown, signal?: AbortSignal, onDelta?: Discussion['onDelta']): Promise<Line[]> {
    const submitted = submission(input);
    const { id, ask, text, provider, generation, revision, report, shown, call } = submitted;
    const sessionCall = call ? this.calls.get(call) ?? { cue: new Map<string, string>(), puck: new Map<string, string>(), stop: new AbortController() } : undefined;
    const active = AbortSignal.any([this.stop.signal, ...(signal ? [signal] : []), ...(sessionCall ? [sessionCall.stop.signal] : [])]);
    active.throwIfAborted();
    if (this.busy.has(ask)) fail(409, 'A discussion is already in progress.');
    if (call && sessionCall) this.calls.set(call, sessionCall);
    this.busy.add(ask);
    const turn = new AbortController();
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => { cancel = () => { turn.abort(); reject(active.reason); }; });
    active.addEventListener('abort', cancel, { once: true });
    let committed = false;
    try {
      const inspect = async () => {
        const view = await this.inspect(ask, submitted);
        active.throwIfAborted();
        if (view.session !== cueSourceHash(JSON.stringify([generation, ask]))) changed();
        return view;
      };
      const before = await Promise.race([inspect(), cancelled]);
      active.throwIfAborted();
      const { key, context, binding, session, sources } = before;
      const verify = async () => {
        const latest = await inspect();
        if (latest.binding !== binding || latest.context !== context) changed();
      };
      const request = cueSourceHash(report ? JSON.stringify({ provider, text, shown, report: cueSourceKey(report) })
        : provider ? JSON.stringify({ provider, text, shown }) : shown ? JSON.stringify([text, shown]) : text);
      const old = this.db.prepare('SELECT binding,request,completed FROM turns WHERE id=?').get(id) as
        { binding: string; request: string; completed: number | null } | undefined;
      if (old) {
        if (old.binding !== key || old.request !== request || old.completed === null) changed();
        return this.history(before);
      }
      if (before.revision !== revision) changed();
      if (ask !== null && !report && !before.touched) {
        await Promise.race([this.service.change(generation, revision, { kind: 'opened', id: ask }), cancelled]);
        active.throwIfAborted();
        await Promise.race([verify(), cancelled]);
        active.throwIfAborted();
      }
      const dependencies = new Set(sources);
      const direct = provider !== 'puck';
      const history = this.history(before, dependencies, direct)
        .map(({ role, text, selection }) => ({ role, text, ...(selection && { selection }) }));
      const claimed = this.db.prepare('INSERT INTO turns(id,binding,request,submitted,session,refs) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .run(id, key, request, Date.now(), session, JSON.stringify([...dependencies]));
      if (!claimed.changes) changed();
      let checkProvider: (() => void) | undefined;
      const answer = await Promise.race([this.discuss({ id, ask, text, provider, context, briefing: before.briefing, history, binding, verify,
        signal: turn.signal, onDelta, guardCommit: check => { checkProvider = check; } }), cancelled]);
      active.throwIfAborted();
      if (typeof answer !== 'string' || !answer.trim()) fail(503, 'No discussion reply was available.');
      // Other asks can change revision during a long reply. Reauthorize only this binding.
      await Promise.race([verify(), cancelled]);
      active.throwIfAborted();
      try { checkProvider?.(); } catch { fail(503, 'Discussion unavailable or interrupted. Cue will not retry it.'); }
      let spoken = answer;
      if (sessionCall && submitted.playback === 'condensed' && this.playback) {
        // Shortening is optional. Its deadline must never abort the discussion.
        const speech = new AbortController();
        let current: (() => boolean) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const playback = this.playback(answer, AbortSignal.any([active, speech.signal]), check => { current = check; });
          if (playback) {
            const timeout = new Promise<string>(resolve => {
              timer = setTimeout(() => { resolve(answer); speech.abort(); }, 3000);
            });
            const result = await Promise.race([playback, timeout, cancelled]);
            if (typeof result === 'string' && result.trim() && result.length < answer.length) spoken = result;
          }
        } catch { /* Keep the full reply. Cancellation is checked separately below. */ }
        finally { clearTimeout(timer); }
        active.throwIfAborted();
        await Promise.race([verify(), cancelled]);
        active.throwIfAborted();
        try { checkProvider?.(); } catch { fail(503, 'Discussion unavailable or interrupted. Cue will not retry it.'); }
        try { if (current && !current()) spoken = answer; } catch { spoken = answer; }
      }
      const saved = this.db.prepare('UPDATE turns SET question=?,answer=?,completed=?,shown=?,direct=? WHERE id=?')
        .run(text, answer, Date.now(), shown || report ? JSON.stringify({ report, shown, selection: before.excerpt }) : null, Number(direct), id);
      if (!saved.changes) changed();
      if (sessionCall && ask && !report) {
        const topics = sessionCall[provider ?? 'cue'];
        topics.delete(ask);
        topics.set(ask, key);
      }
      committed = true;
      const lines = this.history(before);
      if (spoken !== answer) lines.at(-1)!.spoken = spoken;
      // Only the engine can cite a passage. Never parse commands or replay a move from history.
      if (provider === 'cue' && before.saved && context && !shown) {
        const quotes = [...answer.matchAll(/“([^“”"\r\n]{1,300})”|"([^“”"\r\n]{1,300})"/g)];
        const words = quotes.length === 1 && (quotes[0][1] ?? quotes[0][2]);
        if (words && exactWords(context, words) >= 0 && exactWords(spoken, words) >= 0) {
          const target = citationTarget({ ...before.saved, revision: before.saved.hash }, words);
          if (target) lines.at(-1)!.citation = target;
        }
      }
      return lines;
    } finally {
      // A returned reply is still provisional until its pair is durable. Abort
      // before releasing the ask so the next turn cannot inherit a discarded reply.
      if (!committed) turn.abort();
      active.removeEventListener('abort', cancel);
      this.busy.delete(ask);
    }
  }

  close() {
    this.calls.clear();
    this.stop.abort();
    this.db.close();
  }
}
