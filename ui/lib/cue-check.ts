import { api, store } from './api.ts';

/** The helper owns the interval. Import the old window preference only once. */
export const CUE_CHECK_EVERY = [[30_000, '30 Seconds'], [60_000, '1 Minute'], [300_000, '5 Minutes']] as const;
const KEY = 'cue:check-every';
export const cueCheckEvery = (): number => {
  const v = Number(store.get(KEY));
  return CUE_CHECK_EVERY.some(([n]) => n === v) ? v : 30_000;
};
export async function setCueCheckEvery(ms?: number) {
  const legacy = Number(store.get(KEY));
  const interval = ms ?? (CUE_CHECK_EVERY.some(([n]) => n === legacy) ? legacy : null);
  const saved = await api<{interval: number}>('cue/interval', { interval, migrate: ms === undefined });
  store.set(KEY, String(saved.interval));
}
