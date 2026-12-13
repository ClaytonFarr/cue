<script lang="ts">
  import { onMount, tick as nextTick } from 'svelte';
  import { ago, api } from '../lib/api.ts';
  import { showThread } from '../lib/optimistic.svelte.ts';
  import Icon from './Icon.svelte';
  import VoiceSettings from './VoiceSettings.svelte';
  import WorkerSetup from './WorkerSetup.svelte';
  import CuePreferences from './CuePreferences.svelte';
  import { CUE_THEMES, cueTheme, setCueTheme } from '../lib/cue-theme.svelte.ts';
  import { CUE_CHECK_EVERY, cueCheckEvery, setCueCheckEvery } from '../lib/cue-check.ts';

  /** Settings: Cue's own settings. Amp's settings stay on Amp's pages (docs/intent-and-direction.md, Principles). */
  let { tick, onopen, onstatus, onchange, ontrythemes }: { tick: number; onopen: (id: string, kind: 'chat' | 'space') => void; onstatus: (s: any) => void; onchange: () => void; ontrythemes: () => void } = $props();

  const tabs = [['preferences', 'Preferences'], ['setup', 'Setup'], ['archived', 'Archived']] as const;
  type Tab = typeof tabs[number][0];
  let tab = $state<Tab>('preferences');
  function switchTab(next: Tab) {
    tab = next;
    if (next !== 'setup' && location.hash === '#tab-setup') history.replaceState(history.state, '', location.pathname + location.search);
    document.getElementById('panel')?.scrollTo(0, 0);
  }
  function moveTab(e: KeyboardEvent, index: number) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (typeof next !== 'number') return;
    e.preventDefault();
    switchTab(tabs[(next + tabs.length) % tabs.length][0]);
    document.getElementById(`tab-${tab}`)?.focus();
  }
  /** A link to a Preferences section, such as ?settings=1#voice-heading from the voice setup panel, shows that tab and scrolls there. */
  async function showHash() {
    const id = location.hash.slice(1);
    if (id === 'tab-setup') {
      switchTab('setup');
      await nextTick();
      document.getElementById(id)?.focus({ preventScroll: true });
      return;
    }
    if (!id || !['account-heading', 'appearance-heading', 'cue-heading', 'voice-heading', 'updates-heading'].includes(id)) return;
    tab = 'preferences';
    await nextTick();
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }
  let interval = $state(cueCheckEvery());
  onMount(() => {
    const syncInterval = () => { interval = cueCheckEvery(); };
    window.addEventListener('storage', syncInterval);
    void showHash();
    window.addEventListener('hashchange', showHash);
    window.addEventListener('popstate', showHash);
    return () => { window.removeEventListener('storage', syncInterval); window.removeEventListener('hashchange', showHash); window.removeEventListener('popstate', showHash); };
  });

  let error = $state<string | null>(null);
  let account = $state<{ name: string | null; email: string | null; picture: string | null } | null>(null);
  let pictureFailed = $state(false);
  let accountFailed = $state(false);
  $effect(() => { api('account').then((a) => (account = a)).catch(() => (accountFailed = true)); });

  /** Updates (server/deploy.ts): only in the Mac app. */
  type Prefs = { updates: 'auto' | 'ask'; checkEverySecs: number; applyAfterSecs: number };
  let prefs = $state<Prefs | null>(null);
  let st = $state<any>(null);
  $effect(() => {
    void tick;
    api('settings').then((s) => (prefs = s)).catch(() => {});
    api('status').then((s) => (st = s)).catch(() => {});
  });
  async function save(patch: Partial<Prefs>) {
    error = null;
    try {
      prefs = await api('settings', patch);
      st = await api('status');
      onstatus(st);
    } catch (e: any) {
      error = e.message;
    }
  }
  const EVERY = [[60, '1 min'], [900, '15 min'], [3600, '1 hour'], [21600, '6 hours'], [0, 'Never']] as const;
  const AFTER = [[0, 'Right away'], [60, '1 min'], [300, '5 min']] as const;
  const withValue = (list: readonly (readonly [number, string])[], v: number | undefined) =>
    v === undefined || list.some(([n]) => n === v) ? list : [...list, [v, `${v} s`] as const];
  let checking = $state(false);
  async function checkNow() {
    checking = true;
    error = null;
    await api('update/check', {}).catch((e) => (error = e.message));
    st = await api('status').catch(() => st);
    if (st) onstatus(st);
    checking = false;
  }
  let applying = $state(false);
  /** Update installs it: makes a ready build current, or first prepares an available one (Install: Manually). A server change restarts Cue's service and the page reloads by itself. */
  async function applyNow() {
    applying = true;
    error = null;
    await api('update/apply', { sha: (upd?.ready ?? upd?.available)?.sha }).catch((e) => (error = e.message));
    st = await api('status').catch(() => st);
    // A long Update can outlast the request; while it still runs, its step says so instead of a network error.
    if (st?.live?.update?.step) error = null;
    if (st) onstatus(st);
    applying = false;
  }
  const upd = $derived(st?.live?.update ?? null);
  const updateNote = $derived(
    !upd ? '' : upd.step ? `Updating · ${upd.step}` : upd.ready ? 'An update is ready' : st?.live?.deployError ? "The last update didn't go live" : upd.available ? 'An update is available' : upd.checkedAt ? `Up to date · checked ${ago(upd.checkedAt)}` : '',
  );

  /** Archived chats and projects: one list at a time, each row restored only by its own button. */
  type Kind = 'chats' | 'projects';
  let archivedKind = $state<Kind>('chats');
  let lists = $state<Record<Kind, any[] | null>>({ chats: null, projects: null });
  let restored = $state<Record<string, boolean>>({});
  let busy = $state<Record<string, boolean>>({});
  /**
   * Fuzzy filter by name (or project): each typed word must appear in order inside one word of the name,
   * so "rdme" finds README and "cue snd" finds "Cue sending test". Exact substrings rank first.
   */
  let query = $state('');
  const inOrder = (q: string, w: string) => { let i = 0; for (const c of w) if (c === q[i]) i++; return i === q.length; };
  const shown = $derived.by(() => {
    const list = lists[archivedKind] ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    const text = (it: any) => `${(archivedKind === 'chats' ? it.title : it.name) ?? ''} ${it.projectName ?? it.namespace ?? ''}`.toLowerCase();
    const words = (t: string) => t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const terms = words(q);
    const exact = list.filter((it) => text(it).includes(q));
    const loose = list.filter((it) => !exact.includes(it) && terms.length > 0 && terms.every((t) => words(text(it)).some((w) => inOrder(t, w))));
    return [...exact, ...loose];
  });
  async function load(kind: Kind) {
    loadError = null;
    try { lists[kind] = await api(kind === 'chats' ? 'archived' : 'projects/archived'); }
    catch (e: any) { loadError = e.message; }
  }
  let loadError = $state<string | null>(null);
  $effect(() => { if (tab === 'archived' && lists[archivedKind] === null) void load(archivedKind); });
  async function restore(id: string) {
    busy[id] = true;
    error = null;
    try {
      // A chat shows as restored at once (the CLI call takes about 0.4 s); a refusal undoes it.
      if (archivedKind === 'chats') { restored[id] = true; showThread(id); }
      await api(archivedKind === 'chats' ? `chats/${id}/unarchive` : `projects/${id}/unarchive`, {});
      restored[id] = true;
      onchange();
    } catch (e: any) { restored[id] = false; error = `Couldn't unarchive it. ${e.message}`; }
    busy[id] = false;
  }
