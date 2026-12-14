<script lang="ts">
  import { onMount, tick as nextTick } from 'svelte';
  import { fly } from 'svelte/transition';
  import { prefersReducedMotion } from 'svelte/motion';
  import { cubicIn, cubicOut } from 'svelte/easing';
  import { api, BASE, preload, store, FAKE_PREVIEW } from './lib/api.ts';
  import { setCueCheckEvery } from './lib/cue-check.ts';
  import { demoState, demoAllowedHere } from './lib/demo-states.ts';
  import DemoStates from './components/DemoStates.svelte';
  import { sampleOn } from './lib/sample-data.ts';
  import { reloadKeepingPlace } from './lib/keep.ts';
  import { accessError, accessKind, accessScope, onAccessRefused, refuseAccess } from './lib/access.ts';
  import { purgeThreadCaches } from './lib/thread.svelte.ts';
  import { purgeMarkdownCaches } from './lib/markdown.ts';
  import { purgePuckCache } from './lib/puck.svelte.ts';
  import { call, inCall, purgeCall } from './lib/voice.svelte.ts';
  import { dictation } from './lib/dictation.svelte.ts';
  import { browserDictation, browserSpeech } from './lib/browser-speech.svelte.ts';
  import { dialogs } from './lib/dialog.svelte.ts';
  import Icon from './components/Icon.svelte';
  import { setCueBar } from './lib/cue-theme.svelte.ts';
  import CueView from './components/CueView.svelte';
  import Dialogs from './components/Dialogs.svelte';
  import VoiceSetup from './components/VoiceSetup.svelte';
  import type { Box } from './components/RailSide.svelte';
  import { loadSchedules, purgeSchedules } from './lib/schedules.svelte.ts';
  import FloatingCall from './components/FloatingCall.svelte';
  import TalkMode from './components/TalkMode.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import { preloadViews, views } from './lib/views.ts';
  import SignIn from './components/SignIn.svelte';

  const params = new URLSearchParams(location.search);
  /** Inside another page's frame: the app keeps its own drafts and history apart. */
  const embedded = params.get('embedded') === '1';
  if (!embedded) window.name = 'cue-main';

  /** What the main pane shows; kept in the URL, so a reload after a deploy reopens it, and Back and Forward move between views. */
  type View = 'cue' | 'new' | 'chat' | 'space' | 'puck' | 'coordinator' | 'settings' | 'boxes';
  const viewOf = (p: URLSearchParams): View => {
    if (p.get('settings') === '1') return 'settings';
    // Schedules show on their chat or Space now; an old `?rail=scheduled` link opens Cue.
    if (p.get('rail') === 'boxes') return 'boxes';
    if (p.has('puck')) return 'puck';
    if (p.get('space')) return 'space';
    if (p.get('chat')) return 'chat';
    if (p.get('coordinator') === '1') return 'coordinator';
    if (p.get('new') === '1') return 'new';
    return 'cue';
  };
  let view = $state<View>(viewOf(params));
  let accessBlocked = $state(accessError());
  // A helper that lost its account session restarts (the orb's supervisor or the Mac launcher) and verifies the key
  // again (docs/intent-and-direction.md, Verified-account mode). The page waits for it and reloads; it never reuses data from before.
  let reconnectFailed = $state(false);
  /** Couldn't Reconnect's Sign In Again: Amp's sign-in, for an account Amp no longer accepts. */
  let signingIn = $state(false);
  let canSignIn = $state(false);
  /** Why the helper can't confirm the account (server/main.ts): 'refused' asks for a new sign-in, 'unreachable' the network. */
  let heldWhy = $state<string | undefined>();
  /** Sign In Again and Cancel replace the button that had focus; focus moves to the new screen's title. */
  async function showSignIn(on: boolean) { signingIn = on; await nextTick(); document.querySelector<HTMLElement>('.boot h1')?.focus(); }
  async function reconnect(auto = true) {
    reconnectFailed = signingIn = false;
    // Try Again starts over: no reloads counted yet, and no sign-in left running that would hold the helper back.
    if (!auto) { sessionStorage.removeItem('cue:reconnected'); void fetch(`${BASE}api/sign-in`, { method: 'DELETE' }).catch(() => {}); }
    for (const end = Date.now() + 60_000; Date.now() < end; ) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const r = await fetch(`${BASE}api/status`, { cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        // Amp refused the saved key: waiting won't help, so say so now and offer the sign-in.
        if (j.why === 'refused') break;
        if (r.ok || r.status === 401 || r.status === 403 || (j.code !== 'ACCOUNT_ACCESS_UNAVAILABLE' && r.status < 500)) {
          // A refusal soon after the last reload is the same outage: the page stays on Reconnecting until a minute has
          // passed, so it reloads at most once a minute, and after three reloads in five minutes it stops on Couldn't
          // Reconnect rather than reload in a loop.
          let recent: number[] = [];
          try { const saved = JSON.parse(sessionStorage.getItem('cue:reconnected') ?? '[]'); if (Array.isArray(saved)) recent = saved.filter(t => Date.now() - t < 300_000); } catch { /* Start counting again. */ }
          if (auto && recent.length >= 3) break;
          const wait = auto && recent.length ? recent[recent.length - 1] + 60_000 - Date.now() : 0;
          if (wait > 0) await new Promise(r => setTimeout(r, wait));
          sessionStorage.setItem('cue:reconnected', JSON.stringify([...recent, Date.now()]));
          return location.reload();
        }
      } catch { /* The helper is restarting. */ }
    }
    // Sign In Again only where it can help: a helper waiting for an account it can confirm.
    const health = await fetch(`${BASE}api/health`, { cache: 'no-store' }).then(r => r.json(), () => ({}));
    canSignIn = Boolean(health?.held);
    heldWhy = health?.why;
    reconnectFailed = true;
  }
  // A connection demo state shows its screen and never polls or reloads.
  const demo = demoState();
  // A demo call's lines come once Cue is on screen, as in a real call, so the talk can open the ask it names.
  if (demo?.call) { const lines = demo.call.lines ?? []; Object.assign(call, { focus: true, ...demo.call, lines: [] }); setTimeout(() => { if (call.target) call.lines = lines; }, 1500); }
  $effect(() => {
    (window as any).cueShell?.setVoiceState?.(call.target?.kind, call.state);
  });
  if (demo?.connection) {
    refuseAccess('Demo state', 'connection');
    accessBlocked = accessError();
    reconnectFailed = canSignIn = demo.connection === 'failed';
  }
  $effect(() => { if (accessBlocked && accessKind() === 'connection' && !demo?.connection) void reconnect(); });
  /** Demo States show in the developer preview, or with "developer": true in this Cue's settings.json. */
  let developer = $state(FAKE_PREVIEW || demoAllowedHere() || sampleOn());
  let recoveryReady = $state(false);
  let offerSetup = $state(false);
  // Only the helper knows whether this account is on its first look. Empty browser storage isn't proof.
  async function checkFirstUse() {
    const scope = accessScope();
    if (!scope || view !== 'cue' || embedded || FAKE_PREVIEW || demo || sampleOn()) return;
    const key = `scoped:v1:${JSON.stringify([scope, 'setup:seen'])}`;
    if (store.get(key)) return;
    try {
      const { first } = await api<{ first: boolean }>('cue/catch-up');
      if (typeof first !== 'boolean' || scope !== accessScope() || view !== 'cue' || store.get(key)) return;
      // Show at most once, even if catch-up never finishes. Skip the invitation if storage is unavailable.
      store.set(key, '1');
      offerSetup = first && store.get(key) === '1';
    } catch { /* Optional: never delay or replace Home. */ }
  }
  // Mount storage consumers only after a current helper reply, never under a previous page's identity.
  // A first run that is not signed in to Amp goes straight to the sign-in screen.
  // Home's own reads start now too, alongside these checks, rather than one round trip later when Home mounts.
  onMount(() => {
    if (view === 'cue') preload('cue', 'coordinator', 'puck/settings');
    Promise.allSettled([api('settings').then((s) => { if (s?.developer === true) developer = true; }), api('signed-in')]).then(([, auth]) => {
      if (auth.status === 'fulfilled' && auth.value?.ok === true) void checkFirstUse();
      recoveryReady = true;
      preloadViews();
    });
  });
  let chatId = $state<string | null>(params.get('chat'));
  let spaceId = $state<string | null>(params.get('space'));
  let childId = $state<string | null>(params.get('child'));
  let puckId = $state<string | null>(params.get('puck') || null);
  let sourceMessage = $state<string | undefined>(params.get('message') || undefined);
  let sourceDialog = $state<{ requestId: string; revision?: string }>();
  let coordinatorTopic = $state<string | null>(params.get('topic'));
  let coordinatorSeen = $state(viewOf(params) === 'coordinator');
  let cueSeen = $state(viewOf(params) === 'cue');
  $effect(() => { if (view === 'cue') cueSeen = true; });
  $effect(() => { if (view === 'coordinator') coordinatorSeen = true; });
  let newProject = $state<{ id: string; name: string } | null>(null);
  /** The box picked in the Boxes list. */
  let railItem = $state<string | null>(params.get('item'));

  /** The rail (docs/intent-and-direction.md, "Navigation"): Home, Boxes and Settings. Chats, Spaces and Puck belong to Home. */
  const section = $derived(view === 'boxes' ? view : view === 'settings' ? 'settings' : 'home');
  let boxes = $state<Box[] | null>(null);
  let railErrors = $state<Record<string, string | null>>({});
  // Schedules show on their chat or Space (docs/build-plan.md, "Schedules on their work"): read on load, then every minute.
  // After the first helper reply, which confirms the account: a failed read can then fall back to the last list kept for it.
  $effect(() => {
    if (accessBlocked || !recoveryReady) return;
    loadSchedules();
    const t = setInterval(loadSchedules, 60_000);
    return () => clearInterval(t);
  });
  async function loadRail(kind: 'boxes') {
    try {
      boxes = await api<Box[]>('boxes');
      railErrors[kind] = null;
    } catch (e: any) {
      railErrors[kind] = e.message;
    }
  }
  // Load on entry, then every minute while shown, so next runs stay current.
  $effect(() => {
    if (accessBlocked || view !== 'boxes') return;
    const kind = view;
    loadRail(kind);
    const t = setInterval(() => loadRail(kind), 60_000);
    return () => clearInterval(t);
  });
  const shownItem = $derived(railItem);
  /** Escape hides the rail's tooltips until the pointer leaves the item or focus moves. */
  let tipsOff = $state(false);
  type RailId = 'home' | 'boxes' | 'settings';
  /** A rail item only navigates: Home always opens Home, and Settings again returns Home. */
  function rail(id: RailId) {
    closeWork();
    if (id === 'home' || (id === 'settings' && view === 'settings')) return go('cue');
    if (id === 'settings') return go('settings');
    if (view !== id || railItem) ((railItem = null), go(id));
  }
  function finishOffer(open: boolean) {
    offerSetup = false;
    if (!open) {
      document.querySelector<HTMLElement>('[data-rail="home"]')?.focus({ preventScroll: true });
      return;
    }
    closeWork();
    go('settings');
    const url = new URL(location.href);
    url.hash = 'tab-setup';
    history.replaceState(null, '', url);
  }
  function newBox() {
    // New Box, as in Amp: New Chat with a request for one, not sent.
    // An unsent draft stays; the request goes after it.
    const draft = store.get('compose:new')?.trim();
    store.set('compose:new', draft ? `${draft}\n\nCreate a new Amp box for me.` : 'Create a new Amp box for me.');
    newProject = null;
    go('new');
  }
  let data = $state<any>(null);
  let listError = $state<string | null>(null);
  type Live = { deployError: { sha: string | null; at: string | null; message: string } | null; fallback: { from: string; running: string; reason: string | null } | null; update?: Update };
  type Update = { mode: 'auto' | 'ask'; checkedAt: string | null; step: string | null; ready: { sha: string; subject: string; at: string; applyAt: string | null } | null; available?: { sha: string; subject: string } | null; launcherChanged: boolean };
  let status = $state<{ lastGood: boolean; buildId: string; live: Live | null } | null>(null);
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  /** Status changes with deploys (a failed one shows in the sidebar's foot), so it is read again on their events. */
  const readStatus = () => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => api('status').then((s) => (status = s)).catch(() => {}), 300);
  };
  onMount(() => onAccessRefused((message, scope) => {
    accessBlocked = message;
    data = status = boxes = newProject = null;
    purgeSchedules();
    coordinatorSeen = cueSeen = false;
    railErrors = {};
    workOpen = false;
    clearTimeout(statusTimer);
    store.clearProtected(scope);
    purgeThreadCaches();
    purgeMarkdownCaches();
    purgePuckCache();
    purgeCall();
    dialogs.ask?.resolve(false);
    dialogs.ask = null;
    dialogs.toast = null;
  }));
  let tick = $state(0);

  /**
   * Work (docs/intent-and-direction.md, "Navigation"): projects, Spaces and chats in a temporary drawer beside the rail,
   * as in the prototype. Home's Work button or ⌘B opens it from any view; picking something, Escape, a click outside
   * or Tab past its end closes it. Nothing docks: the work is reached, not kept in view.
   */
  let workOpen = $state(false);
  let drawerEl = $state<HTMLElement>();
  /** The control that opened the drawer from the keyboard (Enter, Space or ⌘B): focus returns there on close. */
  let workOpener: HTMLElement | null = null;
  function openWork(keyboard: boolean) {
    // Only a control already showing keyboard focus (or a text field) gets it back, so a clicked button never gains a ring.
    workOpener = keyboard && document.activeElement instanceof HTMLElement && document.activeElement.matches(':focus-visible') ? document.activeElement : null;
    workOpen = true;
    // Focus goes to the drawer itself, not its first row, so no row shows a ring until Tab moves into the list.
    nextTick().then(() => drawerEl?.focus({ preventScroll: true }));
  }
  function closeWork() {
    if (!workOpen) return;
    const hadFocus = Boolean(drawerEl?.contains(document.activeElement));
    const opener = workOpener;
    workOpen = false;
    workOpener = null;
    // Focus inside the drawer would be lost with it. After a keyboard open it goes back to the opener; after a pointer
    // open it is dropped, so Escape does not draw a ring on the Work button. A new view that took focus keeps it.
    if (hadFocus) nextTick().then(() => {
      if (document.activeElement && document.activeElement !== document.body && !document.activeElement.closest('.drawer')) return;
      // The rail's Work takes focus back without showing its tooltip again, as after Escape on the other rail items.
      if (opener?.isConnected) (opener.focus(), (tipsOff = true));
      else (document.activeElement as HTMLElement | null)?.blur();
    });
  }
  const toggleWork = (keyboard: boolean) => (workOpen ? closeWork() : openWork(keyboard));
  /** Menus and dialogs opened from the drawer, and the Work button itself, count as inside it. */
  const inside = (t: EventTarget | null) => t instanceof Node && Boolean(drawerEl?.contains(t) || (t instanceof Element && t.closest('dialog, .menu, [aria-controls="work"]')));
  const focusOut = (e: FocusEvent) => workOpen && e.relatedTarget && !inside(e.relatedTarget) && closeWork();

  const onkey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      tipsOff = true;
      // Escape in a menu, a dialog or a field inside the drawer belongs to that control.
      const t = e.target instanceof Element ? e.target : null;
      if (workOpen && !t?.closest('.menu, dialog') && !(drawerEl?.contains(t) && t?.matches('input, textarea'))) closeWork();
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') (e.preventDefault(), toggleWork(true));
    // Cmd+, opens Settings, as in Mac apps. The Mac app's Settings… menu item sends the same through cue-shell-shortcut.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === ',') (e.preventDefault(), openSettings());
  };
  /** Not behind an open confirmation: it would change the page under the question. */
  const openSettings = () => !document.querySelector('dialog[open]') && (closeWork(), view !== 'settings' && go('settings'));
  $effect(() => {
    const onshell = (e: Event) => (e as CustomEvent<{ id: string }>).detail?.id === 'settings' && openSettings();
    window.addEventListener('cue-shell-shortcut', onshell);
    return () => window.removeEventListener('cue-shell-shortcut', onshell);
  });
  const onpointerdown = (e: PointerEvent) => workOpen && !inside(e.target) && closeWork();

  const all = $derived(data ? [...data.pinned, ...data.projects.flatMap((p: any) => [...p.spaces, ...p.chats]), ...data.spaces, ...data.recent] : []);
  const find = (id: string | null) => all.find((i: any) => i.id === id);

  // Refreshes overlap (timer, focus, after a change); a list that started earlier never replaces a newer one, or a chat
  // just archived could come back from a list read before the archive (lib/optimistic.svelte.ts).
  let refreshes = 0, applied = 0;
  async function refresh() {
    const n = ++refreshes;
    try {
      const d = await api('sidebar');
      if (n < applied) return;
      applied = n;
      data = d;
      listError = null;
    } catch (e: any) {
      listError = e.message;
    }
  }

  /** Each new view gets its own history entry, as in Amp; replace is for a view that is gone (a deleted chat). */
  function setUrl(replace = false) {
    const u = new URL(location.href);
    if (view !== 'settings' && u.hash === '#tab-setup') u.hash = '';
    // Reopening the chat or Space already shown keeps its schedules view: the same ChatView stays, list open.
    const where = (q: URLSearchParams) => ['chat', 'space', 'child'].map((k) => q.get(k) ?? '').join('|');
    const before = where(u.searchParams);
    const keptView = u.searchParams.get('view');
    for (const k of ['new', 'chat', 'space', 'child', 'puck', 'coordinator', 'topic', 'settings', 'rail', 'item', 'message', 'view']) u.searchParams.delete(k);
    if (view === 'new') u.searchParams.set('new', '1');
    if (view === 'coordinator') {
      u.searchParams.set('coordinator', '1');
      if (coordinatorTopic) u.searchParams.set('topic', coordinatorTopic);
    }
    if (view === 'chat' && chatId) u.searchParams.set('chat', chatId);
    if (view === 'space' && spaceId) {
      u.searchParams.set('space', spaceId);
      if (childId) u.searchParams.set('child', childId);
    }
    if (view === 'puck') u.searchParams.set('puck', puckId ?? '');
    if (sourceMessage && (view === 'chat' || view === 'space' || view === 'puck')) u.searchParams.set('message', sourceMessage);
    if (view === 'settings') u.searchParams.set('settings', '1');
    if (view === 'boxes') {
      u.searchParams.set('rail', view);
      if (railItem) u.searchParams.set('item', railItem);
    }
    if (keptView && (view === 'chat' || view === 'space') && where(u.searchParams) === before) u.searchParams.set('view', keptView);
    if (u.href === location.href) return;
    // The editor's preview frame shares the editor window's history, so it only replaces.
    if (replace || embedded) history.replaceState(null, '', u);
    else history.pushState(null, '', u);
  }
  function go(v: View, replace = false, message?: string) {
    if (v === 'settings') offerSetup = false;
    sourceDialog = undefined;
    sourceMessage = message;
    view = v;
    setUrl(replace);
  }
  // Back and Forward: show the view the URL names.
  $effect(() => {
    const onpop = () => {
      const p = new URLSearchParams(location.search);
      view = viewOf(p);
      chatId = p.get('chat');
      spaceId = p.get('space');
      childId = p.get('child');
      puckId = p.get('puck') || null;
      sourceMessage = p.get('message') || undefined;
      sourceDialog = undefined;
      coordinatorTopic = p.get('topic');
      railItem = p.get('item');
      newProject = null;
    };
    window.addEventListener('popstate', onpop);
    return () => window.removeEventListener('popstate', onpop);
  });
  function open(id: string, kind: 'chat' | 'space', replace = false, message?: string) {
    if (kind === 'space') ((spaceId = id), (childId = null), go('space', replace, message));
    else ((chatId = id), go('chat', replace, message));
  }

  $effect(() => {
    if (accessBlocked) return;
    refresh();
    readStatus();
    const t = setInterval(refresh, 15000);
    const onFocus = () => refresh();
    // A thread chip in a transcript opens that thread here.
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      // A thread inside the open Space opens beside its posts, as from its Chats pane.
      if (d.inSpace && view === 'space' && spaceId === d.inSpace) return ((childId = d.id), (sourceMessage = undefined), setUrl());
      open(d.id, d.space ? 'space' : 'chat', false, d.message);
      if (d.dialog) sourceDialog = d.dialog;
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('cue-open', onOpen);
    return () => (clearInterval(t), window.removeEventListener('focus', onFocus), window.removeEventListener('cue-open', onOpen));
  });

  // Only send readiness while a notice is pending. A call or dictation in another window counts too.
  const shell = (window as any).cueShell;
  const notices = FAKE_PREVIEW || demo || sampleOn() || embedded ? 'off' : shell?.platform === 'mac' && shell.notify ? 'mac' : 'web';
  const urgentMessage = 'Something urgent needs your attention in Cue.';
  let gap = $state<string | null>(null), urgent = $state(false);
  let sequence = 0;
  let focused = $state(document.hasFocus()), editing = $state(false), activeInput = $state(false);
  let busy = $derived(!recoveryReady || accessBlocked || inCall() || dictation.active || dictation.busy ||
    browserDictation.active || browserDictation.busy || browserSpeech.speaking || dialogs.ask || dialogs.toast ||
    editing || activeInput || urgent);
  onMount(() => {
    let timer: number;
    const activity = (event?: Event) => {
      // Removing a focused tab or button during render fires blur synchronously. Read the settled focus instead.
      if (event?.type === 'blur' || event?.type === 'focus') return queueMicrotask(() => activity());
      focused = document.hasFocus();
      editing = !document.hidden && focused && !!document.activeElement?.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
      activeInput = true;
      clearTimeout(timer);
      timer = window.setTimeout(() => activeInput = false, 1500);
    };
    const events = ['focus', 'blur', 'keydown', 'input', 'pointerdown', 'visibilitychange'];
    for (const event of events) window.addEventListener(event, activity, true);
    activity();
    return () => {
      for (const event of events) window.removeEventListener(event, activity, true);
      clearTimeout(timer);
    };
  });
  function reportGap(displayed?: boolean) {
    if (!gap || accessBlocked) return;
    const report = { token: gap, sequence: ++sequence, ready: !busy, focused, displayed };
    const send = () => void api('cue/gap', report).catch(() => {
      if (report.token === gap) setTimeout(() => {
        if (report.token === gap && (displayed !== undefined || report.sequence === sequence)) send();
      }, 5000);
    });
    send();
  }
  $effect(() => reportGap());
  function offerUrgent() {
    if (!gap || accessBlocked) return;
    // Never queue a stale notice locally through a call. The helper rechecks at the next gap.
    if (busy || (document.hidden && notices !== 'mac')) return reportGap(false);
    if (!document.hidden) urgent = true;
    else shell.notify({ title: 'Cue', body: urgentMessage });
    reportGap(true);
  }
  $effect(() => {
    if (!urgent) return;
    const timer = setTimeout(() => urgent = false, 7000);
    return () => clearTimeout(timer);
  });

  // Reload when the served UI changes (after a deploy whose built UI differs), so the page runs the new UI. A docs-only
  // or server-only deploy keeps the page. The open view, typed text, open folds and scroll positions survive.
  $effect(() => {
    if (accessBlocked) return;
    let ui: string | null = null;
    let greeted = false;
    let es: EventSource;
    const check = (h: string | null | undefined) => {
      if (!h) return;
      if (ui && h !== ui) reloadKeepingPlace();
      ui = h;
    };
    const connect = () => {
      es?.close();
      gap = null;
      es = new EventSource(`${BASE}api/events?visible=${document.hidden ? 0 : 1}&notices=${notices}`);
      es.addEventListener('cue-gap', e => gap = JSON.parse((e as MessageEvent).data));
      es.addEventListener('cue-urgent', offerUrgent);
      es.addEventListener('cue', () => tick++);
      es.addEventListener('access-refused', () => refuseAccess('Cue lost its connection to your Amp account.', 'connection'));
      // A hello after the first (the helper restarted, or the page came back) refreshes the views; the first comes as
      // they load, so it would only read everything twice.
      es.addEventListener('hello', (e) => {
        check(JSON.parse((e as MessageEvent).data).uiHash);
        if (greeted) tick++;
        else void setCueCheckEvery().catch(() => {});
        greeted = true;
        readStatus();
      });
      es.addEventListener('deploy', (e) => (check(JSON.parse((e as MessageEvent).data).uiHash), readStatus()));
      es.addEventListener('update', () => (tick++, readStatus()));
    };
    // A back/forward-cached page is not unmounted. Release its HTTP stream before navigation.
    const hide = () => es.close();
    const show = (e: PageTransitionEvent) => { if (e.persisted) connect(); };
    const wake = () => { void api('cue/catch-up', {}).catch(() => {}); };
    connect();
    window.addEventListener('cue-wake', wake);
    document.addEventListener('visibilitychange', connect);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      es.close();
      gap = null;
      urgent = false;
      window.removeEventListener('cue-wake', wake);
      document.removeEventListener('visibilitychange', connect);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  });
