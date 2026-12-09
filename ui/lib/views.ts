/**
 * Views other than Home load when first shown, so opening Cue fetches only Home's code. In development, where each
 * module is its own request, this cuts what a reload waits for by about a third. Once Home is up, `preloadViews`
 * fetches the rest while the page is idle, so the first chat opens without waiting. The Work drawer loads with Home: it opens
 * in the same frame as its button, and keyboard focus moves into it at once.
 */
import { reloadKeepingPlace } from './keep.ts';

const code = {
  chat: () => import('../components/ChatView.svelte'),
  coordinator: () => import('../components/CoordinatorView.svelte'),
  newChat: () => import('../components/NewChat.svelte'),
  puck: () => import('../components/PuckView.svelte'),
  settings: () => import('../components/Settings.svelte'),
  space: () => import('../components/SpaceView.svelte'),
  boxes: () => import('../components/RailMain.svelte'),
};

/**
 * A view's code from before a deploy is gone once the new build serves: opening it reloads into the new build, keeping
 * the place, at most once a minute. Otherwise the view says it could not open (the {:catch} where it is shown).
 */
const shown = <T>(load: () => Promise<T>) => () => load().catch((e) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('cue:view-reload') ?? 0) > 60_000) {
      sessionStorage.setItem('cue:view-reload', String(Date.now()));
      reloadKeepingPlace();
    }
  } catch { /* Storage can be denied; the view then says it could not open. */ }
  throw e;
});
export const views = {
  chat: shown(code.chat),
  coordinator: shown(code.coordinator),
  newChat: shown(code.newChat),
  puck: shown(code.puck),
  settings: shown(code.settings),
  space: shown(code.space),
  boxes: shown(code.boxes),
};

/** Fetches the other views while the page is idle; a failure here changes nothing, and opening the view tries again. */
export function preloadViews() {
  const later = (f: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 1000));
  const quietly = (load: () => Promise<unknown>) => load().catch(() => {});
  // Chats first: they are what Home opens most.
  later(() => void quietly(code.chat).then(() => later(() => { for (const load of Object.values(code)) void quietly(load); })));
}
