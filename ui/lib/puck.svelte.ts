import { api } from './api.ts';

/** Puck's look and model from Amp's settings (GET /api/puck/settings), shared by the Puck view and Puck chats. */
export type PuckSettings = {
  avatar: { image: string; thumbnail: string };
  model: { model: string; reasoningEffort?: string } | null;
  fast: boolean;
  settingsURL: string;
};

export const puck = $state<{ settings: PuckSettings | null }>({ settings: null });

let loading: Promise<void> | null = null;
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
