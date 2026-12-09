import { store } from './api.ts';

/** How often Cue checks the work while it is open (decided 2026-12-08: a setting, 1 minute by default). */
export const CUE_CHECK_EVERY = [[30_000, '30 Seconds'], [60_000, '1 Minute'], [300_000, '5 Minutes']] as const;
const KEY = 'cue:check-every';
export const cueCheckEvery = (): number => {
  const v = Number(store.get(KEY));
  return CUE_CHECK_EVERY.some(([n]) => n === v) ? v : 60_000;
};
/** Saved on this computer; an open Cue picks it up at once. */
export function setCueCheckEvery(ms: number) {
  store.set(KEY, String(ms));
  window.dispatchEvent(new Event('cue-check-every'));
}
