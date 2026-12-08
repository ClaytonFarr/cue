import { api, BASE } from './api.ts';

/** Amp's color themes, by Amp's own IDs (the `color_theme` setting). app.css has each one's tokens. */
export const THEMES = [
  { id: 'theme-0', name: 'Daydream' },
  { id: 'theme-1', name: 'Deadpan' },
  { id: 'theme-2', name: 'Reibey Red' },
  { id: 'theme-3', name: 'Remarkable Dusk' },
  { id: 'theme-4', name: 'Downtown' },
  { id: 'theme-5', name: 'Glass-Steagall Blue' },
  { id: 'theme-6', name: 'Lights Out' },
];

/** index.html applies this before the first paint, so the page does not flash Amp's default theme. Keyed by base
 *  path (the page's path), so a preview on the same origin does not overwrite the live app's. */
const KEY = `amc-theme:${BASE}`;

/** This Mac's choice (null follows Amp) and the theme chosen in Amp (undefined until Amp has answered once). */
export const theme = $state<{ override: string | null; amp: string | null | undefined }>({ override: null, amp: undefined });

let latest = 0;
/**
 * Shows the client's own choice if set (Settings, stored on the Mac), else the one chosen in Amp, else Amp's default.
 * When Amp cannot be reached, the theme already shown stays. Only the newest call applies its result.
 */
export async function syncTheme() {
  const n = ++latest;
  const [s, a] = await Promise.all([api('settings'), api('amp-theme').catch(() => undefined)]);
  if (n !== latest) return;
  theme.override = s.theme ?? null;
  if (a) theme.amp = a.theme ?? null;
  const id = theme.override ?? (theme.amp === undefined ? null : (theme.amp ?? THEMES[0].id));
  if (!id) return;
  document.documentElement.dataset.theme = id;
  localStorage.setItem(KEY, id);
}

/** Sets this Mac's choice; null follows Amp again. */
export async function setTheme(id: string | null) {
  try {
    await api('settings', { theme: id });
  } finally {
    await syncTheme();
  }
}
