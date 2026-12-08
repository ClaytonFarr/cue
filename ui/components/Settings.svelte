<script lang="ts">
  import { ago, api } from '../lib/api.ts';
  import Icon from './Icon.svelte';
  import VoiceSettings from './VoiceSettings.svelte';
  import { CUE_THEMES, cueTheme, cueBar, setCueBar, setCueTheme } from '../lib/cue-theme.svelte.ts';

  /** Settings: the app's own settings. Amp's settings stay on Amp's pages. */
  let { tick, onopen, onstatus, onchange }: { tick: number; onopen: (id: string, kind: 'chat' | 'space') => void; onstatus: (s: any) => void; onchange: () => void } = $props();

  let archived = $state<any[] | null>(null);
  let archivedProjects = $state<any[] | null>(null);
  let loadingProjects = $state(false);
  async function loadArchivedProjects() {
    loadingProjects = true;
    archivedProjects = await api('projects/archived').catch((e) => ((error = e.message), []));
    loadingProjects = false;
  }
  async function unarchiveProject(id: string) {
    await api(`projects/${id}/unarchive`, {}).catch((e) => (error = e.message));
    onchange();
    await loadArchivedProjects();
  }
  let error = $state<string | null>(null);

  /** Updates and the Mac runner (server/deploy.ts, server/runner.ts). */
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
    !upd ? '' : upd.step ? upd.step : upd.ready ? 'Update ready' : st?.live?.deployError ? "Last update didn't go live" : upd.checkedAt ? `Up to date · checked ${ago(upd.checkedAt)}` : '',
  );
  let loadingArchived = $state(false);
  async function loadArchived() {
    loadingArchived = true;
    archived = await api('archived').catch((e) => ((error = e.message), []));
    loadingArchived = false;
  }
  async function unarchive(id: string) {
    await api(`chats/${id}/unarchive`, {}).catch((e) => (error = e.message));
    await loadArchived();
  }
</script>

