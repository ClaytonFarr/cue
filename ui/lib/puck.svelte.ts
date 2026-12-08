import { api } from './api.ts';

/** Puck's look and model from Amp's settings (GET /api/puck/settings), shared by the Puck view and Puck chats. */
export type PuckSettings = {
  avatar: { image: string; thumbnail: string };
  /** Pinned in Amp's settings, or else the model of the latest Puck reply (`pinned` false; ID without a provider). */
  model: { model: string; reasoningEffort?: string } | null;
  pinned: boolean;
  fast: boolean;
  settingsURL: string;
};

export const puck = $state<{ settings: PuckSettings | null }>({ settings: null });

let loading: Promise<void> | null = null;
// Coming back from Amp (its settings, or a conversation whose model you changed there) reads the model again.
if (typeof window !== 'undefined') window.addEventListener('focus', () => { if (puck.settings) void loadPuck(true); });
export function purgePuckCache() { loading = null; puck.settings = null; }
/** Loads once per page; `again` reloads, such as after a visit to Amp's settings page. */
export function loadPuck(again = false) {
  if (again) loading = null;
  loading ??= api<PuckSettings>('puck/settings').then(
    (v) => {
      puck.settings = v;
    },
    () => {
      loading = null;
    },
  );
  return loading;
}
