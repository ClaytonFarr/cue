#!/usr/bin/env node
// Checks the colors of the UI against its theme tokens (docs/design-system.md), in every theme, light and dark.
// Exits 1 on a failure.
// 1. Text contrast: each text color is at least 4.5:1 (WCAG AA) on every surface it sits on.
// 2. The accent follows the theme: each theme's --accent and --accent-fill take Amp's --theme-accent hue.
// 3. Roles: user messages and Puck's view are tinted with the theme's accent, Puck's view clearly, and the
//    components paint them (and text selection) from those tokens.
// 4. No hard-coded color outside the theme definitions (:root blocks in ui/app.css and ui/lib/cue-themes.ts): no hex, color
//    function or named color anywhere else in ui/ or the Mac shell, except the EXCEPTIONS below. Inside the theme
//    definitions, violet appears only in Remarkable Dusk's block (theme-3).
// Usage: node scripts/check-theme.mjs [path/to/app.css]
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const cssPath = process.argv[2] ?? path.join(root, 'ui/app.css');
const css = fs.readFileSync(cssPath, 'utf8');
const failures = [];

// Colors: #rgb, #rrggbb, rgb(r g b / a) and rgb(r, g, b) as [r, g, b, a].
function parse(s) {
  s = s.trim();
  if (s[0] === '#') {
    const h = s.length === 4 ? [...s.slice(1)].map((c) => c + c).join('') : s.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1);
  }
  const n = s.match(/[\d.]+%?/g).map((x) => (x.endsWith('%') ? parseFloat(x) / 100 : parseFloat(x)));
  return [n[0], n[1], n[2], n[3] ?? 1];
}
const lin = (x) => ((x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const over = ([r, g, b, a], bg) => [r, g, b].map((c, i) => Math.round(c * a + bg[i] * (1 - a))).concat(1);
const alpha = ([r, g, b], a) => [r, g, b, a];
// OKLab and OKLCH: lightness, chroma and hue, for the hue, tint and purple checks.
function oklab([r, g, b]) {
  const [R, G, B] = [r, g, b].map(lin);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function oklch(c) { const [L, A, B] = oklab(c); return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }; }
const dE = (x, y) => { const [p, q] = [oklab(x), oklab(y)]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const hueGap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
// Violet: OKLCH hue 275° to 330°. Chroma from 0.012 catches violet greys such as #1d1a24 (Puck's old dark
// background, chroma 0.017), which the 0.04 threshold of the first version let through.
const isPurple = (c) => { const { c: ch, h } = oklch(c); return ch >= 0.012 && h >= 275 && h <= 330; };

// Tokens per theme: :root holds Daydream (theme-0); :root[data-theme='theme-N'] blocks override it.
function block(sel) {
  const i = css.indexOf(sel + ' {');
  if (i < 0) return null;
  return css.slice(i, css.indexOf('\n}', i) + 2);
}
function tokens(text, name) {
  const t = {};
  // A color token not written as light-dark(a, b) would silently inherit Daydream's value here, so it fails.
  for (const m of text.matchAll(/^\s*(--[\w-]+):\s*([^;]*);/gm)) {
    if (/^(--(bg|fg|muted|faint|rule|diamond|accent|on-|danger|hover|selected|code|puck|link|shadow-color|backdrop))/.test(m[1]) && !m[2].startsWith('light-dark(') && m[1] !== '--link-line') failures.push(`${name}: ${m[1]} is not light-dark(light, dark)`);
  }
  for (const m of text.matchAll(/(--[\w-]+):\s*light-dark\(((?:[^()]|\([^)]*\))*?),\s*((?:[^()]|\([^)]*\))*)\);/g)) t[m[1]] = [parse(m[2]), parse(m[3])];
  return t;
}
const themeBlocks = [block(':root'), ...[1, 2, 3, 4, 5, 6].map((n) => block(`:root[data-theme='theme-${n}']`))];
const base = tokens(themeBlocks[0], 'theme-0');
const themes = { 'theme-0': base };
for (let n = 1; n < 7; n++) {
  if (!themeBlocks[n]) { failures.push(`theme-${n}: no block`); continue; }
  themes[`theme-${n}`] = { ...base, ...tokens(themeBlocks[n], `theme-${n}`) };
}

// Shares of the accent mixed into transparent, read from the rules that paint them: text selection (app.css) and
// the glow at the top of a user message (ChatView.svelte), at its peak.
function share(file, sel, what) {
  const text = file === 'ui/app.css' ? css : fs.readFileSync(path.join(root, file), 'utf8');
  const s = Number(new RegExp(`${sel}\\s*\\{[^}]*color-mix\\(in srgb, var\\(--accent\\) (\\d+(?:\\.\\d+)?)%, transparent\\)`).exec(text)?.[1] ?? NaN) / 100;
  if (Number.isNaN(s)) failures.push(`${file}: ${what} does not mix var(--accent) N% into transparent`);
  return s || 0;
}
const selShare = share('ui/app.css', '::selection', 'text selection');
const glowShare = share('ui/components/ChatView.svelte', 'article\\.user', "a user message's glow");

// 1. Contrast. Surfaces are opaque tokens, or translucent states over the surface beneath them.
let pairs = 0, lowest = Infinity;
for (const [name, t] of Object.entries(themes)) {
  for (const [mode, i] of [['light', 0], ['dark', 1]]) {
    const missing = ['--bg-user', '--danger-fill-hover'].filter((k) => !t[k]);
    if (missing.length) { failures.push(`${name} ${mode}: ${missing.join(', ')} missing`); continue; }
    const v = (k) => { if (!t[k]) throw new Error(`${name}: ${k} missing`); return t[k][i]; };
    // A user message: --bg-user under the accent's glow. In Puck: the page color (--bg-raised) under the same glow.
    const user = v('--bg-user'), puckUser = v('--bg-raised'), glow = alpha(v('--accent'), glowShare);
    const surface = {
      bg: v('--bg'), side: v('--bg-side'), raised: v('--bg-raised'), subtle: v('--bg-subtle'), code: v('--code-bg'), puck: v('--puck-bg'),
      user, 'glow/user': over(glow, user), 'puck-user': puckUser, 'glow/puck-user': over(glow, puckUser),
      'hover/bg': over(v('--hover'), v('--bg')), 'selected/bg': over(v('--selected'), v('--bg')),
      'hover/side': over(v('--hover'), v('--bg-side')), 'selected/side': over(v('--selected'), v('--bg-side')),
      'hover/puck': over(v('--hover'), v('--puck-bg')),
      'accent-soft/side': over(v('--accent-soft'), v('--bg-side')), 'accent-soft/bg': over(v('--accent-soft'), v('--bg')),
      'hover/raised': over(v('--hover'), v('--bg-raised')),
      'selection/bg': over(alpha(v('--accent'), selShare || 0), v('--bg')), 'selection/user': over(alpha(v('--accent'), selShare || 0), user),
    };
    const on = (text, list) => list.map((s) => [text, s, v(text), surface[s]]);
    const all = ['bg', 'side', 'raised', 'subtle', 'code', 'puck', 'user', 'glow/user', 'puck-user', 'glow/puck-user', 'hover/bg', 'selected/bg', 'hover/side', 'selected/side', 'hover/puck', 'accent-soft/side', 'accent-soft/bg', 'hover/raised'];
    const checks = [
      ...on('--fg', [...all, 'selection/bg', 'selection/user']), ...on('--muted', all), ...on('--faint', all),
      // The accent as text: links (also in user messages), states, focus, Puck's sidebar label and its header buttons.
      ...on('--accent', ['bg', 'raised', 'subtle', 'hover/raised', 'accent-soft/bg', 'side', 'hover/side', 'accent-soft/side', 'puck', 'hover/puck', 'user', 'glow/user', 'puck-user', 'glow/puck-user']),
      ...on('--danger', ['bg', 'side', 'raised', 'subtle', 'hover/raised']),
      ['--on-accent', '--accent-fill', v('--on-accent'), v('--accent-fill')],
      ['--on-accent', '--accent-fill-hover', v('--on-accent'), v('--accent-fill-hover')],
      ['--on-fill', '--danger-fill', v('--on-fill'), v('--danger-fill')],
      ['--on-fill', '--danger-fill-hover', v('--on-fill'), v('--danger-fill-hover')],
    ];
    for (const [fg, bg, a, b] of checks) {
      const r = ratio(a, b);
      pairs++; lowest = Math.min(lowest, r);
      if (r < 4.5) failures.push(`${name} ${mode}: ${fg} on ${bg} is ${r.toFixed(2)}:1`);
    }
  }
}

// 2. The accent is each theme's own: Amp's --theme-accent (resolved from Amp's CSS, 2026-11-30), light and dark.
// A colored accent keeps its hue (the text accent may be darker or lighter for AA); a neutral one stays neutral.
const AMP_ACCENT = {
  'theme-0': ['#4f8457', '#97cc9a'], 'theme-1': ['#0c0c0c', '#fafafa'], 'theme-2': ['#b91510', '#ef625d'], 'theme-3': ['#462b7e', '#a28fe1'],
  'theme-4': ['#edc12d', '#ffd54a'], 'theme-5': ['#446f99', '#859bb4'], 'theme-6': ['#0c0c0c', '#f5f5f5'],
};
for (const [name, pair] of Object.entries(AMP_ACCENT)) {
  pair.forEach((hex, i) => {
    const want = oklch(parse(hex));
    for (const k of ['--accent', '--accent-soft', '--accent-fill', '--accent-fill-hover']) {
      const got = oklch(themes[name][k][i]);
      const ok = want.c < 0.02 ? got.c < 0.02 : got.c >= 0.02 && hueGap(got.h, want.h) <= 12;
      if (!ok) failures.push(`${name} ${i ? 'dark' : 'light'}: ${k} is not the theme's accent (hue ${got.h.toFixed(0)}°, Amp's ${want.h.toFixed(0)}°)`);
    }

    // 3. Roles. A user message is tinted with the accent: a visible step from --bg-subtle (the neutral it
    // replaced) toward the accent's hue. Puck's view is a clearly visible shade of the accent: darker than the page
    // in light mode, a clear step from it in dark mode. Neutral accents (Deadpan, Lights Out) take neutral shades.
    const t = themes[name], mode = i ? 'dark' : 'light';
    if (!t['--bg-user']) return;
    const userC = oklch(t['--bg-user'][i]), puckC = oklch(t['--puck-bg'][i]), bgC = oklch(t['--bg'][i]);
    const tinted = (c) => (want.c < 0.02 ? c.c < 0.02 : c.c >= 0.012 && hueGap(c.h, want.h) <= 20);
    if (!tinted(userC)) failures.push(`${name} ${mode}: --bg-user is not tinted with the accent (chroma ${userC.c.toFixed(3)}, hue ${userC.h.toFixed(0)}°, accent ${want.h.toFixed(0)}°)`);
    if (want.c >= 0.02 && dE(t['--bg-user'][i], t['--bg-subtle'][i]) < 0.012) failures.push(`${name} ${mode}: --bg-user is too close to --bg-subtle (ΔE ${dE(t['--bg-user'][i], t['--bg-subtle'][i]).toFixed(3)}, at least 0.012)`);
    if (!tinted(puckC) || (want.c >= 0.02 && puckC.c < 0.02)) failures.push(`${name} ${mode}: --puck-bg is not a shade of the accent (chroma ${puckC.c.toFixed(3)}, hue ${puckC.h.toFixed(0)}°)`);
    // Visible: a luminance step of at least 1.12:1 from the page (about three times the sidebar's step), darker in light mode.
    const step = ratio(t['--puck-bg'][i], t['--bg'][i]);
    if (step < 1.12 || (!i && lum(t['--puck-bg'][i]) > lum(t['--bg'][i]))) failures.push(`${name} ${mode}: --puck-bg is not clearly ${i ? 'set apart from' : 'darker than'} --bg (${step.toFixed(3)}:1, at least 1.12:1)`);
  });
}

// The components paint the roles from these tokens: [file, CSS selector, what its rule must contain].
const ROLES = [
  ['ui/components/ChatView.svelte', 'article.user', 'var(--bg-user)', "a user message's background"],
  ['ui/components/ChatView.svelte', 'article.user', 'var(--accent)', "a user message's accent glow"],
  ['ui/components/PuckView.svelte', '.puck', 'var(--puck-bg)', "Puck's view"],
  ['ui/components/PuckView.svelte', '.puck', '--bg-user: var(--bg-raised)', "Puck's user messages"],
  ['ui/components/PuckView.svelte', '.puck', '--selected: var(--bg-raised)', "Puck's selected rows"],
  ['ui/app.css', '::selection', 'var(--accent)', 'text selection'],
  ['ui/app.css', 'button.danger:hover:not(:disabled)', 'var(--danger-fill-hover)', "the danger button's hover"],
];
for (const [file, sel, want, what] of ROLES) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`(?:^|[\\s}])${esc}\\s*\\{([^}]*)\\}`, 'm').exec(text);
  if (!rule) failures.push(`${file}: no "${sel}" rule for ${what}`);
  else if (!rule[1].includes(want)) failures.push(`${file}: ${what} ("${sel}") does not use ${want}`);
}

