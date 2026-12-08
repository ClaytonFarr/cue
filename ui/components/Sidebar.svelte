<script lang="ts">
  import { ago, api, store } from '../lib/api.ts';
  import { chatMenu, projectMenu, type MenuItem } from '../lib/actions.ts';
  import { showError } from '../lib/dialog.svelte.ts';
  import AddProject from './AddProject.svelte';
  import AddSpace from './AddSpace.svelte';
  import { prefetch } from '../lib/thread.svelte.ts';
  import Icon, { type IconName } from './Icon.svelte';
  import Menu from './Menu.svelte';
  import HoverCard, { type Card } from './HoverCard.svelte';
  import { slide } from 'svelte/transition';
  import { tick } from 'svelte';
  import { restoreScroll, takeScroll } from '../lib/keep.ts';
  import { activeOf, stateLabel, type Automation } from './RailSide.svelte';

  /** The sidebar (docs/build-plan.md, "Sidebar"): Puck, Pinned, Projects, Spaces with no project, Recent, Scheduled. Cue calls it Work. */
  type Item = { id: string; kind: 'chat' | 'space'; title: string; updatedAt: string; unread: boolean; state: string | null; pinned: boolean; projectName: string | null; repo: string | null; model: string | null; status: string | null; spaceName?: string };
  type Project = { id: string; name: string; namespace: string; repo: string | null; spaces: Item[]; chats: Item[] };
  type Data = { pinned: Item[]; projects: Project[]; spaces: Item[]; recent: Item[] };

  let {
    data,
    error = null,
    lastGood = false,
    live = null,
    selected,
    view,
    onopen,
    onpuck,
    onnew,
    onchange,
    onhide,
    ontheme,
    automations = null,
    scheduledError = null,
    scheduledItem = null,
    onscheduled,
    onscheduledretry,
    docked = true,
  }: {
    data: Data | null;
    error?: string | null;
    lastGood?: boolean;
    /** A deploy that did not go live, a fallback build running because the current one failed to start, a ready update. */
    live?: {
      deployError: { sha: string | null; message: string } | null;
      fallback: { from: string; running: string; reason: string | null } | null;
      update?: { ready: { sha: string; subject: string; applyAt: string | null } | null; launcherChanged: boolean };
    } | null;
    selected: string | null;
    view: string;
    onopen: (id: string, kind: 'chat' | 'space') => void;
    onpuck: () => void;
    onnew: (project?: { id: string; name: string }) => void;
    onchange: () => void;
    onhide: () => void;
    /** Opens Cue's theme bar, as the prototype's Work footer does. */
    ontheme?: () => void;
    /** Amp's automations, shown as Work's Scheduled group (decided 2026-12-07: Scheduled lives in Work, not on the rail). */
    automations?: Automation[] | null;
    scheduledError?: string | null;
    scheduledItem?: string | null;
    onscheduled?: (id: string) => void;
    onscheduledretry?: () => void;
    /** False in the flyout: the button then docks the sidebar. */
    docked?: boolean;
  } = $props();

  /** Version 3 writes the app identity for the launcher's force-quit watch; both update only with mac:update. */
  const SHELL_VERSION = 3;
  const shell = (window as any).amcShell as { version: number } | undefined;
  const macUpdate = $derived(
    [shell && shell.version < SHELL_VERSION ? 'the Mac app' : null, live?.update?.launcherChanged ? 'the launcher' : null].filter(Boolean).join(' and '),
  );
  let applying = $state(false);
  async function applyUpdate() {
    applying = true;
    await api('update/apply', { sha: live?.update?.ready?.sha }).catch(() => {});
    applying = false;
  }
  let now = $state(Date.now());
  $effect(() => {
    if (!live?.update?.ready?.applyAt) return;
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });
  function until(iso: string, at: number) {
    const s = Math.max(0, Math.round((Date.parse(iso) - at) / 1000));
    return s < 60 ? `in ${s} s` : `in ${Math.round(s / 60)} min`;
  }

  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
  let renaming = $state<string | null>(null);
  let renameText = $state('');
  let collapsed = $state<Record<string, boolean>>(JSON.parse(store.get('sidebar:collapsed') ?? '{}'));
  $effect(() => store.set('sidebar:collapsed', JSON.stringify(collapsed)));
  let adding = $state<'project' | 'space' | null>(null);
  /** The list has scrolled under the fixed top rows; a rule then marks the edge. */
  let scrolled = $state(false);
  let scrollEl: HTMLElement | undefined = $state();
  /** The list's position before a reload after a UI deploy (lib/keep.ts), applied once the list has loaded. */
  let place = takeScroll('sidebar');
  $effect(() => {
    if (!place || !scrollEl || !data) return;
    const s = place;
    place = null;
    tick().then(() => scrollEl && restoreScroll(scrollEl, { ...s, atEnd: false }));
  });
  /** Groups collapse like projects; their state shares the stored map under "g:<group>". */
  const toggle = (key: string) => (collapsed[key] = !collapsed[key]);

  function contextMenu(e: MouseEvent, c: Item) {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu = {
      x: e.clientX,
      y: r.bottom + 2,
      items: chatMenu(c, {
        onrename: () => ((renaming = c.id), (renameText = c.title)),
        onchange,
      }),
    };
  }

  /** Right-click on a project, or its ... button (the menu then opens under the button). */
  function projectContextMenu(e: MouseEvent, p: Project) {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu = {
      x: e.type === 'click' ? r.left : e.clientX,
      y: r.bottom + 2,
      items: projectMenu(p, {
        onnew: () => onnew({ id: p.id, name: p.name }),
        onrename: () => ((renaming = p.id), (renameText = p.name)),
        onchange,
      }),
    };
  }

  // Enter saves and closes the field, which also fires blur: each saves once.
  async function renameProject(p: Project) {
    if (renaming !== p.id) return;
    const t = renameText.trim();
    renaming = null;
    if (!t || t === p.name) return;
    await api(`projects/${p.id}/rename`, { name: t }).catch((e) => showError(e.message));
    onchange();
  }

  async function rename(c: Item) {
    if (renaming !== c.id) return;
    const t = renameText.trim();
    renaming = null;
    if (!t || t === c.title) return;
    await api(`chats/${c.id}/rename`, { title: t }).catch((e) => showError(e.message));
    onchange();
  }

  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const working = (c: Item) => Boolean(c.state && c.state !== 'idle');

  /** Hover cards (in place of native tooltips): where an item lives and its details, after a short rest. */
  let card = $state<Card | null>(null);
  let cardTimer: ReturnType<typeof setTimeout> | undefined;
  function hover(e: PointerEvent, make: () => Omit<Card, 'x' | 'y'>) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => (card = { ...make(), x: r.right + 6, y: r.top - 6 }), card ? 0 : 450);
  }
  function unhover() {
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => (card = null), 60);
  }
  const itemCard = (c: Item) => ({
    title: c.title,
    meta: ago(c.updatedAt),
    lines: [
      c.spaceName ? { icon: 'space' as const, text: c.spaceName } : null,
      { icon: 'folder' as const, text: c.projectName ?? 'No project' },
      c.repo ? { icon: 'repo' as const, text: c.repo } : null,
      c.status ? { icon: 'chat' as const, text: c.status } : null,
    ].filter((l) => l !== null),
  });
  const projectCard = (p: Project) => ({
    title: p.name,
    lines: [
      { icon: 'chat' as const, text: [p.chats.length ? plural(p.chats.length, 'chat') : 'No chats', p.spaces.length ? plural(p.spaces.length, 'Space') : null].filter(Boolean).join(', ') },
      p.repo ? { icon: 'repo' as const, text: p.repo } : null,
    ].filter((l) => l !== null),
  });