</script>

<section class="settings">
  <header>
    <h1>Settings</h1>
    <div class="tabs" role="tablist" aria-label="Settings">
      {#each tabs as [v, label], index}
        <button role="tab" id="tab-{v}" aria-selected={tab === v} aria-controls={tab === v ? 'panel' : undefined} tabindex={tab === v ? 0 : -1}
          onclick={() => switchTab(v)} onkeydown={e => moveTab(e, index)}>{label}</button>
      {/each}
    </div>
  </header>
  <div class="page" id="panel" role="tabpanel" aria-labelledby="tab-{tab}">
    {#if error}<p class="notice" role="alert">{error}</p>{/if}

    {#if tab !== 'archived'}
    <section class="group" aria-labelledby="account-heading">
      <h2 id="account-heading">{tab === 'setup' ? 'Set Up Cue' : 'Account'}</h2>
      {#if tab === 'setup'}
        <p class="note lead">Only Amp sign-in is required. You can type right away and come back for voice or worker reports anytime.</p>
      {/if}
      <div class="item">
        <div class="set">
          <span class="who">
            {#if account?.picture && !pictureFailed}<img src={account.picture} alt="" referrerpolicy="no-referrer" onerror={() => (pictureFailed = true)} />
            {:else}<span class="initial" aria-hidden="true">{(account?.name ?? account?.email ?? '?').slice(0, 1).toUpperCase()}</span>{/if}
            <span class="names">
              <span>{account?.name ?? (accountFailed ? 'Account details unavailable' : account ? 'Signed in' : 'Loading…')}</span>
              {#if account?.email}<span class="email">{account.email}</span>{/if}
            </span>
          </span>
          <a class="btn" href="https://ampcode.com/settings" target="_blank" rel="noreferrer">Amp Settings<Icon name="external" size={14} /></a>
        </div>
        <p class="note account-note">{tab === 'setup' ? 'Manage subscriptions in Amp. Cue needs no separate provider sign-in.' : 'Change models, Puck and connections in Amp Settings.'}</p>
      </div>
      {#if tab === 'setup'}<CuePreferences setup />{/if}
    </section>

    <section class="group" hidden={tab !== 'preferences'} aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">Appearance</h2>
      <div class="item set">
        <label for="theme">Theme</label>
        <select id="theme" value={cueTheme.id} onchange={(e) => setCueTheme(e.currentTarget.value)}>
          {#each Object.entries(CUE_THEMES) as [id, t]}<option value={id}>{t.name}</option>{/each}
        </select>
      </div>
      <div class="item set">
        <span id="mode-label">Mode</span>
        <div class="seg" role="radiogroup" aria-labelledby="mode-label">
          {#each [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']] as [v, label]}
            <label><input type="radio" name="appearance" value={v} checked={cueTheme.appearance === v} onchange={() => setCueTheme(cueTheme.id, v)} />{label}</label>
          {/each}
        </div>
      </div>
      <div class="item">
        <div class="set">
          <span>Live Preview</span>
          <button onclick={ontrythemes}>Preview Themes</button>
        </div>
        <p class="note">Opens Home with a theme bar, so you can switch themes and modes on your own work. Done closes it.</p>
      </div>
    </section>

    <!-- Keep unsaved agent instructions when visiting Setup. -->
    <section class="group" hidden={tab !== 'preferences'} aria-labelledby="cue-heading">
      <h2 id="cue-heading">Cue</h2>
      <div class="item">
        <div class="set">
          <label for="cue-every">Check Work Every</label>
          <select id="cue-every" value={interval} onchange={async e => {
            const select = e.currentTarget;
            select.disabled = true;
            try { await setCueCheckEvery(Number(select.value)); interval = cueCheckEvery(); }
            catch { select.value = String(cueCheckEvery()); error = 'Could not save the check interval.'; }
            finally { select.disabled = false; }
          }}>{#each CUE_CHECK_EVERY as [n, t] (n)}<option value={n}>{t}</option>{/each}</select>
        </div>
        <p class="note">While Cue is visible. When hidden, Cue checks every 5 minutes.</p>
      </div>
      <CuePreferences />
    </section>
    {#if tab === 'setup'}
      <WorkerSetup />
    {/if}

    <VoiceSettings />

    {#if tab === 'preferences' && prefs && upd}
      <section class="group" aria-labelledby="updates-heading">
        <h2 id="updates-heading">Updates</h2>
        <div class="item set">
          <label for="every">Check Every</label>
          <select id="every" value={prefs.checkEverySecs} onchange={(e) => save({ checkEverySecs: Number(e.currentTarget.value) })}>{#each withValue(EVERY, prefs.checkEverySecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select>
        </div>
        <div class="item">
          <div class="set">
            <label for="install">Install Updates</label>
            <select id="install" value={prefs.updates} onchange={(e) => save({ updates: e.currentTarget.value as 'auto' | 'ask' })}><option value="auto">Automatically</option><option value="ask">Manually</option></select>
          </div>
          <p class="note">Cue checks GitHub when you press Check Now, or at the time you choose above. When there's an update, an Update button appears here.</p>
        </div>
        {#if prefs.updates === 'auto'}
          <div class="item set">
            <label for="after">Apply After</label>
            <select id="after" value={prefs.applyAfterSecs} onchange={(e) => save({ applyAfterSecs: Number(e.currentTarget.value) })}>{#each withValue(AFTER, prefs.applyAfterSecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select>
          </div>
        {/if}
        <div class="item set">
          <span class="value">{updateNote}</span>
          <span class="buttons">
            <button onclick={checkNow} disabled={checking || applying || Boolean(upd.step)}>Check Now{#if checking}<span class="spinner"></span>{/if}</button>
            {#if (upd.ready || upd.available) && !upd.step}<button class="primary" onclick={applyNow} disabled={applying || checking}>Update{#if applying}<span class="spinner"></span>{/if}</button>{/if}
          </span>
        </div>
      </section>
    {/if}
    {:else}
    <section class="group archived" aria-label="Archived">
      <div class="set">
        <div class="seg" role="radiogroup" aria-label="Show archived">
          {#each [['chats', 'Chats'], ['projects', 'Projects']] as [v, label]}
            <label><input type="radio" name="archived" value={v} checked={archivedKind === v} onchange={() => (archivedKind = v as Kind)} />{label}</label>
          {/each}
        </div>
        <input class="filter" type="search" placeholder="Filter by name" aria-label="Filter archived {archivedKind} by name" bind:value={query} />
      </div>
      {#if lists[archivedKind] === null && loadError}<p class="note error" role="alert">Couldn't load archived {archivedKind}. <button class="ghost" onclick={() => load(archivedKind)}>Try Again</button></p>
      {:else if lists[archivedKind] === null}<p class="note" role="status">Loading…</p>
      {:else}
        <ul>
          {#each shown as item (item.id)}
            <li>
              {#if archivedKind === 'chats' && item.kind === 'space'}<span class="diamond" aria-label="Space"></span>{/if}
              <span class="label">{archivedKind === 'chats' ? item.title : item.name}</span>
              <span class="meta">{archivedKind === 'chats' ? `${item.projectName ?? 'No project'} · ${ago(item.updatedAt)}` : item.namespace}</span>
              {#if restored[item.id]}
                {#if archivedKind === 'chats'}<button class="ghost" onclick={() => onopen(item.id, item.kind)}>Open</button>{:else}<span class="meta">Restored</span>{/if}
              {:else}
                <button class="ghost" onclick={() => restore(item.id)} disabled={busy[item.id]}>Restore</button>
              {/if}
            </li>
          {:else}<li class="empty">{query.trim() ? `No archived ${archivedKind} match “${query.trim()}”` : `No archived ${archivedKind}`}</li>{/each}
        </ul>
      {/if}
    </section>
    {/if}
  </div>
</section>

<style>
  .settings { display: flex; flex-direction: column; height: 100%; }
  header { display: flex; align-items: flex-end; gap: var(--sp-5); height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  h1 { font-size: var(--text-l); font-weight: var(--weight-strong); line-height: 1; padding-bottom: 15px; }
  .tabs { display: flex; align-items: flex-end; gap: var(--sp-1); }
  .tabs button { height: auto; line-height: 1; padding: 0 var(--sp-2) 14px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; color: var(--muted); font-size: var(--text-s); }
  .tabs button:hover:not(:disabled) { background: none; color: var(--fg); }
  .tabs button[aria-selected='true'] { color: var(--fg); border-bottom-color: var(--fg); }
  .page { flex: 1; overflow-y: auto; padding: var(--sp-2) var(--sp-5) var(--sp-6); }
  .page > :global(*) { max-width: var(--content-w); margin-left: auto; margin-right: auto; }
  /* Shared with VoiceSettings: one row per setting, the label left and its control right. */
  .page :global(.group) { padding: var(--sp-5) 0; border-bottom: 1px solid var(--rule); }
  .page :global(.group:last-child) { border-bottom: 0; }
  .page :global(.group h2) { font-size: var(--text-m); font-weight: var(--weight-medium); margin: 0 0 var(--sp-3); }
  /* A subgroup inside a section, such as Voice > Dictation: small, muted, with room above it. */
  .page :global(.group h3) { font-size: var(--text-xs); font-weight: var(--weight-medium); letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin: var(--sp-5) 0 var(--sp-3); padding-bottom: var(--sp-1); border-bottom: 1px solid var(--rule); }
  .page :global(.group h2 + h3) { margin-top: 0; }
  /* One setting: its row and its note. The note sits close to its row; settings sit apart from each other. */
  .page :global(.item + .item) { margin-top: var(--sp-4); }
  .page :global(.set) { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-1) var(--sp-4); min-height: var(--control-h); }
  .page :global(.set select) { max-width: 260px; }
  .page :global(.controls) { display: inline-flex; align-items: center; gap: var(--sp-2); }
  .page :global(.value) { display: inline-flex; align-items: center; gap: var(--sp-3); color: var(--muted); }
  .page :global(.note) { margin: 2px 0 0; max-width: 60ch; text-wrap: balance; color: var(--muted); font-size: var(--text-s); }
  .page :global(.note.error) { color: var(--danger); }
  .page :global(.note code) { white-space: nowrap; }
  .buttons { display: flex; gap: var(--sp-2); flex: none; }
  /* A choice's state line: what the choice means on the left, its Turn On or Download button, or progress, on the right. */
  .page :global(.set.state) { flex-wrap: nowrap; align-items: flex-start; margin-top: var(--sp-2); }
  .page :global(.set.state .note) { margin: 0; flex: 1; }
  .page :global(.set.state > :last-child:not(.note)) { flex: none; }
  .page :global(.set.sample) { justify-content: flex-end; margin-top: var(--sp-2); }
  .page :global(.note.lead) { margin: 0 0 var(--sp-3); }
  .page .account-note { margin-top: var(--sp-3); }
  .page :global(.switch) { position: relative; display: inline-flex; cursor: pointer; flex: none; }
  .page :global(.switch input) { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .page :global(.switch input:disabled) { cursor: default; }
  .page :global(.track) { width: 32px; height: 18px; border-radius: 9px; background: var(--rule-strong); transition: background 0.15s; position: relative; }
  .page :global(.track::after) { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--on-fill); box-shadow: var(--shadow-knob); transition: transform 0.15s; }
  .page :global(.switch input:checked + .track) { background: var(--accent-fill); }
  .page :global(.switch input:checked + .track::after) { transform: translateX(14px); background: var(--on-accent); }
  .page :global(.switch input:focus-visible + .track) { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* One height for every control on the page: the toggle matches buttons and selects (--button-h). */
  .page :global(.seg) { display: inline-flex; box-sizing: border-box; height: var(--button-h); padding: 2px; border: 1px solid var(--rule-strong); border-radius: var(--radius-s); }
  .page :global(.seg label) { position: relative; display: inline-flex; align-items: center; height: 100%; padding: 0 var(--sp-2); border-radius: calc(var(--radius-s) - 2px); cursor: pointer; color: var(--muted); font-size: var(--text-s); }
  .page :global(.seg input) { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .page :global(.seg input:disabled) { cursor: default; }
  .page :global(.seg label:has(input:disabled):not(:has(input:checked))) { opacity: 0.45; cursor: default; }
  .page :global(.seg label:has(input:checked)) { background: var(--selected); color: var(--fg); }
  .page :global(.seg label:has(input:focus-visible)) { outline: 2px solid var(--accent); outline-offset: 1px; }
  .who { display: flex; flex: 1 1 200px; align-items: center; gap: var(--sp-3); min-width: 0; }
  .who img, .initial { width: 36px; height: 36px; border-radius: 50%; flex: none; }
  .initial { display: grid; place-items: center; background: var(--bg-subtle); color: var(--muted); }
  .names { display: grid; min-width: 0; }
  .names > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .email { color: var(--muted); font-size: var(--text-s); }
  .btn { display: inline-flex; box-sizing: border-box; align-items: center; gap: 6px; height: var(--button-h); padding: 0 var(--button-px); font-size: var(--button-fs); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); color: var(--fg); text-decoration: none; flex: none; }
  /* One control treatment on this page: outline on the page's own ground, no fill, the same as selects and segments. */
  .page :global(button:not(.ghost, .primary, .danger, .icon, .link)), .page .btn, .page :global(select) { background-color: transparent; }
  .page :global(button:not(.ghost, .primary, .danger, .icon, .link):hover:not(:disabled)), .page .btn:hover, .page :global(select:hover:not(:disabled)) { background-color: var(--hover); }
  .filter { flex: 0 1 240px; min-width: 0; background-color: transparent; }
  .btn:hover { background: var(--hover); text-decoration: none; }
  .btn :global(.icon) { color: var(--muted); }
  .page .archived { padding-top: var(--sp-4); }
  ul { list-style: none; margin: var(--sp-3) 0 0; padding: 0; }
  li { display: flex; gap: var(--sp-3); align-items: center; min-height: 36px; }
  li + li { border-top: 1px solid var(--rule); }
  li .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { color: var(--muted); font-size: var(--text-s); flex: none; }
  li button.ghost { flex: none; height: auto; padding: 0; background: none; color: var(--muted); }
  li button.ghost:hover:not(:disabled) { background: none; color: var(--fg); text-decoration: underline; }
  li button.ghost:focus-visible { outline-offset: 2px; }
  .empty { color: var(--muted); font-size: var(--text-s); }
  .notice { margin: var(--sp-3) auto 0; color: var(--danger); }
  @media (max-width: 470px) { header { height: auto; flex-wrap: wrap; gap: 0; padding-top: var(--sp-3); } .tabs { width: 100%; gap: 0; } .tabs button { padding-inline: var(--sp-1); } }
  @media (max-width: 560px) { .meta { display: none; } .page :global(.set.state) { flex-wrap: wrap; } .page :global(.set.state .note) { flex-basis: 100%; } }
</style>
