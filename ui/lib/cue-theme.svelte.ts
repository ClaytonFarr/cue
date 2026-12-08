import { BASE } from './api.ts';
import { CUE_COLORS, CUE_PROJECT_COLORS, CUE_THEMES, cueGround, cueRoles } from './cue-themes.ts';
export { CUE_THEMES } from './cue-themes.ts';
const key = `amc-cue-appearance:${BASE}`;
const saved = (() => { try { const v = JSON.parse(localStorage.getItem(key) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } })();
export const cueTheme = $state({ id: Object.hasOwn(CUE_THEMES, saved.id) ? saved.id as string : 'spotlight', appearance: ['light','dark'].includes(saved.appearance) ? saved.appearance as string : 'auto' });
export function applyCueTheme() {
  const t = CUE_THEMES[cueTheme.id];
  const dark = cueTheme.appearance === 'dark' || (cueTheme.appearance === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const [bg, panel, ink, mute, line, soft] = dark ? t.dark : t.light;
  const roles = cueRoles(dark ? t.dark : t.light, dark ? 'dark' : 'light');
  const ground = cueGround(dark ? t.dark : t.light, dark ? 'dark' : 'light');
  const root = document.documentElement;
  root.style.colorScheme = dark ? 'dark' : 'light';
  const vars = { '--cue-shade': CUE_COLORS.shade, '--cue-inverse': CUE_COLORS.inverse, '--cue-pastel-ink': CUE_COLORS.pastelInk, '--cue-sticker': CUE_COLORS.sticker, '--cue-toast': CUE_COLORS.toast, '--fs': t.fs ?? '15px',
    ...Object.fromEntries(Object.entries(CUE_COLORS.bar[dark ? 'dark' : 'light']).map(([k, v]) => [`--tb-${k}`, v])),
    '--bg': bg, '--bg-side': ground, '--bg-raised': panel, '--bg-subtle': soft, '--bg-user': roles.user, '--code-bg': soft,
    '--fg': ink, '--muted': mute, '--faint': mute, '--rule': line, '--rule-strong': mute, '--accent': ink, '--accent-fill': ink, '--accent-fill-hover': mute,
    '--on-accent': bg, '--link-line': 'underline', '--accent-soft': soft, '--puck-bg': roles.puck, '--attention': t.attention[dark ? 1 : 0], '--danger': roles.danger, '--hover': soft, '--selected': soft,
    '--radius-s': t.radius, '--radius-m': t.radius, '--radius-l': t.radius, '--icon-stroke': t.stroke ?? '1.6', '--cue-display': t.heading === 'serif' ? '"Iowan Old Style","Palatino Linotype",Palatino,Charter,Georgia,serif' : 'var(--font)',
    '--ic': t.cap ?? 'round', '--ij': t.cap === 'square' ? 'miter' : 'round',
    '--font': t.font ?? '-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif' };
  for (const [k,v] of Object.entries(vars)) root.style.setProperty(k, v);
  for (const [k,v] of Object.entries({ cueFrame: t.frame, cuePressing: t.pressing, cueCard: t.card, cueRow: t.row, cueHeading: t.heading, cueHero: t.hero ?? 'center', cueControls: t.controls ?? 'plain', cuePanel: t.panel ?? 'plain', cueDone: t.done ?? 'none', cueAsk: t.ask ?? 'filled', cueAppearance: dark ? 'dark' : 'light' })) root.dataset[k] = v;
  try { localStorage.setItem(key, JSON.stringify(cueTheme)); } catch { /* Appearance is optional browser state, not private knowledge. */ }
}
/**
 * The theme bar (prototype): shown at the bottom of Cue while on. Settings > Appearance > Preview Themes opens it; Done
 * closes it. It lasts only for this page, so Cue never opens with it (decided 2026-12-08: it had been saved in the
 * browser and reopened on every load once left without Done). The old saved value is removed.
 */
try { localStorage.removeItem(`amc-cue-theme-bar:${BASE}`); } catch { /* Optional browser state. */ }
export const cueBar = $state({ open: false });
export function setCueBar(open: boolean) { cueBar.open = open; }
export function setCueTheme(id: string, appearance = cueTheme.appearance) {
  if (!Object.hasOwn(CUE_THEMES, id) || !['auto','light','dark'].includes(appearance)) return;
  cueTheme.id = id; cueTheme.appearance = appearance; applyCueTheme();
}

export function cueProjectStyle(id: string | null | undefined) {
  const index = id ? [...id].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) >>> 0, 0) % CUE_PROJECT_COLORS.length : 4;
  const [light, base, fill] = CUE_PROJECT_COLORS[index];
  const dark = CUE_THEMES[cueTheme.id].projectDark?.[index] ?? base;
  // --c and --f are the prototype's names for the project colour and fill (ui/lib/cue.css).
  return `--project:light-dark(${light},${dark});--project-light:${light};--project-fill:${fill};--c:var(--project);--f:var(--project-fill)`;
}