</script>

{#snippet unopened()}<div class="boot now" role="alert"><h1>Couldn't Open This</h1><p>This part of the page didn't load.</p><div class="actions"><button class="primary" onclick={() => location.reload()}>Reload</button></div></div>{/snippet}
{#snippet pulse()}<span class="pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
{#if accessBlocked}
  <!-- The words name Amp and the person's account, never the helper, keys or the coordinator's internals. -->
  <div class="boot now" role="alert">
    {#if accessKind() === 'connection' && !reconnectFailed}
      {@render pulse()}<h1>Reconnecting to Amp</h1><p>This page comes back by itself, where you left off.</p>
    {:else if accessKind() === 'connection' && signingIn}
      <h1 tabindex="-1">Sign In to Amp</h1>
      <SignIn again oncancel={() => showSignIn(false)} />
    {:else if accessKind() === 'connection'}
      {#if heldWhy === 'refused' && canSignIn}
        <h1 tabindex="-1">Sign In to Amp Again</h1><p>Amp no longer accepts this computer's sign-in.</p>
        <div class="actions"><button class="primary" onclick={() => showSignIn(true)}>Sign In Again</button><button class="link" onclick={() => reconnect(false)}>Try Again</button></div>
      {:else}
        <h1 tabindex="-1">Couldn't Reconnect</h1><p>{heldWhy === 'unreachable' ? 'Amp didn\'t answer. Check your internet connection, then try again.' : 'Amp didn\'t confirm your account. Try again, or sign in again.'}</p>
        <div class="actions"><button class="primary" onclick={() => reconnect(false)}>Try Again</button>{#if canSignIn}<button class="link" onclick={() => showSignIn(true)}>Sign In Again</button>{/if}</div>
      {/if}
    {:else if accessKind() === 'signedout'}
      <h1>Sign In to Amp</h1>
      <SignIn />
    {:else}
      <h1>Sign In to Continue</h1><p>Amp couldn't confirm you own this page. If you're signed in to Amp as someone else, sign out first.</p>
      <div class="actions"><button class="primary" onclick={() => location.reload()}>Try Again</button><a href="https://ampcode.com/auth/sign-out" target="_blank" rel="noopener noreferrer">Sign Out of Amp</a></div>
    {/if}
  </div>
{:else if !recoveryReady}
  <!-- The moment before Home appears: Cue's name and the pulse, as in ui/index.html; Home names what it is waiting for. -->
  <div class="boot" role="status" aria-label="Opening Cue"><span class="mark" aria-hidden="true">Cue</span>{@render pulse()}</div>
{:else}
  <div class="app">
    <nav class="rail" class:tips-off={tipsOff} aria-label="Sections">
      {#snippet item(id: RailId, label: string, icon: 'home' | 'boxes' | 'settings')}
        <button
          class="icon"
          data-rail={id}
          aria-label={label}
          aria-current={section === id ? 'page' : undefined}
          onclick={() => rail(id)}
          onpointerleave={() => (tipsOff = false)}
          onfocus={() => (tipsOff = false)}
        >
          <Icon name={icon} size={20} />
          <span class="tip" aria-hidden="true">{label}</span>
        </button>
      {/snippet}
      {@render item('home', 'Home', 'home')}
      {@render item('boxes', 'Boxes', 'boxes')}
      <!-- Work, secondary to the sections: a smaller, quieter icon that opens the drawer, as Home's Work button and ⌘B do. -->
      <button class="icon work" aria-label="Work" aria-keyshortcuts="Meta+B Control+B" aria-controls="work" aria-expanded={workOpen} onclick={(e) => toggleWork(e.detail === 0)} onpointerleave={() => (tipsOff = false)} onfocus={() => (tipsOff = false)}>
        <Icon name="work" size={18} />
        {#if !workOpen}<span class="tip" aria-hidden="true">Work</span>{/if}
      </button>
      <span class="grow"></span>
      {#if developer || demo}<DemoStates preview={FAKE_PREVIEW} />{/if}
      {@render item('settings', 'Settings', 'settings')}
    </nav>
    {#if workOpen}
    <aside id="work" class="drawer" aria-label="Work" tabindex="-1" bind:this={drawerEl} onfocusout={focusOut} in:fly={{ x: -16, duration: prefersReducedMotion.current ? 0 : 200, easing: cubicOut }} out:fly={{ x: -16, duration: prefersReducedMotion.current ? 0 : 150, easing: cubicIn }}>
      <Sidebar
        {data}
        error={listError}
        lastGood={Boolean(status?.lastGood)}
        live={status?.live ?? null}
        {view}
        selected={view === 'chat' ? chatId : view === 'space' ? spaceId : null}
        onopen={(id, kind) => (open(id, kind), closeWork())}
        onnew={(p) => ((newProject = p ?? null), go('new'), closeWork())}
        onchange={refresh}
        onclose={closeWork}
      />
    </aside>
    {/if}
    <main>
      <FloatingCall current={view === 'puck' ? `puck:${puckId ?? ''}` : view === 'space' ? `${childId ? 'chat' : 'space'}:${childId ?? spaceId}` : view === 'chat' ? `chat:${chatId}` : view === 'new' ? 'new:' : view} />
      {#if offerSetup && view === 'cue' && !inCall()}
        <div class="setup-offer">
          <button class="link" onclick={() => finishOffer(true)}>Set up voice and worker reports</button>
          <button class="icon" aria-label="Dismiss setup suggestion" onclick={() => finishOffer(false)}><Icon name="close" size={15} /></button>
        </div>
      {/if}
      <div class="main-content">
      {#if cueSeen}<div class="coordinator-entry" hidden={view !== 'cue'}><CueView active={view === 'cue'} version={tick} workOpen={workOpen} projectNames={Object.fromEntries((data?.projects ?? []).map((p: any) => [p.id, p.name]))} titles={Object.fromEntries(all.map((i: any) => [i.id, i.title]))} onwork={toggleWork} onpuck={() => { puckId = null; go('puck'); }} /></div>{/if}
      {#if coordinatorSeen}<div class="coordinator-entry" hidden={view !== 'coordinator'}>{#await views.coordinator() then { default: CoordinatorView }}<CoordinatorView active={view === 'coordinator'} requestedTopic={coordinatorTopic} ontopic={id => { coordinatorTopic = id; setUrl(true); }} />{:catch}{@render unopened()}{/await}</div>{/if}
      {#if view === 'settings'}
        {#await views.settings() then { default: Settings }}<Settings {tick} onopen={(id, kind) => (open(id, kind), refresh())} onstatus={(s) => (status = s)} onchange={refresh} ontrythemes={() => { setCueBar(true); go('cue'); }} />{:catch}{@render unopened()}{/await}
      {:else if view === 'boxes'}
        {#await views.boxes() then { default: RailMain }}<RailMain {boxes} selected={shownItem} error={railErrors.boxes ?? null} onretry={() => loadRail('boxes')} onselect={(name) => ((railItem = name), setUrl())} onnewbox={newBox} />{:catch}{@render unopened()}{/await}
      {:else if view === 'coordinator' || view === 'cue'}
        <!-- The coordinator stays mounted above while another view is open. -->
      {:else if view === 'puck'}
        {#await views.puck() then { default: PuckView }}<PuckView conversation={puckId} {sourceMessage} onopen={(id, replace) => ((puckId = id), (sourceMessage = undefined), setUrl(replace))} />{:catch}{@render unopened()}{/await}
      {:else if view === 'space' && spaceId}
        {#key spaceId}{#await views.space() then { default: SpaceView }}
          <SpaceView
            onwork={toggleWork}
            {workOpen}
            space={spaceId}
            child={childId}
            {sourceMessage}
            title={find(spaceId)?.title ?? 'Space'}
            pinned={Boolean(find(spaceId)?.pinned)}
            onchild={(id, replace) => ((childId = id), (sourceMessage = undefined), setUrl(replace))}
            onchange={refresh}
            onremoved={() => (refresh(), go('cue', true))}
          />
        {:catch}{@render unopened()}{/await}{/key}
      {:else if view === 'chat' && chatId}
        {#key chatId}
          {#await views.chat() then { default: ChatView }}<ChatView routed id={chatId} onwork={toggleWork} {workOpen} {sourceMessage} {sourceDialog} fallbackTitle={find(chatId)?.title} pinned={Boolean(find(chatId)?.pinned)} onactivity={refresh} onchange={refresh} onremoved={() => (refresh(), go('cue', true))} />{:catch}{@render unopened()}{/await}
        {/key}
      {:else}
        {#key newProject?.id}
          {#await views.newChat() then { default: NewChat }}<NewChat project={newProject} onclearproject={() => (newProject = null)} oncreated={(id) => (open(id, 'chat', true), refresh())} />{:catch}{@render unopened()}{/await}
        {/key}
      {/if}
      </div>
    </main>
  </div>
{/if}

{#if !accessBlocked && call.focus && (inCall() || call.error) && call.target}
  {@const p = find(call.thread ?? call.target.thread)}
  <TalkMode project={p?.projectId ? { id: p.projectId, name: p.projectName } : call.target.project ?? null} />
{/if}
{#if !accessBlocked}<Dialogs /><VoiceSetup />{/if}
{#if !accessBlocked && urgent}<div class="urgency" role="status">{urgentMessage}</div>{/if}
<!-- Demo States are for developers only: in the rail above Settings, or at the bottom left on screens without the rail. -->
{#if (developer || demo) && (accessBlocked || !recoveryReady)}<DemoStates preview={FAKE_PREVIEW} floating />{/if}
<svelte:window onkeydown={onkey} {onpointerdown} />

<style>
  .urgency { position: fixed; top: var(--sp-4); left: 50%; transform: translateX(-50%); z-index: 60; pointer-events: none; padding: var(--sp-2) var(--sp-3); background: var(--bg-raised); color: var(--fg); border: 1px solid var(--rule); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  /* The content area is a card on the rail's ground, as in Codex: rounded, set apart only by its lighter color
     (docs/design-system.md, Shell). Home, Boxes and Settings all sit on it. */
  .app { display: grid; grid-template-columns: var(--rail-w) 1fr; height: 100%; background: var(--bg-side); }
  main { display: flex; flex-direction: column; min-width: 0; min-height: 0; margin: var(--sp-2) var(--sp-2) var(--sp-2) 0; border-radius: var(--radius-l); background: var(--bg); overflow: hidden; }
  .main-content { flex: 1; min-height: 0; }
  .setup-offer { display: flex; align-items: center; justify-content: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-3); border-bottom: 1px solid var(--rule); font-size: var(--text-s); }
  .setup-offer .icon { color: var(--muted); flex: none; }
  .coordinator-entry { height: 100%; min-height: 0; }
  .coordinator-entry[hidden] { display: none; }
  /* The rail: icons with a tooltip on hover and focus, and a selected state (docs/design-system.md, Shell). */
  .rail { position: relative; z-index: 21; display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); padding: var(--sp-3) 0 var(--sp-2); }
  .rail .icon { position: relative; width: 32px; height: 32px; color: var(--muted); }
  /* On the ground, the current item and a hovered one step forward to the card's color, as in Codex. */
  .rail .icon:hover:not(:disabled) { background: color-mix(in srgb, var(--bg) 60%, transparent); }
  .rail .icon[aria-current='page'] { background: var(--bg); color: var(--fg); }
  .rail .work { color: var(--faint); }
  .rail .work[aria-expanded='true'], .rail .work:hover:not(:disabled) { color: var(--fg); }
  .rail .tip { display: none; position: absolute; left: 40px; top: 50%; transform: translateY(-50%); padding: var(--sp-1) var(--sp-2); border-radius: var(--radius-s); white-space: nowrap; background: var(--bg-raised); color: var(--fg); font-size: var(--text-s); line-height: 1.2; box-shadow: var(--shadow-pop); pointer-events: none; }
  .rail:not(.tips-off) .icon:hover .tip, .rail:not(.tips-off) .icon:focus-visible .tip { display: block; }
  /* The Work drawer: a temporary card beside the rail that slides in and out (docs/design-system.md, Shell). It moves
     only while it slides, so the menus and hover cards inside it stay fixed to the window once it rests. */
  .drawer { box-sizing: border-box; position: fixed; z-index: 20; top: var(--sp-2); bottom: var(--sp-2); left: var(--rail-w); width: min(var(--sidebar-w), calc(100vw - var(--rail-w) - var(--sp-5))); display: flex; flex-direction: column; min-height: 0; overflow: hidden; background: var(--bg-raised); border: 1px solid var(--rule); border-radius: var(--radius-l); box-shadow: var(--shadow-pop); }
  .drawer:focus { outline: none; }
  .grow { flex: 1; }
</style>
