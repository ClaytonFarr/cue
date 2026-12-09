import { showError } from './dialog.svelte.ts';

/**
 * Thread changes shown before Amp confirms them. Archive, unarchive, rename and delete go through the Amp CLI, which
 * takes about 0.4 s, so Work, the chat header and Settings show the result at once. A failure undoes it and says so. An entry stays until
 * Amp's own lists agree (`settle`), so a refresh that started before the change cannot bring the old state back.
 */
export const changed = $state<{ gone: Record<string, number>; titles: Record<string, { title: string; until: number }> }>({ gone: {}, titles: {} });
/** How long a hidden thread stays hidden after Amp did it, even when a list still shows it (then Amp's list wins). */
const HOLD_MS = 30_000;

/** Hides a thread from Work at once (archive or delete); `call` does it in Amp. Resolves true when Amp did it. */
export async function hideThread(id: string, call: () => Promise<unknown>, failed: string): Promise<boolean> {
  changed.gone[id] = Infinity;
  try {
    await call();
    if (changed.gone[id]) changed.gone[id] = Date.now() + HOLD_MS;
    return true;
  } catch (e: any) {
    delete changed.gone[id];
    showError(`${failed} ${e?.message ?? ''}`.trim());
    return false;
  }
}

/** Shows a new title at once; `call` saves it in Amp. Resolves true when Amp saved it. */
export async function retitleThread(id: string, title: string, call: () => Promise<unknown>, failed: string): Promise<boolean> {
  changed.titles[id] = { title, until: Infinity };
  try {
    await call();
    if (changed.titles[id]?.title === title) changed.titles[id].until = Date.now() + HOLD_MS;
    return true;
  } catch (e: any) {
    if (changed.titles[id]?.title === title) delete changed.titles[id];
    showError(`${failed} ${e?.message ?? ''}`.trim());
    return false;
  }
}
/** The title to show: a new one not yet in Amp's list, else Amp's. */
export const titleOf = (t: { id: string; title: string }) => changed.titles[t.id]?.title ?? t.title;

/** A thread shown again (unarchived in Settings) is no longer hidden. */
export const showThread = (id: string) => void delete changed.gone[id];

/** Drops entries once Amp's lists agree: a hidden thread no longer listed, a title Amp now has, or 30 s after Amp
 * confirmed the change (it changed again elsewhere; Amp's list wins). */
export function settle(listed: { id: string; title: string }[]) {
  const byId = new Map(listed.map((t) => [t.id, t.title]));
  for (const [id, until] of Object.entries(changed.gone)) if (!byId.has(id) || Date.now() > until) delete changed.gone[id];
  for (const [id, t] of Object.entries(changed.titles)) if (byId.get(id) === t.title || Date.now() > t.until) delete changed.titles[id];
}
