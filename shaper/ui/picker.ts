/** Picks an element in the preview frame (same origin) and describes it in element context v1 (docs/archive/element-context.md). */

import type { PickedElement } from '../core/element-context.ts';

export type { PickedElement };

const own = (e: Element) => [...e.classList].filter((c) => !c.startsWith('svelte-')).slice(0, 2);
const short = (e: Element) => e.tagName.toLowerCase() + (e.id ? `#${e.id}` : '') + own(e).map((c) => `.${c}`).join('');

function segment(e: Element) {
  if (e.id) return `${e.tagName.toLowerCase()}#${CSS.escape(e.id)}`;
  let s = e.tagName.toLowerCase() + own(e).map((c) => `.${CSS.escape(c)}`).join('');
  const p = e.parentElement;
  if (p) {
    const same = [...p.children].filter((c) => c.tagName === e.tagName);
    if (same.length > 1) s += `:nth-of-type(${same.indexOf(e) + 1})`;
  }
  return s;
}

function selector(el: Element) {
  const parts: string[] = [];
  for (let e: Element | null = el; e && e.tagName !== 'HTML' && e.tagName !== 'BODY' && parts.length < 6; e = e.parentElement) {
    parts.unshift(segment(e));
    if (e.id) break;
  }
  return parts.join(' > ');
}

function structure(el: Element) {
  const p = el.parentElement;
  const siblings = p ? [...p.children].slice(0, 12).map((c) => (c === el ? `[${short(c)}]` : short(c))).join(' ') : '';
  const html = el.outerHTML.replace(/\s+/g, ' ');
  return `${p ? short(p) : ''} > ${siblings}\n   Element: ${html.length > 300 ? html.slice(0, 300) + '…' : html}`;
}

/** Svelte dev builds put the source location on elements; a hint only. */
function svelteLoc(el: Element) {
  for (let e: any = el; e; e = e.parentElement) {
    const loc = e.__svelte_meta?.loc;
    if (loc) return { file: loc.file, line: loc.line, column: loc.column };
  }
  return null;
}

function describe(el: Element, win: Window): PickedElement {
  const text = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim().replace(/\s+/g, ' ');
  const search = new URLSearchParams(win.location.search);
  search.delete('embedded');
  const q = search.toString();
  return {
    text: text.length > 200 ? text.slice(0, 200) + '…' : text,
    selector: selector(el),
    structure: structure(el),
    route: win.location.pathname.replace(/^\/preview\/[^/]+/, '') + (q ? `?${q}` : '') + win.location.hash,
    loc: svelteLoc(el),
  };
}

/** A pick inside an icon means its control: the button or link around the SVG, else the SVG itself. */
function target(e: Event): Element | null {
  const t = e.target as Element | null;
  const svg = t?.closest?.('svg');
  return svg ? (svg.parentElement?.closest('button, a, [role="button"]') ?? svg) : t;
}

export function startPicking(frame: HTMLIFrameElement, onpick: (e: PickedElement) => void, onend: () => void): () => void {
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) throw new Error('The preview page cannot be read');
  const box = doc.createElement('div');
  box.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid var(--accent);background:var(--accent-soft);display:none';
  doc.documentElement.appendChild(box);

  const over = (e: Event) => {
    const t = target(e);
    if (!t?.getBoundingClientRect) return;
    const r = t.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  const click = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    const t = target(e);
    if (t?.tagName) onpick(describe(t, win));
    stop();
  };
  const block = (e: Event) => (e.preventDefault(), e.stopPropagation());
  const key = (e: KeyboardEvent) => e.key === 'Escape' && stop();
  const listeners: [EventTarget, string, any][] = [
    [doc, 'mouseover', over],
    [doc, 'click', click],
    [doc, 'mousedown', block],
    [doc, 'mouseup', block],
    [doc, 'keydown', key],
    [window, 'keydown', key],
  ];
  for (const [t, n, f] of listeners) t.addEventListener(n, f, true);
  frame.addEventListener('load', stop, { once: true });

  let done = false;
  function stop() {
    if (done) return;
    done = true;
    for (const [t, n, f] of listeners) t.removeEventListener(n, f, true);
    box.remove();
    onend();
  }
  return stop;
}
