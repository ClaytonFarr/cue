import { AsyncLocalStorage } from 'node:async_hooks';
import type { modelJobs } from './model-jobs.ts';
import { navigation, resolveScreenRequest } from '../ui/lib/cue-screen.ts';
import type { DeckChoice } from './cue-ranking.ts';
import { CueStore, cueChange, cueSourceHash, cueSourceKey, type CueAsk, type CueRecord, type CueSavedReport, type CueSource } from './cue-store.ts';

/** A discussion inspection must start its own history read for each affected thread,
 * even when another request just warmed the shared cache. */
export const discussionReads = new AsyncLocalStorage<Set<string>>();

type Access = {
  check: () => void;
  /**
   * Exact currently authorized source text; undefined means unavailable, never empty evidence. A plain (not fresh) read
   * may answer with only the hash of that text from the helper's last good check of it.
   */
  source: (source: CueSource, fresh?: boolean) => Promise<string | { hash: string } | undefined>;
  /** Exact personal Puck ownership, independent of the bounded recent listing. */
  visit: (thread: string) => Promise<boolean>;
  resolved?: (ask: string) => void;
};
const hashOf = (body: string | { hash: string }) => typeof body === 'string' ? cueSourceHash(body) : body.hash;
const refused = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

// A matching message hash alone cannot authorize arbitrary extracted words.
// Match lastReply and followups: no hidden or non-text payloads in evidence.
function matchesReport(body: string | { hash: string }, text: string) {
  if (typeof body !== 'string') return false;
  let content;
  try { content = JSON.parse(body); } catch { return body === text; }
  if (!Array.isArray(content)) return body === text;
  const visible = content.filter(b => b?.type === 'text' && !b.hidden).map(b => b.text ?? '').join('\n\n');
  return visible === text || visible.trim() === text;
}

