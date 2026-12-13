import Database from 'better-sqlite3';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DISCUSSION_CONTEXT_CHARS, type Discussion } from './cue-conversation.ts';
import type { CueService } from './cue-service.ts';
import { activePriorities } from './cue-ranking.ts';
import { cueSourceHash, cueSourceKey, type CueAsk } from './cue-store.ts';
import { evidenceCopy } from '../ui/lib/cue-evidence.ts';
import { screenIndex, validMove, type ScreenMove } from '../ui/lib/cue-screen.ts';

type Line = { role: 'user' | 'agent'; text: string; at: number; shown?: ScreenMove; selection?: string };
type Submission = { id: string; ask: string | null; text: string; provider?: 'puck'; generation: string; revision: number; shown?: ScreenMove; call?: string; screen?: 'home' | 'overview' | 'ask' | 'details' | 'talk' };
type Snapshot = Awaited<ReturnType<CueService['read']>>;
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const changed = () => fail(409, 'The discussion changed. Refresh Cue before continuing.');
const validAsk = (ask: unknown) => ask === null || (typeof ask === 'string' && /^[\w-]{1,100}$/.test(ask));

function submission(input: unknown): Submission {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.keys(input).every(k => ['id', 'ask', 'text', 'provider', 'generation', 'revision', 'shown', 'call', 'screen'].includes(k))) fail(400, 'Invalid discussion');
  const { id, ask, text, provider, generation, revision, shown, call, screen } = input as Submission;
  if (provider !== undefined && provider !== 'puck') fail(400, 'Invalid discussion provider');
  if (call !== undefined && (typeof call !== 'string' || !/^[a-f0-9-]{36}$/.test(call))) fail(400, 'Invalid call');
  if (screen !== undefined && !['home', 'overview', 'ask', 'details', 'talk'].includes(screen)) fail(400, 'Invalid screen');
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
      !validAsk(ask) || typeof text !== 'string' || !text.trim() || text.length > 4000 ||
      typeof generation !== 'string' || !generation || !Number.isSafeInteger(revision) || revision < 0) fail(400, 'Invalid discussion');
  if (shown !== undefined && (!shown || typeof shown !== 'object' || Array.isArray(shown))) fail(400, 'Invalid selection');
  return { id, ask, text, provider, generation, revision, shown, call, screen };
}

// The client supplies an address. Only the helper's current primary source can supply the quotation.
function selection(view: Snapshot, ask: string | null, shown: ScreenMove) {
  const a = view.record.asks.find(a => a.id === ask) ?? changed();
  const source = a.sources[0];
  const text = view.record.reports?.find(r => cueSourceKey(r) === cueSourceKey(source))?.text ?? a.show ?? changed();
  const index = screenIndex({ text, message: source.message, revision: source.hash });
  if (shown.action === 'clear' || !validMove(index, shown)) changed();
  const block = index.blocks.find(b => b.id === shown.blockId) ?? changed();
  const quote = shown.words ?? evidenceCopy(block, shown.part) ?? changed();
  const label = shown.part?.replace(/^cell-(\d+)-(\d+)$/, 'row $1, column $2').replaceAll('-', ' ') ?? block.kind;
  return `Selected ${label}: ${quote.length > 1200 ? quote.slice(0, 1200) + '…' : quote}`;
}

