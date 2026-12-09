// The private Cue prototype (its commit 57761c4). Shared by the renderer and the contrast audit.
// Muted text is slightly darker than the prototype in six light palettes (all but Neo-Brutal), and faint text uses
// the muted colour, so metadata passes 4.5:1 on panel and soft surfaces (check:cue-theme).
type Palette = [string, string, string, string, string, string];
type Theme = { name: string; frame: 'stack' | 'board' | 'slots'; pressing: 'spotlight' | 'grid'; card: string; row: string; heading: string; radius: string; light: Palette; dark: Palette; font?: string; stroke?: string; icons?: Record<string, string>; glyphs?: Record<string, string>; fs?: string; projectDark?: string[]; attention: [string, string]; hero?: string; cap?: string; controls?: string; panel?: string; done?: string; ask?: string };
export const CUE_COLORS = { shade: '#0a0d12', toast: '#1a222c', inverse: '#ffffff', pastelInk: '#111111', sticker: '#ffd84d',
  // The theme bar stays neutral whatever theme it shows (prototype): dark over light pages, light over dark pages.
  bar: { light: { bg: '#16181cf0', ink: '#f2f3f5', mute: '#b9bdc4', fill: '#ffffff17', on: '#f2f3f5', onInk: '#16181c' }, dark: { bg: '#f0f1f3f5', ink: '#16181c', mute: '#5a5f68', fill: '#00000012', on: '#16181c', onInk: '#f2f3f5' } }, danger: { light: '#a8322d', dark: '#ff9a92' } };
