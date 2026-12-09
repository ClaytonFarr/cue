<script lang="ts">
  import { untrack } from 'svelte';
  import { reopened } from '../lib/keep.ts';
  import { ago, api } from '../lib/api.ts';
  import ChatView from './ChatView.svelte';
  import Icon from './Icon.svelte';
  import { schedulesOn } from '../lib/schedules.svelte.ts';
  import { changed } from '../lib/optimistic.svelte.ts';

  /** A Space: its orchestrator chat, with an inner list of its child threads (as in Amp's app). */
  let { space, child, title, pinned, sourceMessage, onchild, onchange, onremoved, onwork, workOpen = false }: {
    space: string; child: string | null; title: string; pinned: boolean; sourceMessage?: string;
    onchild: (id: string | null, replace?: boolean) => void; onchange: () => void; onremoved: () => void;
    /** Opens the Work drawer (App), from the list's header. */
    onwork?: (keyboard: boolean) => void;
    workOpen?: boolean;
  } = $props();

  let threads = $state<any[]>([]);
  let navigationOpen = $state(false);
  let navigationToggle: HTMLButtonElement;
  function selectChild(id: string | null) {
    onchild(id);
    if (navigationOpen) {
      navigationOpen = false;
      navigationToggle.focus({ preventScroll: true });
    }
  }
  let showArchived = $state(untrack(() => reopened(`space:archived:${space}`)));
  async function load() {
    threads = await api(`spaces/${space}/threads`).catch(() => []);
  }
  $effect(() => {
    void space;
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  });
  // A chat archived or deleted here leaves the list at once, as in Work.
  const active = $derived(threads.filter((t) => !t.archived && !changed.gone[t.id]));
  // As in Amp's Space panel: the Space's own threads, each with the threads started from it folded under it.
  const families = $derived.by(() => {
    const out: { t: any; kids: any[] }[] = [];
    for (const t of active) {
      if (t.depth && out.length) out.at(-1)!.kids.push(t);
      else out.push({ t, kids: [] });
    }
    return out;
  });
  let kidsShown = $state<Record<string, boolean>>({});
  const showsKids = (f: { t: any; kids: any[] }) => kidsShown[f.t.id] ?? (reopened(`space:kids:${f.t.id}`) || f.kids.some((k) => k.id === child));
  // Opening a folded thread from elsewhere (the catch-up card, a link) shows its fold again.
  $effect(() => {
    const c = child;
    untrack(() => families.filter((f) => f.kids.some((k) => k.id === c)).forEach((f) => delete kidsShown[f.t.id]));
  });
  const done = $derived(threads.filter((t) => t.archived));
  const current = $derived(threads.find((t) => t.id === child));
</script>

