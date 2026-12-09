import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.ts';

/** The app's own settings (Settings view). Amp's settings stay on Amp's pages. */
export type AppSettings = {
  /** This Mac's color theme, an Amp theme ID such as "theme-3"; null follows the one chosen in Amp. */ theme: string | null;
  /**
   * Which runner New Chat on the Mac uses (server/runner.ts): the client's own, which runs while the app is open, or
   * Amp's app's. null: not chosen; the client's own runs. Settings > This Mac changes it.
   */
  runner: 'own' | 'amp-app' | null;
  /** Updates (server/deploy.ts): ready builds go live by themselves (auto) or when you apply them (ask). */
  updates: 'auto' | 'ask';
  /** How often the helper looks for a new commit on origin, in seconds, and also at each start; 0 is Never (only Check Now and `pnpm mac:update` look). */
  checkEverySecs: number;
  /** Automatic updates: how long a ready build waits before it goes live, in seconds. */
  applyAfterSecs: number;
  /** Shows Demo States (ui/lib/demo-states.ts) in this Cue. Set by hand in settings.json; no switch in the UI. */
  developer: boolean;
};
const DEFAULTS: AppSettings = { theme: null, runner: null, updates: 'ask', checkEverySecs: 3600, applyAfterSecs: 60, developer: false };
const file = () => path.join(PATHS.state, 'settings.json');

export function appSettings(): AppSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file(), 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

const VALID: { [K in keyof AppSettings]: (v: unknown) => boolean } = {
  theme: (v) => v === null || typeof v === 'string',
  runner: (v) => v === null || v === 'own' || v === 'amp-app',
  updates: (v) => v === 'auto' || v === 'ask',
  // At most 7 days: Node runs a longer timer at once, which would fetch in a loop.
  // 0: Never (no automatic update checks).
  checkEverySecs: (v) => v === 0 || (Number.isInteger(v) && (v as number) >= 30 && (v as number) <= 604_800),
  applyAfterSecs: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 604_800,
  developer: (v) => typeof v === 'boolean',
};

export function setAppSettings(patch: Partial<AppSettings>) {
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw bad('Settings take an object');
  for (const [k, v] of Object.entries(patch)) {
    const ok = Object.hasOwn(VALID, k) ? VALID[k as keyof AppSettings] : null;
    if (!ok || !ok(v)) throw Object.assign(new Error(`Not a valid setting: ${k} = ${JSON.stringify(v)}`), { status: 400 });
  }
  const next = { ...appSettings(), ...patch };
  fs.mkdirSync(PATHS.state, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}
