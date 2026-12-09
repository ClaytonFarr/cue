import { showError } from './dialog.svelte.ts';

/**
 * Thread changes shown before Amp confirms them. Archive and unarchive go through the Amp CLI, which takes about
 * 0.4 s, so Work and Settings show the result at once. A failure undoes it and says so. An entry stays until
 * Amp's own lists agree (`settle`), so a refresh that started before the change cannot bring the old state back.
 */
export const changed = $state<{ gone: Record<string, number> }>({ gone: {} });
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

/** A thread shown again (unarchived in Settings) is no longer hidden. */
export const showThread = (id: string) => void delete changed.gone[id];

/** Drops entries once Amp's lists agree: a hidden thread no longer listed, or listed 30 s after Amp hid it (unarchived elsewhere). */
export function settle(listed: { id: string }[]) {
  const byId = new Set(listed.map((t) => t.id));
  for (const [id, until] of Object.entries(changed.gone)) if (!byId.has(id) || Date.now() > until) delete changed.gone[id];
}
