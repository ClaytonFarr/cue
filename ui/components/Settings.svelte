<script lang="ts">
  import { ago, api } from '../lib/api.ts';
  import Icon from './Icon.svelte';
  import VoiceSettings from './VoiceSettings.svelte';
  import { CUE_THEMES, cueTheme, cueBar, setCueBar, setCueTheme } from '../lib/cue-theme.svelte.ts';

  /** Settings: Cue's own settings. Amp's settings stay on Amp's pages (docs/intent-and-direction.md, Principles). */
  let { tick, onopen, onstatus, onchange }: { tick: number; onopen: (id: string, kind: 'chat' | 'space') => void; onstatus: (s: any) => void; onchange: () => void } = $props();

  let error = $state<string | null>(null);
  let account = $state<{ name: string | null; email: string | null; picture: string | null } | null>(null);
  let pictureFailed = $state(false);
  $effect(() => { api('account').then((a) => (account = a)).catch(() => (account = { name: null, email: null, picture: null })); });

  /** Updates and the Mac runner (server/deploy.ts, server/runner.ts): both exist only in the Mac app. */
  type Prefs = { runner: 'own' | 'amp-app' | null; updates: 'auto' | 'ask'; checkEverySecs: number; applyAfterSecs: number };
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
  const EVERY = [[60, '1 min'], [900, '15 min'], [3600, '1 hour'], [21600, '6 hours']] as const;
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
  const upd = $derived(st?.live?.update ?? null);
  const updateNote = $derived(
    !upd ? '' : upd.step ? upd.step : upd.ready ? 'An update is ready' : st?.live?.deployError ? "The last update didn't go live" : upd.checkedAt ? `Up to date · checked ${ago(upd.checkedAt)}` : '',
  );
  /** The runner is a choice only when Amp's own app also runs one on this Mac. */
  const runnerChoice = $derived(Boolean(prefs && st?.runner && (st.runner.ampApp || prefs.runner === 'amp-app')));

  /** Archived chats and projects: one list at a time, each row restored only by its own button. */
  type Kind = 'chats' | 'projects';
  let archivedKind = $state<Kind>('chats');
  let lists = $state<Record<Kind, any[] | null>>({ chats: null, projects: null });
  let restored = $state<Record<string, boolean>>({});
  let busy = $state<Record<string, boolean>>({});
  let showAll = $state(false);
  $effect(() => { void archivedKind; showAll = false; });
  async function load(kind: Kind) {
    loadError = null;
    try { lists[kind] = await api(kind === 'chats' ? 'archived' : 'projects/archived'); }
    catch (e: any) { loadError = e.message; }
  }
  let loadError = $state<string | null>(null);
  $effect(() => { if (lists[archivedKind] === null) void load(archivedKind); });
  async function restore(id: string) {
    busy[id] = true;
    error = null;
    try {
      await api(archivedKind === 'chats' ? `chats/${id}/unarchive` : `projects/${id}/unarchive`, {});
      restored[id] = true;
      onchange();
    } catch (e: any) { error = e.message; }
    busy[id] = false;
  }
</script>

