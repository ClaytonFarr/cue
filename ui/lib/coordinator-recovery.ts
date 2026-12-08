import { BASE } from './api.ts';
import { pretending } from './demo-states.ts';
import type { CoordinatorRead } from './coordinator.ts';
import type { spot } from './keep.ts';

export type DraftSelection = { start: number; end: number; direction: 'forward' | 'backward' | 'none' };
export type TopicDraft = { text: string; selection: DraftSelection | null; place: ReturnType<typeof spot> | null };
export type SavedSource = { thread: string; message: string };
type Recovery = { lastTopic: string | null; drafts: Record<string, TopicDraft>; earlier: Record<string, TopicDraft[]>; saved: SavedSource[]; sources: Record<string, SavedSource | null> };
export const topicId = (s: unknown): s is string => typeof s === 'string' && /^T-[\w-]+$/.test(s);
const messageId = (s: unknown): s is string => typeof s === 'string' && /^M-[\w-]+$/.test(s);
export function topicDraft(value: any): TopicDraft | null {
  if (typeof value?.text !== 'string') return null;
  const s = value.selection;
  const p = value.place;
  return { text: value.text, selection: s && Number.isSafeInteger(s.start) && s.start >= 0 && Number.isSafeInteger(s.end) && s.end >= s.start && ['forward', 'backward', 'none'].includes(s.direction) ? s : null,
    place: p && Number.isFinite(p.top) && p.top >= 0 && typeof p.atEnd === 'boolean' && (p.anchor === null || typeof p.anchor === 'string') && Number.isFinite(p.offset) ? p : null };
}

/** Only authored draft text and exact saved IDs, never source bodies or credentials. */
export class CoordinatorRecovery {
  readonly key: string;
  private data: Recovery = { lastTopic: null, drafts: {}, earlier: {}, saved: [], sources: {} };
  private writable = true;
  private stopped = false;
  constructor(read: CoordinatorRead, private onerror: (message: string) => void) {
    this.key = `amc:coordinator:v1:${JSON.stringify([BASE, new URLSearchParams(location.search).get('embedded') === '1', read.helperId, read.scope.kind, read.scope.ownerId])}`;
    try {
      const raw = localStorage.getItem(this.key);
      if (raw) {
        const saved = JSON.parse(raw);
        if (!saved || !Array.isArray(saved.saved) || !saved.drafts || typeof saved.drafts !== 'object') throw new Error();
        const drafts: Record<string, TopicDraft> = {};
        const earlier: Record<string, TopicDraft[]> = {};
        for (const [id, value] of Object.entries(saved.drafts)) {
          if (id !== 'fresh' && !topicId(id)) continue;
          const draft = topicDraft(value);
          if (draft) drafts[id] = draft;
        }
        for (const [id, values] of Object.entries(saved.earlier ?? {})) {
          if ((id === 'fresh' || topicId(id)) && Array.isArray(values)) earlier[id] = values.map(topicDraft).filter((d): d is TopicDraft => d !== null);
        }
        const sources: Recovery['sources'] = {};
        for (const [id, source] of Object.entries(saved.sources ?? {}) as [string, SavedSource | null][]) {
          if ((id === 'fresh' || topicId(id)) && (source === null || (topicId(source?.thread) && messageId(source?.message)))) sources[id] = source;
        }
        this.data = { lastTopic: topicId(saved.lastTopic) || saved.lastTopic === 'fresh' ? saved.lastTopic : null, drafts, earlier, sources,
          saved: saved.saved.filter((s: SavedSource) => topicId(s?.thread) && messageId(s?.message)) };
      }
    } catch { this.unavailable(); }
  }
  private unavailable() {
    this.writable = false;
    this.onerror('Browser recovery is unavailable. Drafts and saved sources stay in this tab only.');
  }
  private save() {
    // A demo state (developer only) never changes the person's saved coordinator drafts.
    if (!this.writable || this.stopped || pretending()) return;
    try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch { this.unavailable(); }
  }
  get lastTopic() { return this.data.lastTopic; }
  select(id: string) { if (this.stopped) return; this.data.lastTopic = id; this.save(); }
  read(id: string): TopicDraft | null { return this.stopped ? null : this.data.drafts[id] ?? null; }
  write(id: string, draft: TopicDraft) { if (this.stopped) return; this.data.drafts[id] = draft; this.save(); }
  earlier(id: string) { return this.stopped ? [] : [...(this.data.earlier[id] ?? [])]; }
  retain(id: string, draft: TopicDraft) {
    if (this.stopped) return;
    const earlier = this.data.earlier[id] ??= [];
    if (!earlier.some(d => JSON.stringify(d) === JSON.stringify(draft))) earlier.push(draft);
    this.save();
  }
  saved() { return this.stopped ? [] : [...this.data.saved]; }
  source(id: string) { return this.stopped ? null : this.data.sources[id] ?? null; }
  setSource(id: string, source: SavedSource | null) { if (this.stopped) return; this.data.sources[id] = source; this.save(); }
  toggle(source: SavedSource) {
    if (this.stopped) return;
    const has = this.data.saved.some(s => s.thread === source.thread && s.message === source.message);
    this.data.saved = has ? this.data.saved.filter(s => s.thread !== source.thread || s.message !== source.message) : [...this.data.saved, source];
    this.save();
  }
  purge() {
    this.stopped = true;
    this.data = { lastTopic: null, drafts: {}, earlier: {}, saved: [], sources: {} };
    try { localStorage.removeItem(this.key); } catch { /* The browser may deny storage; no protected payload is retained in memory. */ }
  }
}