<section class="settings">
  <header><h1>Settings</h1></header>
  <div class="page">
    {#if error}<p class="notice">{error}</p>{/if}

    <div class="group col">
      <div class="head">
        <h2>Account</h2>
        <a class="btn" href="https://ampcode.com/settings" target="_blank" rel="noreferrer">Amp Settings<Icon name="external" size={14} /></a>
      </div>
      {#if st?.authentication?.credentialPolicy === 'restart-only'}
        <p class="credential-owner">Verified Owner: {st.authentication.ownerId}</p>
        <p class="desc">Credential changes require a helper restart and fresh verification. This session does not detect external credential replacement.</p>
      {:else if st}
        <p class="desc">Private draft recovery is unavailable without a verified helper owner.</p>
      {/if}
    </div>

    <div class="group">
      <div class="head">
        <h2><label for="theme">Cue Theme</label></h2>
      </div>
      <select id="theme" value={cueTheme.id} onchange={e => setCueTheme(e.currentTarget.value)}>
        {#each Object.entries(CUE_THEMES) as [id, t]}<option value={id}>{t.name}</option>{/each}
      </select>
    </div>
    <div class="group col">
      <div class="head">
        <h2>Theme Bar</h2>
        <label class="switch"><input type="checkbox" role="switch" checked={cueBar.open} onchange={(e) => setCueBar(e.currentTarget.checked)} /><span class="track"></span><span class="sr">Show the theme bar</span></label>
      </div>
      <p class="desc">Shows the theme and appearance bar at the bottom of Cue, as in the prototype.</p>
    </div>
    <div class="group"><div class="head"><h2><label for="appearance">Appearance</label></h2></div><select id="appearance" value={cueTheme.appearance} onchange={e => setCueTheme(cueTheme.id, e.currentTarget.value)}><option value="auto">Auto</option><option value="light">Light</option><option value="dark">Dark</option></select></div>

    <VoiceSettings />

    {#if prefs && upd}
    <div class="group col">
      <div class="head">
        <h2>Updates</h2>
        <button onclick={checkNow} disabled={checking || Boolean(upd.step)}>Check Now{#if checking}<span class="spinner"></span>{/if}</button>
      </div>
      <div class="fields">
        <label>Install <select value={prefs.updates} onchange={(e) => save({ updates: e.currentTarget.value as 'auto' | 'ask' })}><option value="auto">Automatically</option><option value="ask">When I Apply</option></select></label>
        <label>Check Every <select value={prefs.checkEverySecs} onchange={(e) => save({ checkEverySecs: Number(e.currentTarget.value) })}>{#each withValue(EVERY, prefs.checkEverySecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select></label>
        {#if prefs.updates === 'auto'}
          <label>Apply After <select value={prefs.applyAfterSecs} onchange={(e) => save({ applyAfterSecs: Number(e.currentTarget.value) })}>{#each withValue(AFTER, prefs.applyAfterSecs) as [n, t] (n)}<option value={n}>{t}</option>{/each}</select></label>
        {/if}
      </div>
      {#if updateNote}<p class="desc">{updateNote}</p>{/if}
    </div>
    {/if}

    {#if prefs && st?.runner}
    <div class="group">
      <div class="head">
        <h2><label for="runner">Mac Runner</label></h2>
      </div>
      <select id="runner" value={prefs.runner === 'amp-app' ? 'amp-app' : 'own'} onchange={(e) => save({ runner: e.currentTarget.value as 'own' | 'amp-app' })}>
        <option value="own">This client's ({st.runner.own.id})</option>
        <option value="amp-app" disabled={!st.runner.ampApp && prefs.runner !== 'amp-app'}>Amp's app ({st.runner.ampApp ?? 'not running'})</option>
      </select>
    </div>
    {/if}

    <div class="group col">
      <div class="head">
        <button class="disclose" onclick={() => (archived === null ? loadArchived() : (archived = null))} disabled={loadingArchived} aria-expanded={archived !== null}>
          <span class="caret" class:open={archived !== null}><Icon name="chevron" size={12} /></span>Archived Chats{#if archived}<span class="count"> ({archived.length})</span>{/if}
          {#if loadingArchived}<span class="spinner"></span>{/if}
        </button>
      </div>
      {#if archived !== null}
        <ul>
          {#each archived as c (c.id)}
            <li>
              <button class="row" title="Unarchive and open" onclick={async () => (await unarchive(c.id), onopen(c.id, c.kind))}>
                {#if c.kind === 'space'}<span class="kind"><span class="diamond" aria-label="Space"></span></span>{/if}
                <span class="label">{c.title}</span>
                <span class="meta">{c.projectName ?? 'No project'} · {ago(c.updatedAt)}</span>
              </button>
              <button class="unarchive" onclick={() => unarchive(c.id)}>Unarchive</button>
            </li>
          {:else}<li class="empty">No archived chats</li>{/each}
        </ul>
      {/if}
    </div>

    <div class="group col">
      <div class="head">
        <button class="disclose" onclick={() => (archivedProjects === null ? loadArchivedProjects() : (archivedProjects = null))} disabled={loadingProjects} aria-expanded={archivedProjects !== null}>
          <span class="caret" class:open={archivedProjects !== null}><Icon name="chevron" size={12} /></span>Archived Projects{#if archivedProjects}<span class="count"> ({archivedProjects.length})</span>{/if}
          {#if loadingProjects}<span class="spinner"></span>{/if}
        </button>
      </div>
      {#if archivedProjects !== null}
        <ul>
          {#each archivedProjects as p (p.id)}
            <li>
              <span class="row"><span class="label">{p.name}</span><span class="meta">{p.namespace}</span></span>
              <button class="unarchive" onclick={() => unarchiveProject(p.id)}>Unarchive</button>
            </li>
          {:else}<li class="empty">No archived projects</li>{/each}
        </ul>
      {/if}
    </div>

  </div>
</section>

<style>
  .settings { display: flex; flex-direction: column; height: 100%; }
  header { display: flex; align-items: center; height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  h1 { font-size: var(--text-m); font-weight: var(--weight-medium); }
  .page { flex: 1; overflow-y: auto; padding: var(--sp-4) var(--sp-5) var(--sp-6); }
  .page > * { max-width: var(--content-w); margin-left: auto; margin-right: auto; }
  .group { display: flex; align-items: center; gap: var(--sp-4); padding: var(--sp-4) 0; border-bottom: 1px solid var(--rule); }
  .group:last-child { border-bottom: 0; }
  .group.col { flex-direction: column; align-items: stretch; gap: var(--sp-2); }
  .head { flex: 1; display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4); flex-wrap: wrap; }
  .group:not(.col) .head { display: block; }
  h2 { font-size: var(--text-m); font-weight: var(--weight-medium); }
  .count { margin-left: 2px; color: var(--muted); font-weight: var(--weight-regular); }
  .disclose { justify-content: flex-start; height: auto; padding: 0; margin-left: -18px; border: 0; background: none; font-weight: var(--weight-medium); gap: 6px; }
  .disclose:hover:not(:disabled) { background: none; }
  .disclose:disabled { opacity: 1; }
  .disclose .spinner { color: var(--muted); }
  .caret { display: flex; color: var(--faint); transition: transform 0.12s; }
  .caret.open { transform: rotate(90deg); }
  .desc { margin: 2px 0 0; color: var(--muted); font-size: var(--text-s); width: 100%; }
  .group.col .desc { margin-top: calc(-1 * var(--sp-1)); }
  .credential-owner { overflow-wrap: anywhere; }
  .btn { display: inline-flex; align-items: center; gap: 6px; height: var(--control-h); padding: 0 var(--sp-3); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); background: var(--bg-raised); color: var(--fg); text-decoration: none; flex: none; }
  .btn:hover { background: var(--hover); text-decoration: none; }
  .btn :global(.icon) { color: var(--muted); }
  ul { list-style: none; margin: var(--sp-1) 0 0; padding: 0; }
  li { position: relative; display: flex; gap: var(--sp-3); align-items: center; min-height: 30px; }
  ul { margin-left: calc(-1 * var(--sp-2)); margin-right: calc(-1 * var(--sp-2)); }
  li .row .meta { font-size: var(--text-s); color: var(--muted); }
  .unarchive { position: absolute; right: var(--sp-1); height: 24px; padding: 0 var(--sp-2); font-size: var(--text-s); background: var(--bg-raised); opacity: 0; }
  li:hover .unarchive, .unarchive:focus-visible { opacity: 1; }
  .kind { color: var(--muted); display: flex; }
  .meta { color: var(--muted); font-size: var(--text-s); flex: none; }
  .empty { color: var(--faint); font-size: var(--text-s); }
  .notice { margin-bottom: var(--sp-2); }
  .fields { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-4); }
  .fields label { display: inline-flex; align-items: center; gap: var(--sp-2); }
  .switch { position: relative; display: inline-flex; cursor: pointer; flex: none; }
  .switch input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .track { width: 32px; height: 18px; border-radius: 9px; background: var(--rule-strong); transition: background 0.15s; position: relative; }
  .track::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--on-fill); box-shadow: var(--shadow-knob); transition: transform 0.15s; }
  .switch input:checked + .track { background: var(--accent-fill); }
  .switch input:checked + .track::after { transform: translateX(14px); background: var(--on-accent); }
  .switch input:focus-visible + .track { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
</style>
