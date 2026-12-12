import { randomUUID } from 'node:crypto';
import type { CueService } from './cue-service.ts';
import { cueOpenAsks, cuePressing, cueSourceKey, type CueSource } from './cue-store.ts';

type Read = Awaited<ReturnType<CueService['read']>>;
export function ranked(read: Read, pins: ReadonlySet<string>, now = Date.now(), inactive: ReadonlySet<string> = new Set()) {
  const directions = read.record.directions.filter(d => !d.legs.length || d.legs.some(l => !inactive.has(l.operation)));
  const deck = cueOpenAsks({ ...read.record, directions }, now, pins).map(a => ({ id: a.id, urgent: cuePressing(a, now) }));
  return { ...read, deck };
}

type WindowLease = {
  visible: boolean; mac: boolean;
  send: (event: 'cue-gap' | 'cue-urgent', token: string | null) => void;
};

/** One interruption per newly urgent ask, not per check, view or browser. No work identifiers leave here. */
export class CueUrgency {
  private previous?: Set<string>;
  private baseline = new Set<string>();
  private pending = new Set<string>();
  private windows = new Set<WindowLease>();
  private offers = new Map<string, { window: WindowLease; ready: boolean; focused: boolean; sequence: number }>();
  private settle?: NodeJS.Timeout;
  private offeredTo?: WindowLease;
  private observation = 0;
  constructor(private refresh: () => Promise<boolean>) {}

  observe(read: ReturnType<typeof ranked>, readings: CueSource[] = []) {
    this.observation++;
    // The first discovery and its deferred writing batch are history, not arrivals.
    const waiting = new Set(readings.map(cueSourceKey));
    if (!this.previous) this.baseline = waiting;
    const urgent = new Set(read.deck.filter(a => a.urgent).map(a => a.id));
    const stale = new Set(read.staleSources.map(cueSourceKey));
    for (const a of read.record.asks) {
      if (!urgent.has(a.id)) continue;
      const sources = (a.pending ?? a).sources;
      if (sources.some(s => stale.has(cueSourceKey(s)))) { this.pending.delete(a.id); continue; }
      if (this.previous && !this.previous.has(a.id) && !sources.every(s => this.baseline.has(cueSourceKey(s)))) this.pending.add(a.id);
    }
    for (const key of this.baseline) if (!waiting.has(key)) this.baseline.delete(key);
    for (const id of this.pending) if (!urgent.has(id)) this.pending.delete(id);
    // Source recovery is not a new arrival.
    this.previous = new Set([...urgent, ...read.unavailable.asks]);
    if (!this.pending.size) this.finish();
    else if (!this.offers.size) for (const w of this.windows) this.offer(w);
    else if (!this.settle) this.schedule(); // Retry a failed recheck on the next good observation.
  }

  private offer(window: WindowLease) {
    const token = randomUUID();
    this.offers.set(token, { window, ready: false, focused: false, sequence: 0 });
    window.send('cue-gap', token);
  }
  connect(window: WindowLease) {
    this.windows.add(window);
    if (this.pending.size) this.offer(window);
    return () => {
      this.windows.delete(window);
      if (this.offeredTo === window) this.offeredTo = undefined;
      for (const [key, offer] of this.offers) if (offer.window === window) this.offers.delete(key);
      this.schedule();
    };
  }
  gap(token: string, sequence: number, ready: boolean, focused: boolean, displayed?: boolean) {
    const offer = this.offers.get(token);
    if (offer && offer.window === this.offeredTo && displayed !== undefined) {
      if (displayed) return this.finish();
      this.offeredTo = undefined;
      if (sequence <= offer.sequence) return this.schedule();
    }
    if (!offer || !Number.isSafeInteger(sequence) || sequence <= offer.sequence) return;
    offer.sequence = sequence;
    offer.ready = ready;
    offer.focused = focused;
    this.schedule();
  }
  private schedule() {
    // Visibility changes replace the stream. Let the new window register before choosing a hidden Mac.
    clearTimeout(this.settle);
    this.settle = undefined;
    if (this.offeredTo || !this.target()) return;
    const timer = this.settle = setTimeout(async () => {
      // A long call may have resolved the very ask that prompted this notice.
      const before = this.observation;
      const fresh = await this.refresh();
      if (this.settle !== timer) return;
      this.settle = undefined;
      if (!fresh && before !== this.observation) return this.schedule();
      const target = this.target();
      if (fresh && target) {
        this.offeredTo = target.window;
        target.window.send('cue-urgent', null);
      }
    }, 300).unref();
  }
  private target() {
    const all = [...this.offers.values()];
    if (!all.length || all.some(o => !o.ready)) return;
    return all.find(o => o.window.visible && o.focused) ?? all.find(o => o.window.visible) ?? all.find(o => o.window.mac);
  }
  private finish() {
    clearTimeout(this.settle);
    this.settle = undefined;
    this.offeredTo = undefined;
    this.pending.clear();
    for (const { window } of this.offers.values()) window.send('cue-gap', null);
    this.offers.clear();
  }
}

/** Each visible window holds a lease. Closing the last stream slows checks without stopping them. */
export class CueLoop {
  private windows = 0;
  private failed = 0;
  private running?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private lastStart = -Infinity;
  constructor(public interval: number, private check: () => Promise<void>, private now = Date.now) {}
  get delay() { return Math.min(300_000, (this.windows ? this.interval : 300_000) * 2 ** this.failed); }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.stopped && !this.running) {
      this.timer = setTimeout(() => void this.run(), Math.max(0, this.lastStart + this.delay - this.now())).unref();
    }
  }
  setInterval(ms: number) {
    if (![30_000, 60_000, 300_000].includes(ms)) throw Object.assign(new Error('Invalid check interval'), { status: 400 });
    this.interval = ms;
    this.schedule();
  }
  visible() {
    if (++this.windows === 1) void this.run();
    return () => { this.windows--; this.schedule(); };
  }
  run() {
    if (this.running || this.stopped) return this.running;
    clearTimeout(this.timer);
    this.lastStart = this.now();
    this.running = this.check().then(() => { this.failed = 0; }, () => { this.failed = Math.min(4, this.failed + 1); })
      .finally(() => { this.running = undefined; this.schedule(); });
    return this.running;
  }
  stop() { this.stopped = true; clearTimeout(this.timer); }
}
