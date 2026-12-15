/** Pages renew visibility every ten seconds. A closed tab cannot keep the helper at the visible rate. */
export class CueClock {
  private pages = new Map<string, { at: number; every: number }>();
  private last = -Infinity;
  private timer?: NodeJS.Timeout;
  constructor(private check: () => void) {}

  page(id: string, every: number) {
    if (every) this.pages.set(id, { at: Date.now(), every });
    else this.pages.delete(id);
    this.tick();
  }
  tick = () => {
    clearTimeout(this.timer);
    const now = Date.now();
    let interval = 300_000;
    for (const [id, page] of this.pages) {
      if (now - page.at >= 25_000) this.pages.delete(id);
      else interval = Math.min(interval, page.every);
    }
    if (now - this.last >= interval) {
      this.last = now;
      this.check();
    }
    this.timer = setTimeout(this.tick, this.last + interval - now);
    this.timer.unref();
  };
  stop = () => clearTimeout(this.timer);
}
