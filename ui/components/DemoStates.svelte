<script lang="ts">
  import { DEMO_STATES, demoState, enterDemo } from '../lib/demo-states.ts';
  import { sampleOn, setSample } from '../lib/sample-data.ts';
  import Icon from './Icon.svelte';
  /**
   * Demo States (developer only): a small rail button above Settings opens the states grouped by area, in a panel
   * beside the rail; picking one reloads the page into it. The button carries a ring in the developer preview and a
   * filled dot while a state is on, and the panel then names the state with Exit. Screens without the rail (startup,
   * sign-in, connection) show the same button at the bottom left (`floating`). The caller decides who sees it.
   */
  let { preview = false, floating = false }: { preview?: boolean; floating?: boolean } = $props();
  const active = demoState();
  const sample = sampleOn();
  let open = $state(false);
  let toggle = $state<HTMLButtonElement>();
  let root = $state<HTMLElement>();
  /** Escape hides the tooltip until the pointer leaves the button, as on the rail's own items. */
  let hush = $state(false);
  function close() { open = false; hush = true; toggle?.focus(); }
  let panel = $state<HTMLElement>();
  // The list is taller than most windows: show the active state when the panel opens.
  $effect(() => { panel?.querySelector('.row.current')?.scrollIntoView({ block: 'nearest' }); });
  const groups = [...new Set(DEMO_STATES.map(s => s.group))];
  // The developer preview's data is made up: the button says so in its name and tooltip, and the panel says it first.
  const label = $derived(active ? `Demo State: ${active.label}${sample || preview ? ' · Sample Data' : ''}` : sample || preview ? 'Demo States · Sample Data' : 'Demo States');
</script>

<div class="demo" class:floating bind:this={root}>
  <button class="icon" class:hush bind:this={toggle} onpointerleave={() => (hush = false)} onclick={() => (open = !open)} aria-label={label} aria-expanded={open} aria-controls="demo-states">
    <Icon name="flask" size={20} />
    {#if active || preview || sample}<span class="mark" class:on={active || sample} aria-hidden="true"></span>{/if}
    {#if !open}<span class="tip" aria-hidden="true">{label}</span>{/if}
  </button>
  {#if open}
    <div class="panel" id="demo-states" bind:this={panel} role="dialog" aria-label="Demo States">
      {#if active}
        <div class="showing"><span>Showing <strong>{active.label}</strong></span><button onclick={() => enterDemo(null)}>Exit</button></div>
      {/if}
      <!-- The data source comes first: each state below applies on top of it. The developer preview has only made-up data. -->
      {#if !preview}<div class="source" role="group" aria-label="Data">
        <button aria-pressed={!sample} class:on={!sample} onclick={() => sample && setSample(false)}>Live Data</button>
        <button aria-pressed={sample} class:on={sample} onclick={() => !sample && setSample(true)}>Sample Data</button>
      </div>{/if}
      <p class="note">{preview ? 'Developer preview with made-up data. ' : sample ? 'Made-up work everywhere in this tab, until Live Data. ' : ''}A state shows one moment on top of this data. Nothing is sent.</p>
      {#each groups as g}
        <h2>{g}</h2>
        <ul>{#each DEMO_STATES.filter(s => s.group === g) as s (s.id)}<li><button class="row" class:current={s.id === active?.id} onclick={() => enterDemo(s.id)}>{s.label}</button></li>{/each}</ul>
      {/each}
    </div>
  {/if}
</div>
<svelte:window onkeydown={e => { if (open && e.key === 'Escape' && !document.querySelector('dialog[open]')) { e.preventDefault(); e.stopPropagation(); close(); } }} onpointerdown={e => { if (open && !root?.contains(e.target as Node)) open = false; }} />

<style>
  /* In the rail it matches the rail's items; on screens without the rail it sits at the bottom left. */
  .demo { position: relative; }
  .demo.floating { position: fixed; z-index: 70; left: var(--sp-2); bottom: var(--sp-2); }
  .icon { position: relative; width: 32px; height: 32px; color: var(--muted); }
  .icon:hover:not(:disabled), .icon[aria-expanded='true'] { background: color-mix(in srgb, var(--bg) 60%, transparent); color: var(--fg); }
  .mark { position: absolute; top: 5px; right: 5px; width: 6px; height: 6px; border-radius: 50%; background: var(--muted); box-shadow: 0 0 0 2px var(--bg-side); }
  .mark:not(.on) { background: none; box-shadow: inset 0 0 0 1.5px var(--muted), 0 0 0 2px var(--bg-side); }
  .mark.on { background: var(--accent); }
  .tip { display: none; position: absolute; left: 40px; top: 50%; transform: translateY(-50%); padding: var(--sp-1) var(--sp-2); border-radius: var(--radius-s); white-space: nowrap; background: var(--bg-raised); color: var(--fg); font-size: var(--text-s); line-height: 1.2; box-shadow: var(--shadow-pop); pointer-events: none; }
  .icon:hover .tip, .icon:focus-visible .tip { display: block; }
  .icon.hush .tip { display: none; }
  /* Beside the rail, inset like the content card from the window's bottom, and never taller than the window. */
  .panel { box-sizing: border-box; position: fixed; z-index: 70; left: var(--rail-w); bottom: var(--sp-2); width: 260px; max-height: calc(100vh - 2 * var(--sp-2)); overflow: auto; padding: var(--sp-2) var(--sp-3) var(--sp-3); border: 1px solid var(--rule); border-radius: var(--radius-m); background: var(--bg-raised); box-shadow: var(--shadow-pop); text-align: left; }
  /* Pinned to the panel's top, so Exit stays in view when the list scrolls to the active state. */
  .showing { position: sticky; top: calc(-1 * var(--sp-2)); z-index: 1; margin-top: calc(-1 * var(--sp-2)); padding: var(--sp-2) 0; background: var(--bg-raised); display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); margin-bottom: 0; font-size: var(--text-s); }
  .showing strong { font-weight: var(--weight-medium); }
  .showing button { height: 24px; padding: 0 var(--sp-2); font-size: var(--text-xs); }
  .source { display: flex; gap: 2px; margin: var(--sp-1) 0 var(--sp-2); padding: 2px; border-radius: var(--radius-s); background: var(--bg-subtle); }
  .source button { flex: 1; height: 26px; padding: 0; border: 0; background: none; color: var(--muted); font-size: var(--text-s); }
  .source button.on { background: var(--bg-raised); color: var(--fg); box-shadow: 0 0 0 1px var(--rule); }
  .note { margin: 0 0 var(--sp-1); color: var(--muted); font-size: var(--text-xs); }
  h2 { margin: var(--sp-3) 0 var(--sp-1); font-size: var(--text-xs); font-weight: var(--weight-medium); color: var(--muted); }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { width: 100%; height: 26px; padding: 0 var(--sp-2); justify-content: flex-start; border: 0; background: none; font-size: var(--text-s); }
  .row:hover { background: var(--hover); }
  .row.current { background: var(--selected); }
</style>