</script>

{#snippet head(key: string, label: string, action?: { label: string; icon: IconName; run: () => void })}
  <div class="group-head">
    <button class="group-toggle" onclick={() => toggle(`g:${key}`)} aria-expanded={!collapsed[`g:${key}`]}>
      {label}<span class="caret" class:open={!collapsed[`g:${key}`]}><Icon name="chevron" size={12} /></span>
    </button>
    {#if action}<button class="icon small act" onclick={action.run} aria-label={action.label} title={action.label}><Icon name={action.icon} size={14} /></button>{/if}
  </div>
{/snippet}

{#snippet row(c: Item, nested = false)}
  <li>
    {#if renaming === c.id}
      <!-- svelte-ignore a11y_autofocus -->
      <input class="rename" bind:value={renameText} autofocus onblur={() => rename(c)} onkeydown={(e) => (e.key === 'Enter' ? rename(c) : e.key === 'Escape' && (renaming = null))} />
    {:else}
      <button class="row item" data-id={c.id} class:selected={c.id === selected} class:unread={c.unread && c.id !== selected} onclick={() => ((card = null), onopen(c.id, c.kind))} onpointerenter={(e) => (prefetch(c.id), hover(e, () => itemCard(c)))} onpointerleave={unhover} oncontextmenu={(e) => ((card = null), contextMenu(e, c))}>
        {#if c.kind === 'space' || nested}<span class="lead">{#if c.kind === 'space'}<span class="diamond" aria-label="Space"></span>{/if}</span>{/if}
        <span class="label">{c.title}</span>
        {#if working(c)}<span class="meta work" aria-label="Working"><span class="spinner"></span></span>
        {:else if c.unread && c.id !== selected}<span class="unread-dot" aria-label="Unread"></span>
        {:else}<span class="meta">{ago(c.updatedAt)}</span>{/if}
      </button>
    {/if}
  </li>
{/snippet}

{#snippet none()}<li class="none">None</li>{/snippet}

<nav class="side">
  <div class="top" class:scrolled>
    <button class="icon small hide" onclick={onhide} aria-label={docked ? 'Hide sidebar' : 'Show sidebar'} title="{docked ? 'Hide' : 'Show'} sidebar (⌘B)"><Icon name="sidebar" size={14} /></button>
    <button class="row puck" class:selected={view === 'puck'} onclick={onpuck}><Icon name="puck" /><span class="label">Puck</span></button>
    <button class="row" class:selected={view === 'new'} onclick={() => onnew()}><Icon name="compose" /><span class="label">New Chat</span></button>
  </div>

  <div class="scroll" data-keep-scroll="sidebar" bind:this={scrollEl} onscroll={(e) => ((scrolled = e.currentTarget.scrollTop > 0), (card = null))}>
    {#if error}
      <div class="notice">
        <span class="label" title={error}>Couldn't load chats</span>
        <button onclick={onchange}>Retry</button>
      </div>
    {/if}

    {#if !data}
      {#if !error}
        <div class="loading" aria-label="Loading chats">
          {#each [62, 80, 54, 72, 46, 68] as w}<span style:width="{w}%"></span>{/each}
        </div>
      {/if}
    {:else}
      {#if data.pinned.length}
        {@render head('pinned', 'Pinned')}
        {#if !collapsed['g:pinned']}<ul>{#each data.pinned as c (c.id)}{@render row(c)}{/each}</ul>{/if}
      {/if}

      {@render head('projects', 'Projects', { label: 'New project', icon: 'plus', run: () => (adding = 'project') })}
      {#if !collapsed['g:projects']}
      {#each data.projects as p (p.id)}
        {@const count = p.spaces.length + p.chats.length}
        <!-- Projects with chats start open; empty ones start closed. Either way the stored choice wins. -->
        {@const open = count ? !collapsed[p.id] : collapsed[p.id] === false}
        <div class="project" class:open oncontextmenu={(e) => projectContextMenu(e, p)} role="presentation">
          {#if renaming === p.id}
            <!-- svelte-ignore a11y_autofocus -->
            <input class="rename" bind:value={renameText} autofocus onblur={() => renameProject(p)} onkeydown={(e) => (e.key === 'Enter' ? renameProject(p) : e.key === 'Escape' && (renaming = null))} />
          {:else}
            <button class="row phead" onclick={() => (collapsed[p.id] = open)} onpointerenter={(e) => hover(e, () => projectCard(p))} onpointerleave={unhover} aria-expanded={open}>
              <span class="lead"><Icon name={open ? 'folder-open' : 'folder'} /></span><span class="label">{p.name}</span>
            </button>
            <span class="pacts">
              <button class="icon small" onclick={(e) => projectContextMenu(e, p)} aria-label="Project actions for {p.name}" title="More"><Icon name="more" size={14} /></button>
              <button class="icon small" onclick={() => onnew({ id: p.id, name: p.name })} aria-label="New chat in {p.name}" title="New chat in {p.name}"><Icon name="compose" size={14} /></button>
            </span>
          {/if}
        </div>
        {#if open}
          <ul class="children" transition:slide={{ duration: 160 }}>
            {#each p.spaces as c (c.id)}{@render row(c, true)}{/each}
            {#each p.chats as c (c.id)}{@render row(c, true)}{/each}
            {#if !count}<li class="none"><span class="lead"></span>No chats</li>{/if}
          </ul>
        {/if}
      {:else}<ul>{@render none()}</ul>
      {/each}
      {/if}

      {@render head('spaces', 'Spaces', { label: 'New Space', icon: 'plus', run: () => (adding = 'space') })}
      {#if !collapsed['g:spaces']}<ul>{#each data.spaces as c (c.id)}{@render row(c)}{:else}{@render none()}{/each}</ul>{/if}

      {@render head('recent', 'Recent', { label: 'New chat without a project', icon: 'compose', run: () => onnew() })}
      {#if !collapsed['g:recent']}<ul>{#each data.recent as c (c.id)}{@render row(c)}{:else}{@render none()}{/each}</ul>{/if}

      {#if onscheduled}
        {@render head('scheduled', 'Scheduled')}
        {#if !collapsed['g:scheduled']}
          {#if scheduledError}<div class="notice"><span class="label" title={scheduledError}>Couldn't load automations</span><button onclick={onscheduledretry}>Retry</button></div>
          {:else if !automations}<ul><li class="none">Loading…</li></ul>
          {:else}<ul>{#each [...activeOf(automations), ...automations.filter((a) => !a.enabled)] as a (a.id)}
            <li><button class="row item" class:off={!a.enabled} class:selected={view === 'scheduled' && a.id === scheduledItem} onclick={() => onscheduled(a.id)}>
              <span class="label">{a.title}</span><span class="meta">{stateLabel(a) ?? (a.nextRunAt ? new Date(a.nextRunAt).toLocaleDateString(undefined, { weekday: 'short' }) : '')}</span>
            </button></li>
          {:else}{@render none()}{/each}</ul>{/if}
        {/if}
      {/if}
    {/if}
  </div>

  {#if ontheme}<div class="foot nav-foot"><button class="row" onclick={ontheme}><Icon name="settings" /><span class="label">Theme</span></button></div>{/if}
  {#if lastGood}<div class="foot"><p class="muted build">Last-good build</p></div>{/if}
  {#if live?.update?.ready || macUpdate}
    <div class="foot update" role="status">
      {#if live?.update?.ready}
        {@const r = live.update.ready}
        <div class="ready" title="{r.sha.slice(0, 8)} {r.subject}">
          <span class="what">Update ready{#if r.applyAt}<span class="muted">&nbsp;· {until(r.applyAt, now)}</span>{/if}</span>
          <button class="primary" onclick={applyUpdate} disabled={applying}>{r.applyAt ? 'Apply Now' : 'Apply'}</button>
        </div>
      {/if}
      {#if macUpdate}
        <details data-keep="live:mac-update"><summary>Run pnpm mac:update</summary><p class="why">This version changes {macUpdate}, which updates only with <code>pnpm mac:update</code> in the folder you installed from.</p></details>
      {/if}
    </div>
  {/if}
  {#if live?.fallback || live?.deployError}
    <div class="foot live" role="status">
      {#if live.fallback}
        <details data-keep="live:fallback"><summary>Running an older build</summary><p class="why">Build {live.fallback.from} failed to start, so {live.fallback.running} runs. A pushed fix deploys as usual.</p>{#if live.fallback.reason}<pre>{live.fallback.reason}</pre>{/if}</details>
      {/if}
      {#if live.deployError}
        <details data-keep="live:deploy"><summary>A deploy didn't go live</summary><p class="why">{live.deployError.sha ? `Commit ${live.deployError.sha.slice(0, 8)}` : 'The new commit'} failed a check. The current build still runs.</p><pre>{live.deployError.message}</pre></details>
      {/if}
    </div>
  {/if}
</nav>

{#if card}<HoverCard {card} />{/if}
{#if menu}<Menu {...menu} onclose={() => (menu = null)} />{/if}
{#if adding === 'project'}<AddProject onclose={() => (adding = null)} oncreated={onchange} />{/if}
{#if adding === 'space'}<AddSpace onclose={() => (adding = null)} oncreated={(id) => (onchange(), onopen(id, 'space'))} />{/if}

<style>
  .side { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .top { position: relative; display: flex; flex-direction: column; gap: 1px; padding: var(--sp-3) var(--sp-2) var(--sp-1); border-bottom: 1px solid transparent; transition: border-color 0.12s; }
  .top.scrolled { border-bottom-color: var(--rule); }
  .top .row :global(.icon) { color: var(--muted); }
  .puck, .puck :global(.icon) { color: var(--accent) !important; }
  /* Puck's row stops short of the hide-sidebar button. */
  .puck { width: calc(100% - 30px); }
  .puck.selected { background: var(--accent-soft); }
  .scroll { flex: 1; overflow-y: auto; padding: 0 var(--sp-2) var(--sp-4); }
  .scroll > .notice { margin-top: var(--sp-2); }
  .scroll > .notice .label { flex: 1; }
  ul { list-style: none; margin: 0; padding: 0; }

  /* Groups: a muted label with room above it, as in the Codex sidebar. The chevron and the group's add button show on hover. */
  .group-head { position: relative; display: flex; align-items: center; height: 28px; margin-top: 20px; }
  .group-head:first-child { margin-top: var(--sp-3); }
  .group-toggle { height: 28px; padding: 0 var(--sp-2); gap: 4px; border: 0; background: none; color: var(--muted); font-size: var(--text-m); font-weight: var(--weight-medium); }
  .group-toggle:hover:not(:disabled) { background: none; color: var(--fg); }
  .caret { display: flex; width: 12px; color: var(--faint); transition: transform 0.12s; }
  .caret.open { transform: rotate(90deg); }
  .group-toggle .caret { opacity: 0; }
  .group-head:hover .caret, .group-toggle:focus-visible .caret, .group-toggle .caret:not(.open) { opacity: 1; }

  /* One content column: every row has a 16px lead slot (a folder, a Space diamond, or nothing), so every label starts
     where Puck's and New Chat's labels start. Group labels sit on the icon column. */
  .lead { display: flex; flex: none; align-items: center; justify-content: center; width: 16px; color: var(--muted); }
  .item { height: 28px; }
  .work { color: var(--muted); }
  .item .meta:not(.work) { opacity: 0; }
  .item:hover .meta, .item.selected .meta, .item:focus-visible .meta { opacity: 1; }
  .none { display: flex; align-items: center; gap: var(--sp-2); height: 28px; padding: 0 var(--sp-2); color: var(--faint); }
  .project { position: relative; display: flex; align-items: center; margin-top: 2px; }
  .phead { height: 28px; }
  .project:hover .phead, .project:focus-within .phead { padding-right: 56px; }
  /* An open project's last row gets more room below it than rows get between them. */
  .children { margin-bottom: var(--sp-2); }

  /* Add buttons share one right edge: each group's add button and a project's ... and New chat show on hover. */
  .hide { position: absolute; top: calc(var(--sp-3) + 3px); right: calc(var(--sp-2) + 3px); z-index: 1; }
  .icon.small { width: 22px; height: 22px; border-radius: 4px; color: var(--muted); }
  .icon.small:hover { background: var(--hover); color: var(--fg); }
  .act, .pacts { position: absolute; right: 3px; opacity: 0; }
  .pacts { display: flex; gap: 4px; }
  .group-head:hover .act, .act:focus-visible, .project:hover .pacts, .pacts:focus-within { opacity: 1; }
  .rename { width: 100%; height: 28px; }
  .foot { padding: var(--sp-2); border-top: 1px solid var(--rule); }
  .build { margin: 0 var(--sp-2); font-size: var(--text-s); }
  .update .ready { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); padding: 0 0 0 var(--sp-2); font-size: var(--text-s); }
  .update .ready button { height: 24px; padding: 0 var(--sp-2); font-size: var(--text-s); }
  .update summary { padding: var(--sp-1) var(--sp-2); font-size: var(--text-s); cursor: pointer; }
  .update .why { margin: 0 var(--sp-2) var(--sp-1); font-size: var(--text-s); color: var(--muted); }
  .live summary { padding: var(--sp-1) var(--sp-2); color: var(--danger); font-size: var(--text-s); cursor: pointer; }
  .live .why { margin: 0 var(--sp-2) var(--sp-1); font-size: var(--text-s); color: var(--muted); }
  .live pre { margin: 0 var(--sp-2) var(--sp-1); max-height: 160px; overflow: auto; font-size: 11px; white-space: pre-wrap; word-break: break-word; }
  .loading { display: flex; flex-direction: column; gap: 14px; padding: var(--sp-5) var(--sp-2); }
  .loading span { height: 10px; border-radius: 5px; background: var(--hover); animation: pulse 1.4s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity: 0.5; } }
</style>
