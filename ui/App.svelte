<script lang="ts">
  import { onMount, tick as nextTick } from 'svelte';
  import { api, BASE, store, FAKE_PREVIEW } from './lib/api.ts';
  import { reloadKeepingPlace } from './lib/keep.ts';
  import { accessError, accessKind, onAccessRefused, refuseAccess } from './lib/access.ts';
  import { purgeThreadCaches } from './lib/thread.svelte.ts';
  import { purgeMarkdownCaches } from './lib/markdown.ts';
  import { purgePuckCache } from './lib/puck.svelte.ts';
  import { purgeCall } from './lib/voice.svelte.ts';
  import { dialogs } from './lib/dialog.svelte.ts';
  import { purgeComposerCaches } from './components/Composer.svelte';
  import { purgeModelCache } from './components/ModelPicker.svelte';
  import Icon from './components/Icon.svelte';
  import Modal from './components/Modal.svelte';
  import ChatView from './components/ChatView.svelte';
  import CoordinatorView from './components/CoordinatorView.svelte';
  import { setCueBar } from './lib/cue-theme.svelte.ts';
  import CueView from './components/CueView.svelte';
  import Dialogs from './components/Dialogs.svelte';
  import NewChat from './components/NewChat.svelte';
  import RailMain from './components/RailMain.svelte';
  import RailSide, { activeOf, type Automation, type Box } from './components/RailSide.svelte';
  import PuckView from './components/PuckView.svelte';
  import Settings from './components/Settings.svelte';
  import Sidebar from './components/Sidebar.svelte';
  import SpaceView from './components/SpaceView.svelte';
  import FloatingCall from './components/FloatingCall.svelte';

  const params = new URLSearchParams(location.search);
  /** Inside another page's frame: the app keeps its own drafts and history apart. */
  const embedded = params.get('embedded') === '1';
  if (!embedded) window.name = 'amc-main';

  /** What the main pane shows; kept in the URL, so a reload after a deploy reopens it, and Back and Forward move between views. */
  type View = 'cue' | 'new' | 'chat' | 'space' | 'puck' | 'coordinator' | 'settings' | 'scheduled' | 'boxes';
  const viewOf = (p: URLSearchParams): View => {
    if (p.get('settings') === '1') return 'settings';
    if (p.get('rail') === 'scheduled' || p.get('rail') === 'boxes') return p.get('rail') as View;
    if (p.has('puck')) return 'puck';
    if (p.get('space')) return 'space';
    if (p.get('chat')) return 'chat';
    if (p.get('coordinator') === '1') return 'coordinator';
    if (p.get('new') === '1') return 'new';
    return 'cue';
  };
  let view = $state<View>(viewOf(params));
  let accessBlocked = $state(accessError());
  // A helper that lost its account session exits and is restarted, verifying the same key and owner again
  // (docs/intent-and-direction.md). The page waits for it and reloads; it never reuses data from before.
  let reconnectFailed = $state(false);
  async function reconnect(auto = true) {
    reconnectFailed = false;
    if (!auto) sessionStorage.removeItem('amc:reconnected');
    for (const end = Date.now() + 60_000; Date.now() < end; ) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const r = await fetch(`${BASE}api/status`, { cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (r.ok || r.status === 401 || r.status === 403 || (j.code !== 'ACCOUNT_ACCESS_UNAVAILABLE' && r.status < 500)) {
          // One automatic reload per outage: a refusal within a minute of the last one is the same outage, so stop and
          // offer Try Again instead of reloading in a loop. A later outage gets its own automatic reload.
          if (auto && Date.now() - Number(sessionStorage.getItem('amc:reconnected') ?? 0) < 60_000) break;
          sessionStorage.setItem('amc:reconnected', String(Date.now()));
          return location.reload();
        }
      } catch { /* The helper is restarting. */ }
    }
    reconnectFailed = true;
  }
  $effect(() => { if (accessBlocked && accessKind() === 'connection') void reconnect(); });
  let recoveryReady = $state(false);
  // Mount storage consumers only after a current helper reply, never under a previous page's identity.
  onMount(() => { api('settings').catch(() => {}).finally(() => { recoveryReady = true; }); });
  let chatId = $state<string | null>(params.get('chat'));
  let spaceId = $state<string | null>(params.get('space'));
  let childId = $state<string | null>(params.get('child'));
  let puckId = $state<string | null>(params.get('puck') || null);
  let sourceMessage = $state<string | undefined>(params.get('message') || undefined);
  let coordinatorTopic = $state<string | null>(params.get('topic'));
  let coordinatorSeen = $state(viewOf(params) === 'coordinator');
  let cueSeen = $state(viewOf(params) === 'cue');
  $effect(() => { if (view === 'cue') cueSeen = true; });
  $effect(() => { if (view === 'coordinator') coordinatorSeen = true; });
  let newProject = $state<{ id: string; name: string } | null>(null);
  /** The automation or box picked in the rail's Scheduled or Boxes list. */
  let railItem = $state<string | null>(params.get('item'));

  /** The rail (docs/build-plan.md, "Rail"): Home is the sidebar and its views; Scheduled and Boxes replace the list; Settings keeps Home's list. */
  // Scheduled is a group inside Work (Home), not a rail item (decided 2026-12-07).
  const section = $derived(view === 'boxes' ? view : view === 'settings' ? 'settings' : 'home');
  let automations = $state<Automation[] | null>(null);
  let boxes = $state<Box[] | null>(null);
  let railErrors = $state<Record<string, string | null>>({});
  async function loadRail(kind: 'scheduled' | 'boxes') {
    try {
      if (kind === 'scheduled') automations = await api<Automation[]>('automations');
      else boxes = await api<Box[]>('boxes');
      railErrors[kind] = null;
    } catch (e: any) {
      railErrors[kind] = e.message;
    }
  }
  // Load on entry, then every minute while shown, so next runs stay current.
  $effect(() => {
    if (accessBlocked || (view !== 'scheduled' && view !== 'boxes')) return;
    const kind = view;
    loadRail(kind);
    const t = setInterval(() => loadRail(kind), 60_000);
    return () => clearInterval(t);
  });
  /** The automation shown: the picked one, else the first active one, else the first. One choice for the list and the pane. */
  const shownItem = $derived(
    view === 'scheduled'
      ? ((automations?.find((a) => a.id === railItem) ?? activeOf(automations ?? [])[0] ?? automations?.[0])?.id ?? null)
      : railItem,
  );
  /** Escape hides the rail's tooltips until the pointer leaves the item or focus moves. */
  let tipsOff = $state(false);
  function goHome() {
    go('cue');
  }
  type RailId = 'home' | 'scheduled' | 'boxes' | 'settings';
  function rail(id: RailId, e?: MouseEvent) {
    // With the sidebar hidden, a click navigates and shows the item's list as a flyout; it does not dock the sidebar.
    if (hidden) {
      clearTimeout(flyTimer);
      if (id === 'settings') closeFly();
      else {
        flyout = id;
        // From the keyboard (Enter or Space), focus moves into the flyout.
        if (e?.detail === 0) nextTick().then(() => asideEl?.querySelector<HTMLElement>('button, input, [tabindex="0"]')?.focus());
      }
    }
    if (id === 'settings') return view === 'settings' ? goHome() : go('settings');
    if (id === 'home') return goHome();
    if (view !== id) ((railItem = null), go(id));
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
  type Update = { mode: 'auto' | 'ask'; checkedAt: string | null; step: string | null; ready: { sha: string; subject: string; at: string; applyAt: string | null } | null; launcherChanged: boolean };
  type Runner = { choice: 'own' | 'amp-app' | null; own: { id: string; running: boolean }; ampApp: string | null; using: string | null; ask: boolean };
  let status = $state<{ lastGood: boolean; buildId: string; runner?: Runner; live: Live | null } | null>(null);
  /** Amp's app runs a runner on this Mac too: ask once which one New Chat on the Mac uses (server/runner.ts). */
  /** Closing the question without an answer keeps the client's runner and does not ask again in this browser. */
  let runnerAsked = $state(store.get('runner:asked') === '1');
  $effect(() => store.set('runner:asked', runnerAsked ? '1' : null));
  async function chooseRunner(runner: 'own' | 'amp-app') {
    runnerAsked = true;
    await api('settings', { runner }).catch((e) => alert(`Could not save the runner choice: ${e.message}`));
    status = await api('status').catch(() => status);
  }
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  /** Status changes with deploys (a failed one shows in the sidebar's foot), so it is read again on their events. */
  const readStatus = () => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => api('status').then((s) => (status = s)).catch(() => {}), 300);
  };
  onMount(() => onAccessRefused((message, scope) => {
    accessBlocked = message;
    data = status = automations = boxes = newProject = null;
    coordinatorSeen = cueSeen = false;
    railErrors = {};
    closeFly();
    clearTimeout(statusTimer);
    store.clearProtected(scope);
    purgeThreadCaches();
    purgeMarkdownCaches();
    purgePuckCache();
    purgeComposerCaches();
    purgeModelCache();
    purgeCall();
    dialogs.ask?.resolve(false);
    dialogs.ask = null;
    dialogs.toast = null;
  }));
  let tick = $state(0);
  /** The sidebar can be hidden (⌘B, as in Amp); only the rail then shows. Kept per browser. */
  let sidebarHidden = $state(store.get('sidebar:hidden') !== '0');
  let narrowShell = $state(matchMedia('(max-width: 700px)').matches);
  const hidden = $derived(sidebarHidden || narrowShell);
  $effect(() => store.set('sidebar:hidden', sidebarHidden ? '1' : '0'));
  onMount(() => {
    const media = matchMedia('(max-width: 700px)');
    const resize = () => { narrowShell = media.matches; closeFly(); };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  });

  /**
   * The flyout (docs/build-plan.md, "Rail"): with the sidebar hidden, resting on Home, Boxes or Scheduled shows that
   * item's list over the main pane, as in Codex. It hides when the pointer leaves the rail and the flyout.
   */
  type Fly = Exclude<RailId, 'settings'>;
  let flyout = $state<Fly | null>(null);
  let asideEl = $state<HTMLElement>();
  let railEl = $state<HTMLElement>();
  let flyTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let inRail = false;
  let inFly = false;
  let lastX = 0;
  let movingRight = false;
  const OPEN_MS = 150;
  /** Switching items while open: quick when moving along the rail, slower when heading right toward the flyout, so a diagonal path across another item does not switch. */
  const SWITCH_MS = 80;
  const AIM_MS = 300;
  const CLOSE_MS = 250;
  /** Cue's Work button, when it opened the flyout: focus returns there, not to the rail. */
  let flyOpener: HTMLElement | null = null;
  const railBtn = (id: RailId) => railEl?.querySelector<HTMLElement>(`[data-rail="${id}"]`);
  function closeFly() {
    clearTimeout(flyTimer);
    clearTimeout(closeTimer);
    const was = flyout;
    const hadFocus = Boolean(asideEl?.contains(document.activeElement));
    flyout = null;
    const opener = flyOpener;
    flyOpener = null;
    // Focus inside the flyout would be lost with it; it goes back to its opener, unless the new view took it.
    if (was && hadFocus) nextTick().then(() => (document.activeElement === document.body || !document.activeElement) && (opener?.isConnected ? opener : railBtn(was))?.focus());
  }
  function railEnter(id: RailId) {
    if (!hidden) return;
    clearTimeout(closeTimer);
    clearTimeout(flyTimer);
    if (flyout === id) return;
    const ms = !flyout ? OPEN_MS : movingRight ? AIM_MS : SWITCH_MS;
    flyTimer = setTimeout(() => (id === 'settings' ? closeFly() : (flyout = id)), ms);
  }
  /** A menu, dialog or text field from the flyout keeps it open after the pointer leaves. */
  const busy = () =>
    Boolean(asideEl?.querySelector('.menu') || document.querySelector('dialog[open]') || (asideEl?.contains(document.activeElement) && document.activeElement?.matches('input, textarea')));
  function leave() {
    clearTimeout(closeTimer);
    const check = () => {
      if (inRail || inFly) return;
      if (busy()) closeTimer = setTimeout(check, CLOSE_MS);
      else closeFly();
    };
    closeTimer = setTimeout(check, CLOSE_MS);
  }
  const inside = (t: EventTarget | null) => t instanceof Node && Boolean(railEl?.contains(t) || asideEl?.contains(t) || (t instanceof Element && t.closest('dialog, .menu')));
  /** Focus leaving the rail and the flyout (Tab past its end) hides it. */
  const focusOut = (e: FocusEvent) => flyout && e.relatedTarget && !inside(e.relatedTarget) && closeFly();
  /** ⌘B, or the flyout's sidebar button, docks the sidebar: the flyout gives way to it. */
  function dock(show: boolean) {
    // Small screens use the existing overlay, never a second grid column. Preserve the desktop preference.
    if (narrowShell) {
      if (flyout) closeFly();
      else flyout = view === 'boxes' ? view : 'home';
      return;
    }
    sidebarHidden = !show;
    if (show) closeFly();
  }
  // A flyout for Scheduled or Boxes loads its list if no view has yet.
  $effect(() => {
    // Work's Scheduled group loads with the list.
    if ((flyout === 'home' || (!hidden && view !== 'boxes')) && !automations && !railErrors.scheduled && !accessBlocked) loadRail('scheduled');
    if (flyout === 'boxes' && !boxes) loadRail('boxes');
  });

  const onkey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      tipsOff = true;
      // Escape in a menu, a dialog or a field inside the flyout belongs to that control. Focus returns to the rail
      // item only when it was in the rail or the flyout, so a composer keeps its focus.
      const t = e.target instanceof Element ? e.target : null;
      if (flyout && !t?.closest('.menu, dialog') && !(asideEl?.contains(t) && t?.matches('input, textarea'))) {
        const was = flyout;
        const fromRail = Boolean(railEl?.contains(document.activeElement));
        closeFly();
        if (fromRail) railBtn(was)?.focus();
      }
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') (e.preventDefault(), dock(hidden));
  };
  const onpointerdown = (e: PointerEvent) => flyout && !inside(e.target) && closeFly();

  const all = $derived(data ? [...data.pinned, ...data.projects.flatMap((p: any) => [...p.spaces, ...p.chats]), ...data.spaces, ...data.recent] : []);
  const find = (id: string | null) => all.find((i: any) => i.id === id);
  /** Home's unread dot: any chat or Space unread, other than the one open. */
  const unread = $derived(all.some((i: any) => i.unread && !(view === 'chat' && i.id === chatId) && !(view === 'space' && i.id === spaceId)));

  async function refresh() {
    try {
      data = await api('sidebar');
      listError = null;
    } catch (e: any) {
      listError = e.message;
    }
  }

  /** Each new view gets its own history entry, as in Amp; replace is for a view that is gone (a deleted chat). */
  function setUrl(replace = false) {
    const u = new URL(location.href);
    for (const k of ['new', 'chat', 'space', 'child', 'puck', 'coordinator', 'topic', 'settings', 'rail', 'item', 'message']) u.searchParams.delete(k);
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
    if (view === 'scheduled' || view === 'boxes') {
      u.searchParams.set('rail', view);
      if (railItem) u.searchParams.set('item', railItem);
    }
    if (u.href === location.href) return;
    // The editor's preview frame shares the editor window's history, so it only replaces.
    if (replace || embedded) history.replaceState(null, '', u);
    else history.pushState(null, '', u);
  }
  function go(v: View, replace = false, message?: string) {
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
      open(d.id, d.space ? 'space' : 'chat', false, d.message);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('amc-open', onOpen);
    return () => (clearInterval(t), window.removeEventListener('focus', onFocus), window.removeEventListener('amc-open', onOpen));
  });

  // Reload when the served UI changes (after a deploy whose built UI differs), so the page runs the new UI. A docs-only
  // or server-only deploy keeps the page. The open view, typed text, open folds and scroll positions survive.
  $effect(() => {
    if (accessBlocked) return;
    let ui: string | null = null;
    let es: EventSource;
    const check = (h: string | null | undefined) => {
      if (!h) return;
      if (ui && h !== ui) reloadKeepingPlace();
      ui = h;
    };
    const connect = () => {
      es?.close();
      es = new EventSource(`${BASE}api/events`);
      es.addEventListener('access-refused', () => refuseAccess('Cue lost its connection to your Amp account.', 'connection'));
      es.addEventListener('hello', (e) => (check(JSON.parse((e as MessageEvent).data).uiHash), tick++, readStatus()));
      es.addEventListener('deploy', (e) => (check(JSON.parse((e as MessageEvent).data).uiHash), readStatus()));
      es.addEventListener('update', () => (tick++, readStatus()));
    };
    // A back/forward-cached page is not unmounted. Release its HTTP stream before navigation.
    const hide = () => es.close();
    const show = (e: PageTransitionEvent) => { if (e.persisted) connect(); };
    connect();
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => { es.close(); window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); };
  });
