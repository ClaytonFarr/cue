import { store } from './api.ts';

/** The helper uses this interval while the page is visible. */
export const CUE_CHECK_EVERY = [[30_000, '30 Seconds'], [60_000, '1 Minute'], [300_000, '5 Minutes']] as const;
const KEY = 'cue:check-every';
// Before Home writes its first-visit marker, preserve the former default on existing installations.
if (!store.get(KEY)) store.set(KEY, store.get('cue:new-since') ? '60000' : '30000');
export const cueCheckEvery = (): number => {
  const v = Number(store.get(KEY));
  return CUE_CHECK_EVERY.some(([n]) => n === v) ? v : 30_000;
};
/** Saved on this computer; an open Cue picks it up at once. */
export function setCueCheckEvery(ms: number) {
  store.set(KEY, String(ms));
  window.dispatchEvent(new Event('cue-check-every'));
}