<section class="settings">
  <header><h1>Settings</h1></header>
  <div class="page">
    {#if error}<p class="notice" role="alert">{error}</p>{/if}

    <section class="group" aria-labelledby="account-heading">
      <h2 id="account-heading">Account</h2>
      <div class="set account">
        <span class="who">
          {#if account?.picture && !pictureFailed}<img src={account.picture} alt="" referrerpolicy="no-referrer" onerror={() => (pictureFailed = true)} />
          {:else}<span class="initial" aria-hidden="true">{(account?.name ?? account?.email ?? '?').slice(0, 1).toUpperCase()}</span>{/if}
          <span class="names">
            <span>{account?.name ?? (account ? 'Signed in' : 'Loading…')}</span>
            {#if account?.email}<span class="email">{account.email}</span>{/if}
          </span>
        </span>
        <a class="btn" href="https://ampcode.com/settings" target="_blank" rel="noreferrer">Amp Settings<Icon name="external" size={14} /></a>
      </div>
      <p class="note">Models, Puck and connections are set in Amp.</p>
    </section>

    <section class="group" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">Appearance</h2>
      <div class="set">
        <label for="theme">Theme</label>
        <select id="theme" value={cueTheme.id} onchange={(e) => setCueTheme(e.currentTarget.value)}>
          {#each Object.entries(CUE_THEMES) as [id, t]}<option value={id}>{t.name}</option>{/each}
        </select>
      </div>
      <div class="set">
        <span id="mode-label">Mode</span>
        <div class="seg" role="radiogroup" aria-labelledby="mode-label">
          {#each [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']] as [v, label]}
            <label><input type="radio" name="appearance" value={v} checked={cueTheme.appearance === v} onchange={() => setCueTheme(cueTheme.id, v)} />{label}</label>
          {/each}
        </div>
      </div>
      <div class="set">
        <span id="bar-label">Theme Bar on Home</span>
        <label class="switch"><input type="checkbox" role="switch" aria-labelledby="bar-label" checked={cueBar.open} onchange={(e) => setCueBar(e.currentTarget.checked)} /><span class="track"></span></label>
      </div>
      <p class="note">Shows themes at the bottom of Home, for trying them in place.</p>
    </section>

    <VoiceSettings />

    {#if runnerChoice}
      <section class="group" aria-labelledby="runner-heading">
        <h2 id="runner-heading">This Mac</h2>
        <div class="set">
          <label for="runner">Chats on This Mac Run In</label>
          <select id="runner" value={prefs!.runner === 'amp-app' ? 'amp-app' : 'own'} onchange={(e) => save({ runner: e.currentTarget.value as 'own' | 'amp-app' })}>
            <option value="own">Cue</option>
            <option value="amp-app" disabled={!st.runner.ampApp && prefs!.runner !== 'amp-app'}>Amp App{st.runner.ampApp ? '' : ' (not open)'}</option>
          </select>
        </div>
        <p class="note">Amp's app also runs chats on this Mac. Cue works while it is open; Amp's app works only while that app is open.</p>
      </section>
    {/if}

    {#if prefs && upd}
      <section class="group" aria-labelledby="updates-heading">
        <h2 id="updates-heading">Updates</h2>
        <div class="set">
          <label for="install">Install</label>
          <select id="install" value={prefs.updates} onchange={(e) => save({ updates: e.currentTarget.value as 'auto' | 'ask' })}><option value="auto">Automatically</option><option value="ask">When I Apply</option></select>
        </div>
        <div class="set">
          <label for="every">Check Every</label>
          <select id="every" value={prefs.checkEverySecs} onchange={(e) => save({ checkEverySecs: Number(e.currentTarget.value) })}>{#each withValue(EVERY, prefs.checkEverySecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select>
        </div>
        {#if prefs.updates === 'auto'}
          <div class="set">
            <label for="after">Apply After</label>
            <select id="after" value={prefs.applyAfterSecs} onchange={(e) => save({ applyAfterSecs: Number(e.currentTarget.value) })}>{#each withValue(AFTER, prefs.applyAfterSecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select>
          </div>
        {/if}
        <div class="set">
          <span class="muted">{updateNote}</span>
          <button onclick={checkNow} disabled={checking || Boolean(upd.step)}>Check Now{#if checking}<span class="spinner"></span>{/if}</button>
        </div>
      </section>
    {/if}

    <section class="group" aria-labelledby="archived-heading">
      <div class="set">
        <h2 id="archived-heading">Archived</h2>
        <div class="seg" role="radiogroup" aria-label="Show archived">
          {#each [['chats', 'Chats'], ['projects', 'Projects']] as [v, label]}
            <label><input type="radio" name="archived" value={v} checked={archivedKind === v} onchange={() => (archivedKind = v as Kind)} />{label}</label>
          {/each}
        </div>
      </div>
      {#if lists[archivedKind] === null && loadError}<p class="note error" role="alert">Couldn't load archived {archivedKind}. <button class="ghost" onclick={() => load(archivedKind)}>Retry</button></p>
      {:else if lists[archivedKind] === null}<p class="note" role="status">Loading…</p>
      {:else}
        <ul>
          {#each showAll ? lists[archivedKind]! : lists[archivedKind]!.slice(0, 10) as item (item.id)}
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
          {:else}<li class="empty">Nothing archived</li>{/each}
        </ul>
        {#if !showAll && lists[archivedKind]!.length > 10}<button class="ghost more" onclick={() => (showAll = true)}>Show All {lists[archivedKind]!.length}</button>{/if}
      {/if}
    </section>
  </div>
</section>

<style>
  .settings { display: flex; flex-direction: column; height: 100%; }
  header { display: flex; align-items: center; height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  h1 { font-size: var(--text-m); font-weight: var(--weight-medium); }
  .page { flex: 1; overflow-y: auto; padding: var(--sp-2) var(--sp-5) var(--sp-6); }
  .page > :global(*) { max-width: var(--content-w); margin-left: auto; margin-right: auto; }
  /* Shared with VoiceSettings: one row per setting, the label left and its control right. */
  .page :global(.group) { padding: var(--sp-4) 0; border-bottom: 1px solid var(--rule); }
  .page :global(.group:last-child) { border-bottom: 0; }
  .page :global(.group h2) { font-size: var(--text-m); font-weight: var(--weight-medium); margin: 0 0 var(--sp-2); }
  .page :global(.set) { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-1) var(--sp-4); min-height: 36px; }
  .page :global(.set h2) { margin: 0; }
  .page :global(.set select) { max-width: 260px; }
  .page :global(.value) { display: inline-flex; align-items: center; gap: var(--sp-3); color: var(--muted); }
  .page :global(.note) { margin: var(--sp-1) 0 0; color: var(--muted); font-size: var(--text-s); }
  .page :global(.note.error) { color: var(--danger); }
  .page :global(.switch) { position: relative; display: inline-flex; cursor: pointer; flex: none; }
  .page :global(.switch input) { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .page :global(.switch input:disabled) { cursor: default; }
  .page :global(.track) { width: 32px; height: 18px; border-radius: 9px; background: var(--rule-strong); transition: background 0.15s; position: relative; }
  .page :global(.track::after) { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--on-fill); box-shadow: var(--shadow-knob); transition: transform 0.15s; }
  .page :global(.switch input:checked + .track) { background: var(--accent-fill); }
  .page :global(.switch input:checked + .track::after) { transform: translateX(14px); background: var(--on-accent); }
  .page :global(.switch input:focus-visible + .track) { outline: 2px solid var(--accent); outline-offset: 2px; }
  .seg { display: inline-flex; padding: 2px; border: 1px solid var(--rule-strong); border-radius: var(--radius-s); }
  .seg label { position: relative; display: inline-flex; align-items: center; height: 22px; padding: 0 var(--sp-2); border-radius: calc(var(--radius-s) - 2px); cursor: pointer; color: var(--muted); font-size: var(--text-s); }
  .seg input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .seg label:has(input:checked) { background: var(--selected); color: var(--fg); }
  .seg label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
  .account { padding: var(--sp-1) 0; }
  .who { display: flex; flex: 1 1 200px; align-items: center; gap: var(--sp-3); min-width: 0; }
  .who img, .initial { width: 36px; height: 36px; border-radius: 50%; flex: none; }
  .initial { display: grid; place-items: center; background: var(--bg-subtle); color: var(--muted); }
  .names { display: grid; min-width: 0; }
  .names > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .email { color: var(--muted); font-size: var(--text-s); }
  .muted { color: var(--muted); font-size: var(--text-s); }
  .btn { display: inline-flex; align-items: center; gap: 6px; height: var(--control-h); padding: 0 var(--sp-3); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); background: var(--bg-raised); color: var(--fg); text-decoration: none; flex: none; }
  .btn:hover { background: var(--hover); text-decoration: none; }
  .btn :global(.icon) { color: var(--muted); }
  ul { list-style: none; margin: var(--sp-2) 0 0; padding: 0; }
  li { display: flex; gap: var(--sp-3); align-items: center; min-height: 36px; }
  li + li { border-top: 1px solid var(--rule); }
  li .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { color: var(--muted); font-size: var(--text-s); flex: none; }
  li button { flex: none; }
  .more { margin-top: var(--sp-1); padding: 0; }
  .empty { color: var(--muted); font-size: var(--text-s); }
  .notice { margin: var(--sp-3) auto 0; color: var(--danger); }
  @media (max-width: 560px) { .meta { display: none; } }
</style>
