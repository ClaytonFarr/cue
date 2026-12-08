import { Marked } from 'marked';
import { ago, api, BASE } from './api.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const THREAD = /^https:\/\/ampcode\.com\/threads\/(T-[0-9a-f-]{36})(?:[?#].*)?$/i;
const ARTIFACT = /^https:\/\/ampcode\.com\/artifacts\/(?:[^/]+\/)*([a-z0-9-]+?)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[?#].*)?$/i;
/** Chip icons: Lucide monitor, archive and file-text, drawn like Icon.svelte (same viewBox; stroke from app.css). ICON_ARCHIVED is Icon.svelte's archive path. */
const icon = (d: string) => `<svg class="icon" width="13" height="13" viewBox="-1.5 -1.5 27 27" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const ICON_THREAD = icon('M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4');
const ICON_ARCHIVED = '<path d="M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/>';
const ICON_DOC = icon('M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM14 2v5a1 1 0 0 0 1 1h5M10 9H8M16 13H8M16 17H8');

/** Link text that is only the URL itself (or the thread ID): the chip shows a title instead. */
const bare = (text: string, href: string, id?: string) => {
  const t = text.trim();
  return t === href || t === href.replace(/^https?:\/\//, '') || (id !== undefined && t === id);
};

/** Image source: Amp's private attachments go through the client's server, which holds the token. */
export function imageSrc(href: string) {
  const url = href.split('#')[0];
  if (url.startsWith('https://ampcode.com/user-content/attachments/')) return `${BASE}api/media?url=${encodeURIComponent(url)}`;
  return /^https?:/i.test(url) ? url : '';
}

/** Markdown to HTML. Raw HTML in the source is shown as text; links open outside the app, except links to threads. */
const md = new Marked({
  gfm: true,
  // Amp keeps single line breaks (links on their own lines stack).
  breaks: true,
  // Columns of numbers align right, as in Amp, when the table sets no alignment.
  walkTokens(t: any) {
    if (t.type !== 'table') return;
    t.align = t.align.map((a: string | null, i: number) => {
      if (a) return a;
      const cells = t.rows.map((r: any[]) => (r[i]?.text ?? '').trim()).filter(Boolean);
      return cells.length && cells.every((c: string) => /^[-+−]?[$€£]?[\d.,]+\s*(%|ms|s|x|mm|px)?$/.test(c)) ? 'right' : null;
    });
    t.header.forEach((h: any, i: number) => (h.align = t.align[i]));
    for (const r of t.rows) r.forEach((c: any, i: number) => (c.align = t.align[i]));
  },
  renderer: {
    html: ({ text }) => esc(text),
    link({ href, title, tokens, text }) {
      const t = THREAD.exec(href);
      if (t) {
        const label = bare(text, href, t[1]) ? `<span data-title-for="${t[1]}">Thread</span>` : this.parser.parseInline(tokens);
        return `<a class="chip" data-thread-id="${t[1]}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${ICON_THREAD}<span>${label}</span></a>`;
      }
      const a = ARTIFACT.exec(href);
      if (a) {
        const slug = a[1].replace(/-/g, ' ');
        const label = bare(text, href) ? esc(slug.charAt(0).toUpperCase() + slug.slice(1)) : this.parser.parseInline(tokens);
        return `<a class="chip" data-artifact href="${esc(href)}" target="_blank" rel="noopener noreferrer">${ICON_DOC}<span>${label}</span></a>`;
      }
      const safe = /^(https?:|mailto:|#)/i.test(href) ? href : '#';
      const inner = this.parser.parseInline(tokens);
      return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`;
    },
    image({ href, text }) {
      const src = imageSrc(href);
      if (!src) return esc(text || 'image');
      // Amp puts the image's size in the URL fragment; use it so the layout does not jump as images load.
      const frag = new URLSearchParams(href.split('#')[1] ?? '');
      const w = Number(frag.get('amp-media-width')) || 0;
      const h = Number(frag.get('amp-media-height')) || 0;
      const size = w && h ? ` width="${w}" height="${h}"` : '';
      return `<a class="inline-img" href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="${esc(text || 'Image')}"${size} loading="lazy" /></a>`;
    },
  },
});

/** Rendered HTML by source, so reopening a chat or replacing its state does not parse every message again. */
const cache = new Map<string, string>();
let cached = 0;

export function markdown(src: string) {
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  // Suggested replies show as buttons above the composer (suggestedReplies below), not in the text.
  const clean = (src ?? '').replace(/<suggested-replies>[\s\S]*?(<\/suggested-replies>|$)/g, '').trimEnd();
  const html = (md.parse(clean, { async: false }) as string)
    // Wide tables scroll inside their own box instead of widening the column.
    .replace(/<table>/g, '<div class="table-wrap"><table>')
    .replace(/<\/table>/g, '</table></div>')
    // A paragraph that is only one thread link is a card with the thread's state, as in Amp; links inside text stay chips.
    .replace(/<p>(<a class="chip)(" data-thread-id="[^"]+"[^>]*>)((?:(?!<a |<\/p>)[\s\S])*?)<\/a><\/p>/g, '<p class="card-p">$1 card$2$3<span class="card-meta" data-card-meta></span><span class="card-time" data-card-time></span></a></p>');
  // Streaming text adds an entry per chunk, so cap the total size.
  if (cached > 8_000_000) (cache.clear(), (cached = 0));
  cache.set(src, html);
  cached += src.length + html.length;
  return html;
}

type Info = { title: string; space: boolean; archived: boolean; state: string | null; status: string | null; commits: number | null; updatedAt: string | null };
/** Thread titles and kinds for chips, fetched in batches, once per thread. */
const infos = new Map<string, Promise<Info | undefined>>();
export function purgeMarkdownCaches() { cache.clear(); cached = 0; infos.clear(); }
function load(ids: string[]) {
  const want = [...new Set(ids)].filter((id) => !infos.has(id));
  if (!want.length) return;
  const p: Promise<Record<string, Info>> = api('titles', { ids: want })
    .catch(() => ({}));
  for (const id of want) infos.set(id, p.then((m) => m[id]));
}
export function threadInfo(id: string) {
  load([id]);
  return infos.get(id)!;
}

/** Fills thread chips under `root`: titles for chips whose link text was a bare URL, and a Space mark. */
export function fillChipTitles(root: HTMLElement) {
  const chips = [...root.querySelectorAll<HTMLElement>('a[data-thread-id]:not([data-filled])')];
  if (!chips.length) return;
  load(chips.map((c) => c.dataset.threadId!));
  for (const c of chips) {
    c.dataset.filled = '1';
    infos.get(c.dataset.threadId!)!.then((info) => {
      if (!info || !c.isConnected) return;
      const label = c.querySelector<HTMLElement>('[data-title-for]');
      if (label && info.title) label.textContent = info.title;
      if (info.space) c.dataset.space = '1';
      if (info.archived) {
        c.dataset.archived = '1';
        const icon = c.querySelector('svg');
        if (icon) icon.innerHTML = ICON_ARCHIVED;
      }
      const meta = c.querySelector<HTMLElement>('[data-card-meta]');
      if (meta) meta.textContent = cardMeta(info);
      const when = c.querySelector<HTMLElement>('[data-card-time]');
      if (when) when.textContent = ago(info.updatedAt);
    });
  }
}

/** Amp's `<suggested-replies>` block: one reply per line, up to two. A **bold** start is the button label; the rest shows on hover. */
export function suggestedReplies(src: string) {
  const m = /<suggested-replies>([\s\S]*?)<\/suggested-replies>/.exec(src ?? '');
  if (!m) return [];
  return m[1]
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .map((l) => ({ label: /\*\*(.+?)\*\*/.exec(l)?.[1] ?? l, text: l.replace(/\*\*/g, '') }));
}

/** A thread card's second line, in Amp's words: "Idle · 5 commits landed · <status>", "Shipped · 1 commit landed · Archived". */
export function cardMeta(i: Info) {
  const n = i.commits ?? 0;
  const state = i.archived ? (n ? 'Shipped' : null) : i.state === 'idle' ? 'Idle' : i.state ? 'Working' : null;
  const parts = [state, n ? `${n} commit${n === 1 ? '' : 's'} landed` : null, i.archived ? 'Archived' : i.status];
  return parts.filter(Boolean).join(' · ');
}