// 4. No hard-coded color outside the theme definitions.
// Justified exceptions: the exact text is removed from its line before the scan, so the rest of the line is still checked.
const EXCEPTIONS = [
  ['shell/mac/Sources/App/AppDelegate.swift', 'color:#888', 'the shell\'s "Starting Cue" note shows before the client page, and its CSS, exist'],
  // Puck's moving eyes repaint his own avatar: the eye white and lid are sampled from the image the person chose in Amp,
  // and the lid gets a fixed dark edge drawn over that image, which no theme changes. A theme color would not match it.
  ['ui/lib/live-puck.ts', 'cover.addColorStop(0, `rgb(${e.sclera})`)', "Puck's eye white, sampled from his avatar"],
  ['ui/lib/live-puck.ts', 'cover.addColorStop(1, `rgb(${e.sclera} / 0)`)', "Puck's eye white, sampled from his avatar, faded out"],
  ['ui/lib/live-puck.ts', 'ctx.fillStyle = `rgb(${e.lid})`', "Puck's eyelid, sampled from his avatar"],
  ['ui/lib/live-puck.ts', "ctx.strokeStyle = 'rgb(0 0 0 / 0.35)'", "the fixed dark edge of Puck's eyelid, drawn over his avatar"],
];
const CSS_NAMED = 'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const SYSTEM = 'accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext';
const names = (list) => `${list.split(' ').join('|')}|-apple-system-[\\w-]+|-webkit-focus-ring-color`;
const NAMED_RE = new RegExp(`(?<![\\w-])(${names(CSS_NAMED + ' ' + SYSTEM)})(?![\\w-])`, 'gi');
// A string literal that is exactly a color name: fill="red", style:color="red", el.style.color = 'red', setProperty('x', 'white').
const NAMED_STRING = new RegExp(`(["'\`])\\s*(${names(CSS_NAMED)})\\s*\\1`, 'gi');
// Hex colors (also %23-encoded in data URIs; not TypeScript's this.#name or #name()) and color functions, in any file.
const LITERAL = /(?<![\w&.])(?:#|%23)(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-]|\s*\()|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
// Native colors in the Mac shell.
const NATIVE = /\b(?:NSColor|CGColor|UIColor|CIColor)\b|(?<![\w.])Color\s*\(/g;
// Properties whose values are names, not colors (animation-name: highlight, grid-area: mark).
const NOT_COLOR = /^(animation|grid|content|font|counter|transition|will-change|list-style|view-transition|container|anchor|position-anchor|quotes)/i;
// prop: value pairs in a string of declarations.
function declarations(str) {
  return str.split(/[;{}]/).map((part) => /^\s*(-?[\w-]+)\s*:(?!:)([\s\S]*)$/.exec(part)).filter((m) => m && !NOT_COLOR.test(m[1])).map((m) => m[2]);
}
// CSS: declarations across lines. Returns [value, line index] for each declaration in the text; comments and selectors skipped.
function cssDeclarations(text) {
  text = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/[;{}]/g)) {
    const seg = text.slice(from, m.index);
    if (m[0] !== '{') {
      const d = /^\s*(-?[\w-]+)\s*:(?!:)([\s\S]*)$/.exec(seg);
      if (d && !NOT_COLOR.test(d[1])) out.push([d[2], text.slice(0, from + seg.indexOf(d[1])).split('\n').length - 1]);
    }
    from = m.index + 1;
  }
  return out;
}
const sources = [
  ...fs.readdirSync(path.join(root, 'ui'), { recursive: true }).filter((f) => /\.(svelte|ts|css|html)$/.test(f)).map((f) => path.join('ui', f)),
  ...fs.readdirSync(path.join(root, 'shell/mac/Sources'), { recursive: true }).filter((f) => f.endsWith('.swift')).map((f) => path.join('shell/mac/Sources', f)),
];
const used = new Set();
for (const rel of sources) {
  let text = fs.readFileSync(path.join(root, rel), 'utf8');
  // Cue's typed palette is the source of truth for both rendering and check:cue-theme.
  // Components and the theme applicator remain subject to the literal-color ban.
  if (rel === 'ui/lib/cue-themes.ts') continue;
  if (rel === 'ui/app.css') {
    text = css;
    for (const [n, b] of themeBlocks.entries()) {
      if (!b) continue;
      // Inside the theme definitions: only hex, rgb() and light-dark(), so parse() reads every token right, and violet
      // only in Remarkable Dusk's block.
      for (const [v] of cssDeclarations(b.slice(b.indexOf('{') + 1))) {
        for (const m of v.matchAll(/(?<![\w-])([\w-]+)\(/g)) if (!/^(light-dark|rgba?|var|calc)$/i.test(m[1])) failures.push(`theme-${n}: ${m[1]}() in a token (use hex or rgb())`);
        for (const m of v.matchAll(NAMED_RE)) failures.push(`theme-${n}: named color ${m[0]} in a token (use hex or rgb())`);
      }
      if (n !== 3) for (const m of b.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)) if (isPurple(parse(m[0]))) failures.push(`purple ${m[0]} in theme-${n}'s tokens`);
      text = text.replace(b, b.replace(/[^\n]/g, '')); // keep line numbers
    }
  }
  // Encoded quotes in data URIs, so %22%23fff%22 reads as "#fff".
  const lines = text.split('\n').map((l) => l.replace(/%22/gi, '"').replace(/%27/gi, "'"));
  lines.forEach((line, n) => {
    for (const e of EXCEPTIONS) if (e[0] === rel && line.includes(e[1])) { used.add(e); line = line.replace(e[1], ''); }
    lines[n] = line;
  });
  const hit = (what, n) => failures.push(`hard-coded color ${what} at ${rel}:${n + 1}`);
  // CSS regions: the whole .css file, or each Svelte <style> block. Everything else is code or markup.
  const isCss = Array(lines.length).fill(rel.endsWith('.css'));
  if (rel.endsWith('.svelte')) { let on = false; lines.forEach((l, n) => { if (/<style/.test(l)) on = true; isCss[n] = on; if (/<\/style>/.test(l)) on = false; }); }
  const cssText = lines.map((l, n) => (isCss[n] ? l : '')).join('\n');
  for (const [v, n] of cssDeclarations(cssText)) for (const m of v.matchAll(NAMED_RE)) hit(m[0], n);
  lines.forEach((line, n) => {
    for (const m of line.matchAll(LITERAL)) hit(m[0], n);
    if (rel.endsWith('.swift')) for (const m of line.matchAll(NATIVE)) hit(m[0], n);
    if (isCss[n]) return;
    for (const m of line.matchAll(NAMED_STRING)) hit(m[2], n);
    // Strings of declarations: style="…", cssText = '…', 'outline: 2px solid red'.
    for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) for (const v of declarations(m[1] ?? m[2] ?? m[3])) for (const c of v.matchAll(NAMED_RE)) hit(c[0], n);
  });
}
for (const e of EXCEPTIONS) if (!used.has(e)) failures.push(`exception no longer needed: ${e[0]} "${e[1]}"`);

console.log(`${pairs} contrast pairs in ${Object.keys(themes).length} themes, light and dark; lowest ${lowest.toFixed(2)}:1`);
console.log(`Hard-coded colors: ${sources.length} files scanned outside the theme definitions; exceptions: ${EXCEPTIONS.map(([f, s, why]) => `${f} "${s}" (${why})`).join('; ')}`);
if (failures.length) { console.log(failures.join('\n')); console.log(`FAIL: ${failures.length}`); process.exit(1); }
console.log('PASS');
