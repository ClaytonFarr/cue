import { CueStore, cueChange, cueSourceHash, type CueAsk, type CueRecord, type CueSource } from './cue-store.ts';
import { reportBlocks } from './cue-producer.ts';

type SourceCheck = { hash: string; blocks?: string[] };
const blockHash = (text: string) => cueSourceHash(JSON.stringify(text));
export const blockHashes = (content: unknown) => reportBlocks(content).map(b => blockHash(b.text));
function checkedBlocks(body: string | SourceCheck) {
  if (typeof body !== 'string') return body.blocks ?? [];
  // A legacy plain source has no structured text parts to quote.
  try { return blockHashes(JSON.parse(body)); } catch { return []; }
}

type Access = {
  check: () => void;
  /**
   * Exact currently authorized source text; undefined means unavailable, never empty evidence. A plain (not fresh) read
   * may answer with only the hash of that text from the helper's last good check of it.
   */
  source: (source: CueSource, fresh?: boolean) => Promise<string | SourceCheck | undefined>;
  /** Exact personal Puck ownership, independent of the bounded recent listing. */
  visit: (thread: string) => Promise<boolean>;
};
const hashOf = (body: string | { hash: string }) => typeof body === 'string' ? cueSourceHash(body) : body.hash;
const refused = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };

/** Shared by the authenticated helper and isolated fixtures. Storage alone never grants current source access. */
export class CueService {
  constructor(private store: CueStore, private access: Access) {}
  close() { this.store.close(); }
  get generation() { this.access.check(); return this.store.generation; }
  revision() { this.access.check(); return this.store.read().revision; }
  get inlineOperations() { this.access.check(); return this.store.inlineOperations; }
  migrateIntents(safe: Set<string>) {
    this.access.check();
    this.store.migrateIntents(safe);
  }
  opened(id: string) {
    this.access.check();
    this.store.opened(id);
  }
  private async inspect(record: CueRecord, fresh: boolean | ((ask: CueAsk) => boolean) = false) {
    this.access.check();
    const sources = new Map<string, CueSource>(), now = new Set<string>();
    for (const a of record.asks) for (const s of [...a.sources, ...(a.pending?.sources ?? [])]) {
      sources.set(JSON.stringify(s), s);
      if (fresh === true || (typeof fresh === 'function' && fresh(a))) now.add(JSON.stringify(s));
    }
    const staleSources: CueSource[] = [];
    const missing = new Set<string>();
    const blocks = new Map<string, string[]>();
    for (const s of sources.values()) {
      const body = await this.access.source(s, now.has(JSON.stringify(s)));
      this.access.check();
      if (body === undefined) missing.add(JSON.stringify(s));
      else if (hashOf(body) !== s.hash) staleSources.push(s);
      else blocks.set(JSON.stringify(s), checkedBlocks(body));
    }
    // Older records could contain arbitrary show text. Suppress it in the read, never rewrite history.
    for (const ask of record.asks) for (const content of [ask, ask.pending]) {
      if (content?.show && !blocks.get(JSON.stringify(content.sources[0]))?.includes(blockHash(content.show))) delete content.show;
    }
    const unavailable = { asks: [] as string[], visits: [] as string[], subjects: [] as string[] };
    const hiddenSubjects = new Set<string>();
    for (const a of record.asks) if ([...a.sources, ...(a.pending?.sources ?? [])].some(s => missing.has(JSON.stringify(s)))) {
      unavailable.asks.push(a.id); hiddenSubjects.add(a.subject);
    }
    for (const v of record.visits) if (v.thread) {
      const available = await this.access.visit(v.thread);
      this.access.check();
      if (!available) { unavailable.visits.push(v.id); hiddenSubjects.add(v.subject); }
    }
    unavailable.subjects = [...hiddenSubjects];
    // Unavailable markers are not writable subjects. Keep display labels out of saved metadata.
    const visible = { ...record,
      subjects: record.subjects.map(s => hiddenSubjects.has(s.id) ? { id: s.id, unavailable: true as const } : s),
      asks: record.asks.filter(a => !unavailable.asks.includes(a.id)),
      visits: record.visits.filter(v => !unavailable.visits.includes(v.id)),
      directions: record.directions.filter(d => !unavailable.asks.includes(d.ask)),
    };
    const authorizedThreads = new Set(visible.visits.map(v => v.thread).filter(Boolean));
    visible.visits = visible.visits.map(v => ({ ...v, prior: v.prior.filter(t => authorizedThreads.has(t)) }));
    const visibleSources = new Set(visible.asks.flatMap(a => [...a.sources, ...(a.pending?.sources ?? [])]).map(s => JSON.stringify(s)));
    this.access.check();
    const provisional = this.store.provisional().filter(id => visible.asks.some(a => a.id === id));
    return { generation: this.store.generation, record: visible, provisional, staleSources: staleSources.filter(s => visibleSources.has(JSON.stringify(s))), unavailable };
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
    if (typeof value.generation !== 'string' || !Number.isSafeInteger(value.revision) || value.revision < 0) refused(400, 'Invalid Cue generation or revision');
    return this.change(value.generation, value.revision, value.change);
  }
  async change(generation: string, revision: number, input: unknown, phase?: 'flag' | 'reading') {
    this.access.check();
    if (generation !== this.store.generation) refused(409, 'Cue storage changed; reload and review the saved record');
    const change = cueChange(input);
    const before = await this.read();
    if (change.kind === 'subject' && before.unavailable.subjects.includes(change.subject.id)) refused(404, 'This subject history is unavailable; its saved title and project cannot be replaced');
    if ('id' in change && before.unavailable.asks.includes(change.id) && ['ask', 'review', 'resolve', 'park', 'resume'].includes(change.kind)) refused(404, 'This ask source is unavailable; unrelated Cue work is still available');
    if (change.kind === 'direction') {
      const ask = before.record.asks.find(a => a.id === change.direction.ask);
      if (!ask) refused(404, 'This ask source is unavailable; unrelated Cue work is still available');
      if (ask!.sources.some(s => before.staleSources.some(stale => JSON.stringify(stale) === JSON.stringify(s)))) refused(409, 'The evidence changed; refresh it before giving direction');
    }
    if (change.kind === 'visit') {
      const saved = this.store.read();
      if (saved.visits.some(v => v.subject === change.subject && before.unavailable.visits.includes(v.id))) refused(404, 'Recover access to this subject history before starting a new visit');
    }
    if (change.kind === 'ask') {
      for (const s of change.content.sources) {
        const body = await this.access.source(s, true);
        this.access.check();
        if (body === undefined || hashOf(body) !== s.hash) refused(409, 'The proposed ask source changed or is unavailable');
        if (s === change.content.sources[0] && change.content.show &&
            (typeof body !== 'string' || !checkedBlocks(body).includes(blockHash(change.content.show)))) {
          refused(409, 'The block does not match the cited report');
        }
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
    const record = this.store.change(revision, change, Date.now(), phase);
    // No asynchronous gap between the final epoch check and local commit.
    return this.inspect(record);
  }
}
