<script lang="ts" module>
  /** An automation from Amp's `listAutomations`, as `/api/automations` returns it. Read only. */
  export type Automation = {
    id: string; title: string; schedule: string | null; enabled: boolean; disabledReason: string | null;
    nextRunAt: string | null; lastRunAt: string | null; lastRunError: string | null; threadId: string | null; threadTitle: string | null;
  };
  /** A box from `amp boxes list`, reduced by the server to known fields (no box exists yet to read its full shape). */
  export type Box = { id: string | null; name: string | null; namespace: string | null };
  export const boxName = (b: Box) => (b.namespace && b.name ? `${b.namespace}/${b.name}` : (b.name ?? b.id ?? 'Box'));
  /** Active first by next run (none last), then Paused and Ended. */
  export const activeOf = (list: Automation[]) => list.filter((a) => a.enabled).sort((a, b) => (a.nextRunAt ?? '9').localeCompare(b.nextRunAt ?? '9'));
  /** Paused by the user, or a one-time schedule that has run. */
  export const stateLabel = (a: Automation) => (a.enabled ? null : a.disabledReason === 'schedule-exhausted' ? 'Ended' : 'Paused');
</script>

<script lang="ts">
  import Icon from './Icon.svelte';

  /** The sidebar for the rail's Scheduled and Boxes items (docs/build-plan.md, "Rail"). */
  let {
    kind,
    automations,
    boxes,
    error = null,
    selected,
    onselect,
    onretry,
    onhide,
    docked = true,
  }: {
    kind: 'scheduled' | 'boxes';
    automations: Automation[] | null;
    boxes: Box[] | null;
    error?: string | null;
    selected: string | null;
    onselect: (id: string | null) => void;
    onretry: () => void;
    onhide: () => void;
    /** False in the flyout: the button then docks the sidebar. */
    docked?: boolean;
  } = $props();

  const active = $derived(activeOf(automations ?? []));
  const paused = $derived((automations ?? []).filter((a) => !a.enabled));
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short' }) : '');
  const loaded = $derived(kind === 'scheduled' ? automations : boxes);
</script>

{#snippet auto(a: Automation)}
  <li>
    <button class="row two" class:off={!a.enabled} class:selected={a.id === selected} onclick={() => onselect(a.id)}>
      <span class="lines"><span>{a.title}</span><span class="sub">{a.schedule ?? ''}</span></span>
      <span class="meta">{stateLabel(a) ?? day(a.nextRunAt)}</span>
    </button>
  </li>
{/snippet}

<nav class="side" aria-label={kind === 'scheduled' ? 'Scheduled' : 'Boxes'}>
  <div class="top">
    <h2>{kind === 'scheduled' ? 'Scheduled' : 'Boxes'}</h2>
    <button class="icon small" onclick={onhide} aria-label={docked ? 'Hide sidebar' : 'Show sidebar'} title="{docked ? 'Hide' : 'Show'} sidebar (⌘B)"><Icon name="sidebar" size={14} /></button>
  </div>
  <div class="scroll">
    {#if error}
      <div class="notice"><span class="label" title={error}>Couldn't load {kind === 'scheduled' ? 'automations' : 'boxes'}</span><button onclick={onretry}>Retry</button></div>
    {:else if !loaded}
      <p class="none">Loading…</p>
    {:else if kind === 'scheduled'}
      <p class="ghead">Active</p>
      <ul>{#each active as a (a.id)}{@render auto(a)}{:else}<li class="none">None</li>{/each}</ul>
      <p class="ghead">Paused</p>
      <ul>{#each paused as a (a.id)}{@render auto(a)}{:else}<li class="none">None</li>{/each}</ul>
    {:else}
      <ul><li><button class="row" class:selected={!selected} onclick={() => onselect(null)}><span class="label">Overview</span></button></li></ul>
      <p class="ghead">Personal</p>
      <ul>{#each boxes ?? [] as b, i (i)}<li><button class="row" class:selected={selected === boxName(b)} onclick={() => onselect(boxName(b))}><span class="label">{boxName(b)}</span></button></li>{:else}<li class="none">None</li>{/each}</ul>
    {/if}
  </div>
</nav>

<style>
  .side { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .top { display: flex; align-items: center; justify-content: space-between; height: var(--row-h); padding: 0 var(--sp-2); margin: var(--sp-3) var(--sp-2) 0; }
  h2 { margin: 0; font-size: var(--text-m); font-weight: var(--weight-medium); }
  .icon.small { width: 22px; height: 22px; border-radius: 4px; color: var(--muted); }
  .icon.small:hover { background: var(--hover); color: var(--fg); }
  .scroll { flex: 1; overflow-y: auto; padding: var(--sp-1) var(--sp-2) var(--sp-4); }
  .scroll > .notice { margin-top: var(--sp-2); }
  .scroll > .notice .label { flex: 1; }
  ul { list-style: none; margin: 0; padding: 0; }
  .ghead { display: flex; align-items: center; height: var(--row-h); margin: 20px 0 0; padding: 0 var(--sp-2); color: var(--muted); font-size: var(--text-m); font-weight: var(--weight-medium); }
  .none { display: flex; align-items: center; height: var(--row-h); margin: 0; padding: 0 var(--sp-2); color: var(--faint); }
  /* Two lines: the automation's title, then its schedule. */
  .row.two { height: auto; padding-top: 5px; padding-bottom: 5px; align-items: flex-start; }
  .lines { flex: 1; min-width: 0; display: grid; }
  .lines > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sub { font-size: var(--text-s); color: var(--muted); }
  .off .lines > span:first-child { color: var(--muted); }
  .meta { padding-top: 2px; }
</style>