{#snippet workButton()}
  {#if onwork}<button class="icon small work-toggle" onclick={(e) => onwork(e.detail === 0)} aria-label="Work" aria-controls="work" aria-expanded={workOpen} title="Work (⌘B)"><Icon name="work" size={14} /></button>{/if}
{/snippet}

{#snippet thread(t: any, archived = false, kids: any[] = [], shown = false)}
  {@const sch = archived ? [] : schedulesOn(t.id)}
  <li class:fold={kids.length}>
    <button class="row" class:archived class:nested={!archived && t.depth} class:selected={t.id === child} title={[t.repo, t.model, t.status].filter(Boolean).join('\n')} onclick={() => selectChild(t.id)}>
      <span class="label">{t.title}</span>
      {#if sch.length}<span class="sched" class:off={!sch.some((a) => a.enabled)} aria-label={sch.some((a) => a.enabled) ? 'Scheduled' : 'Schedule paused'} title={sch.map((a) => a.schedule ?? a.title).join('\n')}><Icon name="scheduled" size={12} /></span>{/if}
      {#if !archived && t.state && t.state !== 'idle'}<span class="meta" aria-label="Working"><span class="spinner"></span></span>
      {:else if !archived && t.unread && t.id !== child}<span class="unread-dot" aria-label="Unread"></span>
      {:else}<span class="meta">{ago(t.updatedAt)}</span>{/if}
    </button>
    {#if kids.length}
      <!-- As Amp's chevron: a closed fold still says when a thread in it is unread or working. -->
      {@const unread = kids.filter((k) => k.unread && k.id !== child).length}
      {@const working = kids.filter((k) => k.state && k.state !== 'idle').length}
      {@const label = [`${shown ? 'Hide' : 'Show'} ${kids.length} ${kids.length === 1 ? 'thread' : 'threads'}`, working && `${working} working`, unread && `${unread} unread`].filter(Boolean).join(', ')}
      <button class="ghost kids" aria-expanded={shown} aria-label={`${label} started from ${t.title}`} title={label} data-keep={`space:kids:${t.id}`} onclick={() => (kidsShown[t.id] = !shown)}>
        {#if !shown && working}<span class="spinner"></span>
        {:else}<span class="caret" class:open={shown}><Icon name="chevron" size={12} /></span>{/if}
        {#if !shown && unread}<span class="unread-dot"></span>{/if}
      </button>
    {/if}
  </li>
{/snippet}

<div class="space" class:navigation-open={navigationOpen}>
  <!-- Narrow screens: the list folds under this bar, which keeps the Space's name and Work in reach. -->
  <div class="narrow-bar"><button bind:this={navigationToggle} class="ghost navigation-toggle" aria-expanded={navigationOpen} aria-controls="space-chats" onclick={() => (navigationOpen = !navigationOpen)}>{title} <Icon name="chevron" size={12} /></button>{@render workButton()}</div>
  <aside id="space-chats">
    <!-- The Space names the list; the main header names what is open in it (docs/intent-and-direction.md, Navigation). -->
    <!-- The Space's name is also its conversation: picking it returns from a thread. -->
    <div class="head"><h2><button class="row main" class:selected={!child} aria-current={!child ? 'page' : undefined} onclick={() => selectChild(null)}><span class="lead"><span class="diamond" aria-label="Space"></span></span><span class="label">{title}</span></button></h2>{@render workButton()}</div>
    <ul>
      {#each families as f (f.t.id)}
        {@const shown = showsKids(f)}
        {@render thread(f.t, false, f.kids, shown)}
        {#if shown}{#each f.kids as k (k.id)}{@render thread(k)}{/each}{/if}
      {:else}<li class="empty">No chats yet</li>{/each}
    </ul>
    {#if done.length}
      <button class="ghost toggle" onclick={() => (showArchived = !showArchived)} aria-expanded={showArchived} data-keep={`space:archived:${space}`}>
        <span class="caret" class:open={showArchived}><Icon name="chevron" size={12} /></span>Archived ({done.length})
      </button>
      {#if showArchived}
        <ul>{#each done as t (t.id)}{@render thread(t, true)}{/each}</ul>
      {/if}
    {/if}
  </aside>
  <section>
    {#key child ?? space}
      {#if child}
        <ChatView routed id={child} {sourceMessage} fallbackTitle={current?.title} pinned={current?.pinned} onchange={() => (load(), onchange())} onremoved={() => (onchild(null, true), load())} />
      {:else}
        <ChatView routed id={space} {sourceMessage} fallbackTitle={title} kind="space" {pinned} {onchange} {onremoved} />
      {/if}
    {/key}
  </section>
</div>

<style>
  .space { display: grid; grid-template-columns: 240px 1fr; height: 100%; min-height: 0; }
  .narrow-bar { display: none; }
  aside { border-right: 1px solid var(--rule); overflow-y: auto; padding: 0 var(--sp-2) var(--sp-2); }
  .head { display: flex; align-items: center; height: var(--header-h); margin: 0 calc(-1 * var(--sp-2)); padding: 0 var(--sp-2); border-bottom: 1px solid var(--rule); box-sizing: border-box; margin-bottom: var(--sp-2); }
  .head { justify-content: space-between; gap: var(--sp-2); }
  .head h2 { flex: 1; min-width: 0; margin: 0; font-size: var(--text-m); font-weight: var(--weight-medium); }
  .head h2 .row { width: 100%; height: 28px; font-weight: inherit; }
  .icon.small { flex: none; width: 22px; height: 22px; border-radius: 4px; color: var(--muted); }
  .icon.small:hover { background: var(--hover); color: var(--fg); }
  section { min-width: 0; min-height: 0; }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { height: 28px; }
  .lead { display: flex; flex: none; align-items: center; justify-content: center; width: 16px; }
  .archived .label { color: var(--muted); }
  .sched { display: flex; flex: none; color: var(--muted); }
  .sched.off { color: var(--faint); }
  /* A thread under the thread that started it, one step in from the threads above it. */
  .nested { padding-left: calc(var(--sp-2) * 2 + 16px); }
  /* A row with threads folded under it: the fold's chevron sits after the row, as in Amp's Space panel. */
  .fold { display: flex; align-items: center; }
  .kids { position: relative; flex: none; width: 24px; height: 24px; padding: 0; justify-content: center; color: var(--faint); }
  .kids .unread-dot { position: absolute; top: 2px; right: 2px; width: 5px; height: 5px; }
  .empty { padding: 0 var(--sp-2); height: 26px; display: flex; align-items: center; color: var(--faint); font-size: var(--text-s); }
  .toggle { margin-top: var(--sp-3); padding: 0 var(--sp-2); height: 24px; font-size: var(--text-s); font-weight: var(--weight-medium); gap: 6px; }
  .caret { display: flex; color: var(--faint); transition: transform 0.12s; }
  .caret.open { transform: rotate(90deg); }
  @media (max-width: 700px) {
    .space { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(0, 1fr); }
    .narrow-bar { display: flex; align-items: center; gap: var(--sp-2); padding-right: var(--sp-2); border-bottom: 1px solid var(--rule); }
    .navigation-toggle { flex: 1; display: flex; justify-content: space-between; }
    aside { display: none; max-height: 30vh; border-right: 0; border-bottom: 1px solid var(--rule); }
    .space.navigation-open aside { display: block; }
    section { grid-row: 3; }
  }
</style>
