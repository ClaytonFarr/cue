/**
 * Keeps the reader's place across the reload after a UI deploy: which folds are open and where each scrolled list
 * stands. Typed text survives on its own (kept per composer). Saved to sessionStorage just before the reload and
 * read once on the next load of the same URL.
 *
 * Markup: an element with `data-keep="<key>"` is a fold (a <details>, or a button with aria-expanded); components
 * start it open when `reopened(key)`. A scroll container has `data-keep-scroll="<key>"`; its children with
 * `data-anchor="<key>"` let the position come back by content, not pixels, since content above can change height.
 */
const KEY = 'amc:reload-place';
type Spot = { top: number; atEnd: boolean; anchor: string | null; offset: number };
type Place = { url: string; at: number; open: string[]; scroll: Record<string, Spot> };

const saved: Place | null = (() => {
  try {
    const p = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Place | null;
    sessionStorage.removeItem(KEY);
    return p && p.url === location.href && Date.now() - p.at < 120_000 ? p : null;
  } catch {
    return null;
  }
})();
const open = new Set(saved?.open ?? []);

export const reopened = (key: string) => open.has(key);

export function spot(el: HTMLElement): Spot {
  const top = el.getBoundingClientRect().top;
  const first = [...el.querySelectorAll<HTMLElement>('[data-anchor]')].find((a) => a.getBoundingClientRect().bottom > top);
  return {
    top: el.scrollTop,
    atEnd: el.scrollHeight - el.scrollTop - el.clientHeight < 80,
    anchor: first?.dataset.anchor ?? null,
    offset: first ? first.getBoundingClientRect().top - top : 0,
  };
}

export function reloadKeepingPlace() {
  const folds = [...document.querySelectorAll<HTMLElement>('[data-keep]')].filter((e) => (e instanceof HTMLDetailsElement ? e.open : e.getAttribute('aria-expanded') === 'true'));
  const scroll: Record<string, Spot> = {};
  for (const el of document.querySelectorAll<HTMLElement>('[data-keep-scroll]')) scroll[el.dataset.keepScroll!] = spot(el);
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ url: location.href, at: Date.now(), open: folds.map((e) => e.dataset.keep!), scroll } satisfies Place));
  } catch {}
  location.reload();
}

/** The saved position of a scroll container, once: later calls return null, so a new chat starts fresh. */
export function takeScroll(key: string): Spot | null {
  const s = saved?.scroll[key] ?? null;
  if (saved) delete saved.scroll[key];
  return s;
}

/**
 * Puts the container back at its saved spot, by anchor when it exists, else by pixels. Call it on a few frames:
 * an anchor rendered lazily (`content-visibility: auto`) has an estimated height until it is on screen, so the
 * first call (`first`) brings its top into view to render it, and later calls apply the saved offset.
 */
export function restoreScroll(el: HTMLElement, s: Spot, first = false) {
  if (s.atEnd) return void (el.scrollTop = el.scrollHeight);
  const a = s.anchor ? el.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(s.anchor)}"]`) : null;
  if (a) el.scrollTop += a.getBoundingClientRect().top - el.getBoundingClientRect().top - (first ? 0 : s.offset);
  else el.scrollTop = s.top;
}