</script>

{#if accessBlocked}
  <div class="access-refused" role="alert">
    {#if accessKind() === 'connection' && !reconnectFailed}
      <h1>Reconnecting to Amp</h1><p>{accessBlocked} It is restarting and checking your account again. This page reloads by itself when it is back.</p>
    {:else if accessKind() === 'connection'}
      <h1>Cue could not reconnect</h1><p>Your Amp account could not be confirmed again. Try again in a moment. If it keeps failing, the Amp key this app uses may have been revoked and needs replacing.</p>
      <button onclick={() => reconnect(false)}>Try Again</button>
    {:else}
      <h1>Sign in again</h1><p>Amp could not confirm that this browser is signed in as the owner of this page. Nothing more is shown or sent until it does.</p>
      <p><button onclick={() => location.reload()}>Reload</button> <a href="https://ampcode.com/auth/sign-out" target="_blank" rel="noopener noreferrer">Sign Out of Amp</a></p>
      <p class="muted">If Reload does not help, sign out of Amp, sign in again as yourself, then reopen this page.</p>
    {/if}
  </div>
{:else if !recoveryReady}
  <p role="status">Verifying access…</p>
{:else}
  <div class="app" class:hidden class:cue-on={view === 'cue'}>
    <nav
      class="rail"
      class:tips-off={tipsOff}
      aria-label="Sections"
      bind:this={railEl}
      onpointerenter={() => ((inRail = true), clearTimeout(closeTimer))}
      onpointerleave={(e) => ((inRail = false), clearTimeout(flyTimer), e.pointerType === 'mouse' && leave())}
      onpointermove={(e) => ((movingRight = e.clientX > lastX), (lastX = e.clientX))}
      onfocusout={focusOut}
    >
      {#snippet item(id: RailId, label: string, icon: 'home' | 'scheduled' | 'boxes' | 'settings')}
        {@const flies = hidden && id !== 'settings'}
        <button
          class="icon"
          class:fly={flies}
          class:open={flyout === id}
          data-rail={id}
          aria-label={id === 'home' && unread ? 'Home, unread chats' : label}
          aria-current={section === id ? 'page' : undefined}
          aria-expanded={flies ? flyout === id : undefined}
          aria-controls={flies ? 'side' : undefined}
          onclick={(e) => rail(id, e)}
          onpointerenter={() => railEnter(id)}
          onpointerleave={() => ((tipsOff = false), clearTimeout(flyTimer))}
          onfocus={() => (tipsOff = false)}
        >
          <Icon name={icon} size={20} />
          {#if id === 'home' && unread}<span class="dot" aria-hidden="true"></span>{/if}
          <span class="tip" aria-hidden="true">{label}</span>
        </button>
      {/snippet}
      {@render item('home', 'Home', 'home')}
      {@render item('boxes', 'Boxes', 'boxes')}
      <span class="grow"></span>
      {@render item('settings', 'Settings', 'settings')}
    </nav>
    {#if !hidden || flyout}
    {@const kind = hidden ? flyout : view === 'boxes' ? view : 'home'}
    <aside
      id="side"
      class:flyout={hidden}
      bind:this={asideEl}
      onpointerenter={() => ((inFly = true), clearTimeout(closeTimer), clearTimeout(flyTimer))}
      onpointerleave={(e) => ((inFly = false), e.pointerType === 'mouse' && leave())}
      onfocusout={focusOut}
    >
      {#if kind === 'scheduled' || kind === 'boxes'}
        <RailSide
          {kind}
          {automations}
          {boxes}
          error={railErrors[kind] ?? null}
          selected={view === kind ? shownItem : null}
          docked={!hidden}
          onselect={(id) => {
            railItem = id;
            if (view === kind) setUrl();
            else go(kind);
            closeFly();
          }}
          onretry={() => loadRail(kind)}
          onhide={() => {
            // Docking from a Boxes or Scheduled flyout docks that list, as clicking the item did before the flyout.
            if (hidden && view !== kind) ((railItem = null), go(kind));
            dock(hidden);
          }}
        />
      {:else}
      <Sidebar
        {data}
        error={listError}
        lastGood={Boolean(status?.lastGood)}
        live={status?.live ?? null}
        {view}
        selected={view === 'chat' ? chatId : view === 'space' ? spaceId : null}
        docked={!hidden}
        onopen={(id, kind) => (open(id, kind), closeFly())}
        onpuck={() => ((puckId = null), go('puck'), closeFly())}
        onnew={(p) => ((newProject = p ?? null), go('new'), closeFly())}
        onchange={refresh}
        onhide={() => dock(hidden)}
        ontheme={() => { closeFly(); go('cue'); setCueBar(true); }}
        {automations}
        scheduledError={railErrors.scheduled ?? null}
        scheduledItem={shownItem}
        onscheduled={(id) => { railItem = id; if (view === 'scheduled') setUrl(); else go('scheduled'); closeFly(); }}
        onscheduledretry={() => loadRail('scheduled')}
      />
      {/if}
    </aside>
    {/if}
    <main>
      <FloatingCall current={view === 'puck' ? `puck:${puckId ?? ''}` : view === 'space' ? `${childId ? 'chat' : 'space'}:${childId ?? spaceId}` : view === 'chat' ? `chat:${chatId}` : view === 'new' ? 'new:' : view} onopen={(target) => {
        if (target.kind === 'puck') { puckId = target.thread; go('puck'); }
        else if (target.thread) open(target.thread, target.kind === 'space' ? 'space' : 'chat');
        else go('new');
      }} />
      <div class="main-content">
      {#if cueSeen}<div class="coordinator-entry" hidden={view !== 'cue'}><CueView active={view === 'cue'} version={tick} workOpen={!hidden || flyout !== null} projectNames={Object.fromEntries((data?.projects ?? []).map((p: any) => [p.id, p.name]))} titles={Object.fromEntries(all.map((i: any) => [i.id, i.title]))} onwork={(keyboard) => {
        // As the rail does: the Work list opens over Cue, and from the keyboard focus moves into it.
        if (hidden) { flyout = 'home'; flyOpener = document.activeElement as HTMLElement | null; }
        if (keyboard || !hidden) nextTick().then(() => asideEl?.querySelector<HTMLElement>('button, input, [tabindex="0"]')?.focus());
      }} onpuck={() => { puckId = null; go('puck'); }} /></div>{/if}
      {#if coordinatorSeen}<div class="coordinator-entry" hidden={view !== 'coordinator'}><CoordinatorView active={view === 'coordinator'} requestedTopic={coordinatorTopic} ontopic={id => { coordinatorTopic = id; setUrl(true); }} /></div>{/if}
      {#if view === 'settings'}
        <Settings {tick} onopen={(id, kind) => (open(id, kind), refresh())} onstatus={(s) => (status = s)} onchange={refresh} />
      {:else if view === 'scheduled' || view === 'boxes'}
        <RailMain kind={view} {automations} {boxes} selected={shownItem} onopenthread={(id) => open(id, find(id)?.kind === 'space' ? 'space' : 'chat')} onnewbox={newBox} />
      {:else if view === 'coordinator' || view === 'cue'}
        <!-- The coordinator stays mounted above while another view is open. -->
      {:else if view === 'puck'}
        <PuckView conversation={puckId} {sourceMessage} onopen={(id, replace) => ((puckId = id), (sourceMessage = undefined), setUrl(replace))} />
      {:else if view === 'space' && spaceId}
        {#key spaceId}
          <SpaceView
            space={spaceId}
            child={childId}
            {sourceMessage}
            title={find(spaceId)?.title ?? 'Space'}
            pinned={Boolean(find(spaceId)?.pinned)}
            onchild={(id, replace) => ((childId = id), (sourceMessage = undefined), setUrl(replace))}
            onchange={refresh}
            onremoved={() => (refresh(), go('new', true))}
          />
        {/key}
      {:else if view === 'chat' && chatId}
        {#key chatId}
          <ChatView id={chatId} {sourceMessage} fallbackTitle={find(chatId)?.title} pinned={Boolean(find(chatId)?.pinned)} onactivity={refresh} onchange={refresh} onremoved={() => (refresh(), go('new', true))} />
        {/key}
      {:else}
        {#key newProject?.id}
          <NewChat project={newProject} onclearproject={() => (newProject = null)} oncreated={(id) => (open(id, 'chat', true), refresh())} />
        {/key}
      {/if}
      </div>
    </main>
  </div>
{/if}

{#if !accessBlocked}<Dialogs />{/if}
{#if !accessBlocked && status?.runner?.ask && !runnerAsked}
  <Modal title="Choose the Mac Runner" onclose={() => (runnerAsked = true)}>
    <p class="ask">Amp's app runs a runner on this Mac too. Which one should chats on My Mac use? Settings can change it later.</p>
    <div class="choices">
      <button onclick={() => chooseRunner('own')} title={status.runner.own.id}>This Client's Runner</button>
      <button onclick={() => chooseRunner('amp-app')} title={status.runner.ampApp ?? ''}>Amp's App Runner</button>
    </div>
  </Modal>
{/if}
<svelte:window onkeydown={onkey} {onpointerdown} />

<style>
  /* The content area is a card on the sidebar's grey, as in Codex: rounded, with a light border. */
  .app { display: grid; grid-template-columns: var(--rail-w) var(--sidebar-w) 1fr; height: 100%; background: var(--bg-side); }
  .app.hidden { grid-template-columns: var(--rail-w) 1fr; }
  /* Cue is the prototype's full-bleed page: no card around it, the rail on the same ground. */
  .app.cue-on { background: var(--bg); }
  .app.cue-on main { margin: 0; border: 0; border-radius: 0; }
  aside { display: flex; flex-direction: column; min-height: 0; }
  main { display: flex; flex-direction: column; min-width: 0; min-height: 0; margin: var(--sp-2) var(--sp-2) var(--sp-2) 0; border: 1px solid var(--rule); border-radius: var(--radius-l); background: var(--bg); overflow: hidden; }
  .main-content { flex: 1; min-height: 0; }
  .coordinator-entry { height: 100%; min-height: 0; }
  .coordinator-entry[hidden] { display: none; }
  .access-refused { max-width: var(--content-w); margin: var(--sp-6) auto; padding: var(--sp-5); }
  /* The rail: icons with a tooltip on hover and focus, and a selected state (docs/design-system.md, Shell). */
  .rail { position: relative; z-index: 21; display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); padding: var(--sp-3) 0 var(--sp-2); }
  .rail .icon { position: relative; width: 32px; height: 32px; color: var(--muted); }
  .rail .icon[aria-current='page'] { background: var(--selected); color: var(--fg); }
  .rail .dot { position: absolute; top: 5px; right: 5px; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg-side); }
  .rail .tip { display: none; position: absolute; left: 40px; top: 50%; transform: translateY(-50%); padding: var(--sp-1) var(--sp-2); border-radius: var(--radius-s); white-space: nowrap; background: var(--bg-raised); color: var(--fg); font-size: var(--text-s); line-height: 1.2; box-shadow: var(--shadow-pop); pointer-events: none; }
  .rail:not(.tips-off) .icon:hover .tip, .rail:not(.tips-off) .icon:focus-visible .tip { display: block; }
  /* With the sidebar hidden, the flyout names the item on hover, so its tooltip shows only on keyboard focus. */
  .rail:not(.tips-off) .icon.fly:hover:not(:focus-visible) .tip, .rail .icon.open .tip { display: none; }
  .rail .icon.open:not([aria-current='page']) { background: var(--hover); color: var(--fg); }
  /* The flyout: the item's list over the main pane, top to bottom beside the rail (docs/design-system.md, Shell).
     No transform, so the menus and hover cards inside it stay fixed to the window. */
  aside.flyout { box-sizing: border-box; position: fixed; z-index: 20; top: 0; bottom: 0; left: var(--rail-w); width: var(--sidebar-w); background: var(--bg-side); border-right: 1px solid var(--rule); box-shadow: var(--shadow-pop); animation: fly-in 0.12s ease-out; }
  @keyframes fly-in { from { opacity: 0; } }
  .grow { flex: 1; }
  .ask { margin: 0 0 var(--sp-4); }
  .choices { display: flex; justify-content: flex-end; gap: var(--sp-2); }
</style>