// Only the exact, freshly authorized primary revision can supplement an ask.
// Keep a selection narrow; otherwise prefer paragraphs matching this turn when
// the whole report won't fit. This is a quotation budget, not a second reading.
function discussionContext(view: Snapshot, ask: CueAsk, text: string, excerpt?: string) {
  let context = excerpt ?? '';
  const append = (part: string) => {
    if (!part || context.includes(part) || context.length >= DISCUSSION_CONTEXT_CHARS) return;
    context = (context ? `${context}\n${part}` : part).slice(0, DISCUSSION_CONTEXT_CHARS);
  };
  append(ask.question);
  append(ask.summary);
  if (excerpt) return context;
  const source = cueSourceKey(ask.sources[0]);
  const report = view.record.reports?.find(r => cueSourceKey(r) === source);
  if (ask.show && (!report || context.length + ask.show.length < DISCUSSION_CONTEXT_CHARS / 2)) append(ask.show);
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
  private calls = new Map<string, { topics: Map<string, string>; stop: AbortController }>();

  constructor(directory: string, private service: CueService, private discuss: (input: Discussion) => Promise<string>) {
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
    this.db.exec('CREATE INDEX IF NOT EXISTS ask_history ON turns(session)');
  }

  private history({ session, sources, key, allowed }: Pick<ReturnType<typeof bind>, 'session' | 'sources' | 'key' | 'allowed'>, dependencies?: Set<string>): Line[] {
    // Old rows have only a one-way hash. Attach references only on an exact
    // authorized match; never infer the ask from text or a shared thread.
    this.db.prepare('UPDATE turns SET session=?,refs=? WHERE session IS NULL AND binding=?').run(session, JSON.stringify(sources), key);
    const rows = this.db.prepare('SELECT question,answer,submitted,completed,refs,shown FROM turns WHERE session=? AND completed IS NOT NULL ORDER BY rowid').all(session) as
      { question: string; answer: string; submitted: number; completed: number; refs: string; shown: string | null }[];
    return rows.flatMap(row => {
      const refs: string[] = JSON.parse(row.refs);
      if (!refs.every(ref => allowed.has(ref))) return [];
      // A follow-up can quote earlier evidence. Withhold dependent replies too
      // if access to any part of the supplied history is later revoked.
      for (const ref of refs) dependencies?.add(ref);
      return [
        { role: 'user', text: row.question, at: row.submitted, ...(row.shown && JSON.parse(row.shown)) },
        { role: 'agent', text: row.answer, at: row.completed },
      ];
    });
  }

  endCall(id: string) {
    this.calls.get(id)?.stop.abort();
    this.calls.delete(id);
  }

  private async inspect(ask: string | null, text?: string, shown?: ScreenMove, call?: string, screen?: Submission['screen']) {
    const topics = call && this.calls.get(call)?.topics;
    const related = new Set<string>();
    const initial = await this.service.readDiscussion(ask);
    this.stop.signal.throwIfAborted();
    const session = cueSourceHash(JSON.stringify([initial.generation, ask]));
    const previous = this.db.prepare('SELECT DISTINCT refs FROM turns WHERE session=? AND completed IS NOT NULL').all(session) as { refs: string }[];
    for (const row of previous) for (const ref of JSON.parse(row.refs)) related.add(ref);
    const own = initial.record.asks.find(a => a.id === ask);
    for (const s of [...(own?.sources ?? []), ...(own?.priorSources ?? [])]) related.delete(cueSourceKey(s));
    if (topics) for (const a of initial.record.asks) if (a.id !== ask && topics.has(a.id)) for (const s of a.sources) related.add(cueSourceKey(s));
    const view = related.size ? await this.service.readDiscussion(ask, related) : initial;
    this.stop.signal.throwIfAborted();
    const current = view.record.asks.find(a => a.id === ask);
    const bound = bind(view, ask, text !== undefined);
    const stale = new Set(view.staleSources.map(cueSourceKey));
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
    const subject = view.record.subjects.find(s => s.id === current?.subject);
    const priorities = activePriorities(view.record.priorities, Date.now()).slice(0, 5).map(p => p.text.slice(0, 200));
    const briefing = { screen, mode: call ? 'voice' : 'text', work: subject && 'title' in subject ? subject.title : undefined,
      source: current?.sources[0]?.thread, priorities, earlier };
    const excerpt = shown && selection(view, ask, shown);
    const context = current && text ? discussionContext(view, current, text, excerpt) : undefined;
    const binding = cueSourceHash(JSON.stringify([bound.binding, call, [...bound.allowed].sort(), earlier, priorities, briefing.work]));
    return { ...bound, binding, context, excerpt, briefing, revision: view.record.revision };
  }

  async read(ask: string | null): Promise<Line[]> {
    if (!validAsk(ask)) fail(400, 'Invalid discussion');
    this.stop.signal.throwIfAborted();
    return this.history(await this.inspect(ask));
  }

  async submit(input: unknown, signal?: AbortSignal, onDelta?: Discussion['onDelta']): Promise<Line[]> {
    const { id, ask, text, provider, generation, revision, shown, call, screen } = submission(input);
    const sessionCall = call ? this.calls.get(call) ?? { topics: new Map<string, string>(), stop: new AbortController() } : undefined;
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
        const view = await this.inspect(ask, text, shown, call, screen);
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
      const request = cueSourceHash(provider ? JSON.stringify({ provider, text, shown }) : shown ? JSON.stringify([text, shown]) : text);
      const old = this.db.prepare('SELECT binding,request,completed FROM turns WHERE id=?').get(id) as
        { binding: string; request: string; completed: number | null } | undefined;
      if (old) {
        if (old.binding !== key || old.request !== request || old.completed === null) changed();
        return this.history(before);
      }
      if (before.revision !== revision) changed();
      if (ask !== null && !before.touched) {
        await Promise.race([this.service.change(generation, revision, { kind: 'opened', id: ask }), cancelled]);
        active.throwIfAborted();
        await Promise.race([verify(), cancelled]);
        active.throwIfAborted();
      }
      const dependencies = new Set(sources);
      const history = this.history(before, dependencies).map(({ role, text, selection }) => ({ role, text, ...(selection && { selection }) }));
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
      const saved = this.db.prepare('UPDATE turns SET question=?,answer=?,completed=?,shown=? WHERE id=?')
        .run(text, answer, Date.now(), shown ? JSON.stringify({ shown, selection: before.excerpt }) : null, id);
      if (!saved.changes) changed();
      if (sessionCall && ask) {
        sessionCall.topics.delete(ask);
        sessionCall.topics.set(ask, key);
      }
      committed = true;
      return this.history(before);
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
