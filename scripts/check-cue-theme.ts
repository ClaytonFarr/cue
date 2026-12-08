import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CUE_COLORS, CUE_PROJECT_COLORS, CUE_THEMES, cueGround, cueRoles } from '../ui/lib/cue-themes.ts';

// Normal text, metadata, placeholders, inverse controls and keyboard focus all use these shared roles.
const luminance = (hex: string) => hex.slice(1).match(/../g)!.map(x => parseInt(x, 16) / 255)
  .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
  .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const mix = (a: string, b: string, amount: number) => '#' + [0, 1, 2].map(i => Math.round(parseInt(a.slice(1 + i * 2, 3 + i * 2), 16) * amount + parseInt(b.slice(1 + i * 2, 3 + i * 2), 16) * (1 - amount)).toString(16).padStart(2, '0')).join('');
let count = 0, minimum = Infinity;
assert.equal(Object.keys(CUE_THEMES).length, 7);
assert.equal(new Set(Object.values(CUE_THEMES).map(t => t.dark[0])).size, 7, 'dark themes must have distinct surface palettes');
for (const [id, t] of Object.entries(CUE_THEMES)) for (const appearance of ['light', 'dark'] as const) {
  const [bg, panel, ink, muted, _line, soft] = t[appearance];
  // Topography (cue-theme.svelte.ts): the content card (bg) is one quiet step lighter than the rail's ground, and
  // raised surfaces (the Work drawer, menus) are never behind the card.
  const ground = cueGround(t[appearance], appearance);
  const step = luminance(bg) > luminance(ground) ? contrast(bg, ground) : 0;
  assert.ok(step >= 1.04 && step <= 1.12, `${id}/${appearance}: the card is not one quiet step lighter than the ground (${step.toFixed(3)}:1, want 1.04 to 1.12)`);
  // Raised surfaces (the Work drawer, menus) sit forward of the card; only a white page has no lighter step left.
  assert.ok(bg === '#ffffff' ? panel === bg : contrast(panel, bg) >= 1.04 && luminance(panel) > luminance(bg), `${id}/${appearance}: raised surfaces do not sit forward of the card (${contrast(panel, bg).toFixed(3)}:1)`);
  // The same roles check-theme.mjs audits for Amp's themes: user messages (with the accent glow, 8%), Puck's view,
  // code, hover/selected (soft), text selection (accent 24%) and danger. In Cue the accent is the ink.
  const { puck, user, danger } = cueRoles(t[appearance], appearance);
  const surfaces = { ground, bg, panel, soft, puck, user, glow: mix(ink, user, 0.08), 'selection/bg': mix(ink, bg, 0.24), 'selection/user': mix(ink, user, 0.24) };
  for (const [name, surface] of Object.entries(surfaces)) for (const [role, text] of Object.entries({ ink, muted, danger })) {
    if (name.startsWith('selection') && role !== 'ink') continue;
    const ratio = contrast(text, surface);
    assert.ok(ratio >= 4.5, `${id}/${appearance}: ${role} on ${name}: ${ratio.toFixed(2)}:1`);
    minimum = Math.min(minimum, ratio); count++;
  }
  assert.ok(contrast(puck, bg) >= 1.12, `${id}/${appearance}: Puck's view is not clearly set apart from the page`);
  assert.ok(user !== soft && user !== panel && puck !== soft, `${id}/${appearance}: user, Puck and code surfaces must be distinct`);
  assert.ok(contrast(bg, ink) >= 4.5, `${id}/${appearance}: inverse control`); count++;
  // The attention dot is a non-text mark: at least 3:1 on every Work surface, and clearly not the ink.
  const attention = t.attention[appearance === 'dark' ? 1 : 0];
  for (const [name, surface] of Object.entries({ bg, panel, soft })) {
    const ratio = contrast(attention, surface);
    assert.ok(ratio >= 3, `${id}/${appearance}: attention on ${name}: ${ratio.toFixed(2)}:1`); count++;
  }
  assert.notEqual(attention.toLowerCase(), ink.toLowerCase(), `${id}/${appearance}: attention must differ from the ink`);
  for (const [i, [light, base, fill]] of CUE_PROJECT_COLORS.entries()) {
    const dark = t.projectDark?.[i] ?? base;
    const pairs = t.card === 'filled' || t.card === 'tile' ? [[CUE_COLORS.inverse, mix(appearance === 'dark' ? dark : light, CUE_COLORS.shade, appearance === 'dark' ? 0.4 : 0.86)]] : t.card === 'block' ? [[CUE_COLORS.pastelInk, fill]] : [];
    for (const [text, surface] of pairs) {
      const ratio = contrast(text, surface);
      assert.ok(ratio >= 4.5, `${id}/${appearance} project fill: ${text} on ${surface}: ${ratio.toFixed(2)}:1`);
      minimum = Math.min(minimum, ratio); count++;
    }
  }
}
// In Cue the accent is the ink, so links must be underlined to stand apart from body text (app.css: --link-line).
const renderer = fs.readFileSync(new URL('../ui/lib/cue-theme.svelte.ts', import.meta.url), 'utf8');
assert.match(renderer, /'--link-line': 'underline'/, 'Cue links must be underlined');
assert.match(renderer, /'--bg-side': ground\b/, 'the rail must paint the ground checked above');
console.log(`Cue themes: ${count} text/control pairs pass; minimum ${minimum.toFixed(2)}:1; seven distinct dark palettes`);