/** Shared by the authenticated helper and isolated fixtures. Storage alone never grants current source access. */
export class CueService {
  constructor(private store: CueStore, private access: Access) {}
  close() { this.store.close(); }
  // A generic message must not bypass review, even if evidence is hidden from the browser.
  hasPendingAsk(thread: string) {
    this.access.check();
    return this.store.read().asks.some(a => a.state !== 'resolved' &&
      [...a.sources, ...(a.pending?.sources ?? [])].some(s => s.thread === thread));
  }
  /** Helper-only delivery recovery. Expired evidence hides the ask from the browser, not the immutable sent words. */
  directionText(operation: string, recipient: string): string | undefined {
    this.access.check();
    return this.store.read().directions.flatMap(d => d.legs).find(l => l.operation === operation && l.destination === recipient)?.text;
  }
  receivedLegs(receipts: Map<string, string | null>) {
    this.access.check();
    const received = new Set<string>();
    if (receipts.size) for (const direction of this.store.read().directions) for (const leg of direction.legs) {
      if (receipts.get(leg.operation) === leg.destination) received.add(leg.operation);
    }
    return received;
  }
  private async inspect(record: CueRecord, fresh: boolean | ((ask: CueAsk) => boolean) = false, discussion?: string | null, related?: Set<string>) {
    this.access.check();
    const sources = new Map<string, CueSource>(), now = new Set<string>();
    for (const { thread, message, hash } of record.reports ?? []) {
      const s = { thread, message, hash };
      sources.set(cueSourceKey(s), s);
      if (fresh === true || related?.has(cueSourceKey(s))) now.add(cueSourceKey(s));
    }
    for (const a of record.asks) for (const s of [...a.sources, ...(a.pending?.sources ?? []), ...(a.priorSources ?? [])]) {
      sources.set(cueSourceKey(s), s);
      if (fresh === true || (typeof fresh === 'function' && fresh(a)) || related?.has(cueSourceKey(s))) now.add(cueSourceKey(s));
    }
    const staleSources: CueSource[] = [];
    const missing = new Set<string>();
    for (const s of sources.values()) {
      const body = await this.access.source(s, now.has(cueSourceKey(s)));
      this.access.check();
      if (body === undefined) missing.add(cueSourceKey(s));
      else if (hashOf(body) !== s.hash) staleSources.push(s);
    }
    const unavailable = { asks: [] as string[], visits: [] as string[], subjects: [] as string[] };
    const hiddenSubjects = new Set<string>();
    for (const a of record.asks) if ([...a.sources, ...(a.pending?.sources ?? [])].some(s => missing.has(cueSourceKey(s)))) {
      unavailable.asks.push(a.id); hiddenSubjects.add(a.subject);
    }
    for (const v of record.visits) if (v.thread) {
      const available = await this.access.visit(v.thread);
      this.access.check();
      if (!available) { unavailable.visits.push(v.id); hiddenSubjects.add(v.subject); }
    }
    unavailable.subjects = [...hiddenSubjects];
    // Keep reviewed revisions in the public record. Only the transcript's view
    // excludes edited prior evidence from the history it can quote to Puck.
    const stale = new Set(staleSources.map(cueSourceKey));
    // Unavailable markers are not writable subjects. Keep display labels out of saved metadata.
    const visible = { ...record,
      subjects: record.subjects.map(s => hiddenSubjects.has(s.id) ? { id: s.id, unavailable: true as const } : s),
      asks: record.asks.filter(a => !unavailable.asks.includes(a.id)).map(a => a.priorSources ? { ...a,
        priorSources: a.priorSources.filter(s => !missing.has(cueSourceKey(s)) && (discussion === undefined || !stale.has(cueSourceKey(s)))),
      } : a),
      ...(record.reports ? { reports: record.reports.filter(r => !missing.has(cueSourceKey(r))).map((r): CueSavedReport => {
        if (!r.ask || !unavailable.asks.includes(r.ask)) return r;
        const { ask, ...source } = r;
        return source;
      }) } : {}),
      visits: record.visits.filter(v => !unavailable.visits.includes(v.id)),
      directions: record.directions.filter(d => !unavailable.asks.includes(d.ask)),
    };
    const authorizedThreads = new Set(visible.visits.map(v => v.thread).filter(Boolean));
    visible.visits = visible.visits.map(v => ({ ...v, prior: v.prior.filter(t => authorizedThreads.has(t)) }));
    const visibleSources = new Set(visible.asks.flatMap(a => [...a.sources, ...(a.pending?.sources ?? [])]).map(cueSourceKey));
    // Invalidate displayed conversations without blocking answers on reviewed evidence.
    const stalePriorSources = visible.asks.flatMap(a => a.priorSources ?? []).map(cueSourceKey).filter(key => stale.has(key));
    const earlierReports = visible.reports?.filter(r => stale.has(cueSourceKey(r))).map(({ thread, message, hash }) => ({ thread, message, hash }));
    this.access.check();
    return { generation: this.store.generation, record: visible, staleSources: staleSources.filter(s => visibleSources.has(cueSourceKey(s))),
      ...(earlierReports?.length ? { earlierReports } : {}),
      ...(stalePriorSources.length ? { stalePriorSources } : {}), unavailable };
  }
  /** The browser can request a saved report or a priority preview, never supply model context. */
  async suggest(input: unknown, jobs: ReturnType<typeof modelJobs>, projects: () => Promise<{ projectId: string | null; projectName: string | null }[]>) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return refused(400, 'Invalid request.');
    const { generation, revision, source, request } = input as { generation: string; revision: number; source?: CueSource; request?: string };
    if (Object.keys(input).length !== 3 || !generation || !Number.isSafeInteger(revision)) return refused(400, 'Invalid request.');
    const check = () => {
      this.access.check();
      if (this.store.generation !== generation || this.store.read().revision !== revision) refused(409, 'Work changed. Review again.');
    };
    check();
    if (typeof request === 'string' && request.trim() && request.length <= 300 && jobs.available('priority', 'owner')) {
      const columns = async () => {
        const rows = await projects();
        check();
        const names = new Map<string, string>();
        for (const { projectId: id, projectName: name } of rows) {
          if (!id || !name) continue;
          if (names.has(id) && names.get(id) !== name) refused(409, 'Conflicting project names. Review again.');
          names.set(id, name);
        }
        return names;
      };
      const before = await columns();
      const draft = await jobs.draftPriority(request, Array.from(before, ([id, name]) => ({ id, name })), 'owner');
      if (draft) {
        const after = await columns();
        if (jobs.available('priority', 'owner') && before.size === after.size && [...before].every(([id, name]) => after.get(id) === name)) return draft;
      }
    } else if (source && [source.thread, source.message, source.hash].every(s => typeof s === 'string' && s) && jobs.available('evidence', 'owner')) {
      const key = cueSourceKey(source);
      const current = async () => {
        const view = await this.readDiscussion(null, new Set([key]));
        check();
        if (!view.earlierReports?.some(r => cueSourceKey(r) === key)) return view.record.reports?.find(r => cueSourceKey(r) === key);
      };
      const report = await current();
      const arranged = report && await jobs.arrangeEvidence(report, 'owner');
      if (arranged && await current() && jobs.available('evidence', 'owner')) return arranged;
    }
    return refused(409, 'No suggestion available. The original is unchanged.');
  }
  /** Resolve an explicit command against saved evidence, never client markup or a model reply. */
  async screen(input: unknown, deck?: () => Promise<Parameters<typeof navigation>[0]>) {
    if (deck && input && typeof input === 'object' && 'choice' in input) {
      const { ask, generation, revision, text, choice } = input as { ask: string | null; generation: string; revision: number; text: string; choice: DeckChoice | null };
      if (Object.keys(input).some(k => !['ask', 'generation', 'revision', 'text', 'choice'].includes(k)) ||
          !(ask === null || typeof ask === 'string' && ask) || typeof text !== 'string' || !Number.isSafeInteger(revision) || typeof generation !== 'string' ||
          (choice !== null && (!choice || typeof choice !== 'object' || Object.keys(choice).some(k => !['project', 'name', 'mode'].includes(k)) ||
            typeof choice.project !== 'string' || typeof choice.name !== 'string' || !['only', 'first'].includes(choice.mode))))
        return refused(400, 'Invalid navigation request.');
      const view = await deck();
      const target = navigation(view, ask, text, choice);
      if (!target || generation !== view.generation || revision !== view.record.revision) return refused(409, 'That view is unavailable. Refresh Cue.');
      if (target.ask !== null) {
        const fresh = await this.readDiscussion(target.ask);
        const item = fresh.record.asks.find(a => a.id === target.ask);
        if (fresh.generation !== generation || fresh.record.revision !== revision || !item || item.pending || fresh.unavailable.subjects.includes(item.subject) ||
            item.sources.some(s => fresh.staleSources.some(t => cueSourceKey(t) === cueSourceKey(s))))
          return refused(409, 'That ask changed. Review the update.');
      }
      return target;
    }
    if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['ask', 'source', 'generation', 'revision', 'text'].includes(k)))
      return refused(400, 'Invalid screen command.');
    const { ask, source, generation, revision, text } = input as { ask: string | null; source: CueSource; generation: string; revision: number; text: string };
    if ((ask !== null && typeof ask !== 'string') || !source || typeof source !== 'object' ||
        Object.keys(source).some(k => !['thread', 'message', 'hash'].includes(k)) ||
        ![source.thread, source.message, source.hash, generation, text].every(v => typeof v === 'string' && v && v.length <= 4000) || !Number.isSafeInteger(revision))
      return refused(400, 'Invalid screen command.');
    const changed = () => refused(409, 'That evidence changed or is unavailable. Review the report again.');
    const key = cueSourceKey(source);
    const view = await this.readDiscussion(ask, new Set([key]));
    const current = view.record.asks.find(a => a.id === ask);
    const report = view.record.reports?.find(r => cueSourceKey(r) === key);
    if (generation !== view.generation || revision !== view.record.revision ||
        (ask !== null && (!current || current.pending || (cueSourceKey(current.sources[0]) !== key && report?.ask !== ask) ||
          current.sources.some(s => view.staleSources.some(t => cueSourceKey(t) === cueSourceKey(s))))) ||
        view.earlierReports?.some(r => cueSourceKey(r) === key)) return changed();
    const body = report?.text ?? current?.show;
    const move = body && resolveScreenRequest({ message: source.message, revision: source.hash, text: body }, text);
    if (!move || move.action === 'clear') return refused(409, 'That target is unavailable or ambiguous. Try highlight "exact words" in block 3.');
    return move;
  }
  async readDiscussion(id: string | null, dependencies?: Set<string> | ((generation: string, asks: CueAsk[]) => Set<string>), retry = true): ReturnType<CueService['inspect']> {
    this.access.check();
    const record = this.store.read();
    // Resolve history references before fetching, so an ask and its follow-up
    // report in the same thread need only one fresh read per verification.
    const related = typeof dependencies === 'function' ? dependencies(this.store.generation, record.asks) : dependencies;
    const ask = record.asks.find(a => a.id === id);
    const threads = new Set([...(ask?.sources ?? []), ...(ask?.priorSources ?? [])].map(s => s.thread));
    for (const ref of related ?? []) threads.add(JSON.parse(ref)[0]);
    const view = await discussionReads.run(threads, () => this.inspect(record, a => a.id === id, id, related));
    this.access.check();
    // A second window may have changed a prior topic, even while discussing Home.
    const latest = this.store.read();
    if (latest.revision !== record.revision) {
      if (retry && JSON.stringify(latest.asks.find(a => a.id === id)) === JSON.stringify(ask))
        return this.readDiscussion(id, dependencies, false);
      refused(409, 'The discussion changed. Refresh Cue before continuing.');
    }
    return view;
  }
  /**
   * `fresh` re-reads sources now, for decisions that send: every source, or the sources of the asks it picks. Plain
   * reads may use a recent check. Re-reading every source at once is a burst of page reads that Amp rejects
   * (O 2026-12-08, the first live send), so a send re-reads only the asks it depends on.
   */
  async read(fresh: boolean | ((ask: CueAsk) => boolean) = false) { this.access.check(); return this.inspect(this.store.read(), fresh); }
  /** The same exact mutation envelope is used by both HTTP transports. Identity is never an input. */
  async update(input: unknown) {
    this.access.check();
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
        !Object.keys(input).every(k => ['generation', 'revision', 'change'].includes(k))) refused(400, 'Expected Cue generation, revision and change only');
    const value = input as { generation: string; revision: number; change: unknown };
    // Directions are written only with their delivery reservations (cue-direction.ts), never from a browser record edit.
    if ((value.change as any)?.kind === 'direction') refused(400, 'Directions are sent through their own route');
    // Settling follows Amp's own state of the work (cue-producer.ts, cueSettle), never a browser edit.
    if ((value.change as any)?.kind === 'settle') refused(400, 'Asks settle from the state of their work');
    const change = cueChange(value.change);
    if (change.kind === 'report' || (change.kind === 'ask' && ('provisional' in change || change.content.sources.length > 32 || change.content.sources.some(s => s.stop || s.dialog)))) refused(400, 'Only discovery can record work signals');
    if (typeof value.generation !== 'string' || !Number.isSafeInteger(value.revision) || value.revision < 0) refused(400, 'Invalid Cue generation or revision');
    return this.change(value.generation, value.revision, value.change);
  }
  async change(generation: string, revision: number, input: unknown) {
    this.access.check();
    if (generation !== this.store.generation) refused(409, 'Cue storage changed; reload and review the saved record');
    const change = cueChange(input);
    const before = await this.read();
    if (change.kind === 'subject' && before.unavailable.subjects.includes(change.subject.id)) refused(404, 'This subject history is unavailable; its saved title and project cannot be replaced');
    if ('id' in change && before.unavailable.asks.includes(change.id) && ['ask', 'opened', 'review', 'resolve', 'park', 'resume'].includes(change.kind)) refused(404, 'This ask source is unavailable; unrelated Cue work is still available');
    if (change.kind === 'seen' && !before.record.reports?.some(r => cueSourceKey(r) === cueSourceKey(change))) refused(404, 'Report revision is unavailable');
    if (change.kind === 'direction') {
      const ask = before.record.asks.find(a => a.id === change.direction.ask);
      if (!ask) refused(404, 'This ask source is unavailable; unrelated Cue work is still available');
      if (ask!.sources.some(s => before.staleSources.some(stale => JSON.stringify(stale) === JSON.stringify(s)))) refused(409, 'The evidence changed; refresh it before giving direction');
    }
    if (change.kind === 'visit') {
      const saved = this.store.read();
      if (saved.visits.some(v => v.subject === change.subject && before.unavailable.visits.includes(v.id))) refused(404, 'Recover access to this subject history before starting a new visit');
    }
    if (change.kind === 'ask' || change.kind === 'report') {
      for (const s of change.kind === 'ask' ? change.content.sources : [change.report]) {
        const body = await this.access.source(s, true);
        this.access.check();
        if (body === undefined || hashOf(body) !== s.hash || (change.kind === 'report' && !matchesReport(body, change.report.text)))
          refused(409, 'The proposed source changed or is unavailable');
      }
    }
    if (change.kind === 'bind-visit') {
      if (!await this.access.visit(change.thread)) refused(404, 'This is not an available personal Puck conversation');
      this.access.check();
    }
    if (change.kind === 'review' || change.kind === 'resolve') {
      const ask = before.record.asks.find(a => a.id === change.id);
      const sources = change.kind === 'review' ? ask?.pending?.sources : ask?.sources;
      if (sources?.some(s => before.staleSources.some(stale => JSON.stringify(stale) === JSON.stringify(s)))) refused(409, 'The evidence changed; refresh it before answering');
    }
    this.access.check();
    const record = this.store.change(revision, change);
    if (change.kind === 'resolve' || change.kind === 'settle') this.access.resolved?.(change.id);
    // No asynchronous gap between the final epoch check and local commit.
    return this.inspect(record);
  }
}