const mixHex = (a: string, b: string, t: number) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * t + parseInt(b.slice(i, i + 2), 16) * (1 - t)).toString(16).padStart(2, '0')).join('');
const luminance = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
// Topography, as in Codex: lighter surfaces sit forward. The content card keeps the theme's page color (--bg), and the
// window's ground (the rail, --bg-side) recedes one quiet step behind it: 1.05:1 (Codex: #f4f4f2 behind #f9f9f7,
// 1.045:1), toward the ink in light mode and toward black in dark mode (near black where a palette is already dark).
// Panels, menus and the Work drawer (--bg-raised) sit on or above the card. Content colors stay as designed, so their
// contrast is unchanged. Shared by the renderer and check:cue-theme.
export function cueGround(p: Palette, mode: 'light' | 'dark') {
  const [bg, , ink] = p;
  const toward = mode === 'light' ? ink : '#000000';
  for (let t = 0.01; t < 1; t += 0.01) {
    const ground = mixHex(toward, bg, t);
    if ((luminance(bg) + 0.05) / (luminance(ground) + 0.05) >= 1.05) return ground;
  }
  return toward;
}
// Rich-content roles derived from one palette, shared by the renderer and check:cue-theme: Puck's view is a visible
// step from the page, user messages a slight step from the panel, and danger text has its own color.
export function cueRoles(p: Palette, mode: 'light' | 'dark') {
  const [bg, panel, ink] = p;
  return { puck: mixHex(ink, bg, 0.07), user: mixHex(ink, panel, 0.03), danger: CUE_COLORS.danger[mode], mix: mixHex };
}
// Stable project identity, not urgency, source authority or an inferred project taxonomy.
export const CUE_PROJECT_COLORS = [
  ['#2c69ad', '#74abea', '#9cc8ff'], ['#b9591f', '#e8935c', '#ffb98a'],
  ['#27805c', '#5fbf98', '#9be6bf'], ['#0f7a8a', '#5cc4d2', '#8fe3ee'],
  ['#7556ad', '#b096e6', '#d3bdff'], ['#687280', '#9aa3ad', '#dcdcdc'],
];
// The prototype's own glyphs on its 20-unit grid (prototype ICONS), used by Cue's top area and input form.
export const CUE_GLYPHS: Record<string, string> = { menu: 'M6 9.5h12M6 14.5h7', plus: 'M10 4v12M4 10h12', mic: 'M7.5 5a2.5 2.5 0 0 1 5 0v4a2.5 2.5 0 0 1-5 0zM4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5', send: 'M10 16V4M5 9l5-5 5 5', up: 'M5 12.5l5-5 5 5', talk: 'M3 8.5v3M6.5 6v8M10 3.5v13M13.5 6v8M17 8.5v3', down: 'M6 8l4 4 4-4', stop: 'M6.5 6.5h7v7h-7z' };
// attention: the one color that calls for a look (new work in Work), distinct from ink and from project colors' role.
export const CUE_THEMES: Record<string, Theme> = {
  spotlight: { attention: ['#2563eb', '#6ea8ff'], name: 'Spotlight', frame: 'stack', pressing: 'spotlight', card: 'filled', row: 'card', heading: 'label', done: 'plain', radius: '12px', light: ['#f4f2ec','#fffefa','#1a222c','#5c6571','#dcd9cf','#ebe8df'], dark: ['#13171c','#1b2127','#e7e9ec','#9aa3ad','#2b333c','#222a31'] },
  swiss: { attention: ['#d90012', '#ff5c5c'], cap: 'square', glyphs: { mic: 'M7.5 2.5h5v9h-5zM4.5 9.5h1a4.5 4.5 0 0 0 9 0h1M10 15v2.5', send: 'M10 16V4M4 10l6-6 6 6' }, name: 'Swiss', frame: 'stack', pressing: 'grid', card: 'bar', row: 'square', heading: 'column', hero: 'grid', controls: 'square', panel: 'rule', done: 'square', ask: 'bar', radius: '0px', light: ['#ffffff','#ffffff','#0a0a0a','#666666','#dcdcdc','#f2f2f2'], dark: ['#0a0a0a','#141414','#ffffff','#a3a3a3','#333333','#1a1a1a'], font: '"Helvetica Neue",Helvetica,Arial,sans-serif', stroke: '2', icons: { send: 'M12 19V5M5 12l7-7 7 7', mic: 'M9 3h6v11H9zM5 12v2a7 7 0 0 0 14 0v-2M12 21v3' } },
  editorial: { attention: ['#b3361f', '#ec8a6e'], name: 'Editorial', frame: 'stack', pressing: 'grid', card: 'columns', row: 'serif', heading: 'serif', hero: 'serif', panel: 'serif', done: 'serif', ask: 'rule', radius: '0px', light: ['#f6f1e7','#fbf8f1','#1f1b16','#6a6258','#ddd3c2','#efe8da'], dark: ['#1c1915','#231f1a','#efe7da','#ab9f8e','#3b342b','#2b261f'], stroke: '1.3' },
  terminal: { attention: ['#0f7a3a', '#5fe08f'], cap: 'square', fs: '14px', projectDark: ['#7fb4ff', '#ffab70', '#6fdba6', '#5cd0de', '#b096e6', '#a3abb3'], glyphs: { menu: 'M5 8h14M5 12h14M5 16h14', send: 'M5 10h10M11 6l4 4-4 4', up: 'M6 13l4-4 4 4', plus: 'M10 5v10M5 10h10' }, name: 'Terminal', frame: 'stack', pressing: 'grid', card: 'outline', row: 'mono', heading: 'hash', hero: 'inline', controls: 'outline', done: 'check', ask: 'square', radius: '0px', light: ['#f4f4f2','#ffffff','#1b1e21','#5f666d','#cfd2d5','#e9eaeb'], dark: ['#0b0d0b','#111511','#d3f2d9','#82a889','#223024','#172019'], font: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace', stroke: '1.5', icons: { send: 'M5 12h14M14 7l5 5-5 5', plus: 'M12 5v14M5 12h14' } },
  // Neo-Brutal's heavy line (2.1px; 2.4px before 2026-12-08) closes the default Talk bars (3.5 units apart) and mic, so it draws four bars 4.5 apart and a mic with 4 units between capsule and arc; the rail's
  // Home waveform likewise takes four bars 6 units apart.
  brutal: { icons: { home: 'M3 8.5v7M9 2.5v19M15 2.5v19M21 8.5v7' }, glyphs: { talk: 'M3.25 8.5v3M7.75 5v10M12.25 5v10M16.75 8.5v3', mic: 'M7 5.5a3 3 0 0 1 6 0v3a3 3 0 0 1-6 0zM3 9.5a7 7 0 0 0 14 0M10 16.5v1.5' }, attention: ['#e0430b', '#ff8a4c'], name: 'Neo-Brutal', frame: 'stack', pressing: 'grid', card: 'block', row: 'block', heading: 'heavy', hero: 'sticker', controls: 'hard', panel: 'page', done: 'strike', ask: 'block', radius: '10px', light: ['#faf5ea','#ffffff','#111111','#3c3c3c','#111111','#ffeac0'], dark: ['#1b1815','#26221d','#fff6e6','#d6ccbb','#fff6e6','#3a3125'], stroke: '2.1' },
  bento: { attention: ['#0a6cdb', '#5aa9ff'], name: 'Bento', frame: 'board', pressing: 'grid', card: 'tile', row: 'line', heading: 'plain', controls: 'borderless', radius: '18px', light: ['#ececee','#ffffff','#16181b','#5a616a','#e3e4e7','#e3e4e7'], dark: ['#0c0c0e','#1c1c1f','#f2f2f4','#9b9ba3','#2c2c31','#26262a'], stroke: '1.8' },
  agenda: { attention: ['#c2410c', '#fb923c'], name: 'Agenda', frame: 'slots', pressing: 'grid', card: 'side', row: 'line', heading: 'plain', hero: 'greeting', ask: 'side', radius: '0px', light: ['#f5f5f3','#ffffff','#15181c','#5d646d','#e3e3df','#e3e3df'], dark: ['#161718','#1f2123','#eceef0','#9ba1a7','#2e3134','#262a2d'] },
};
