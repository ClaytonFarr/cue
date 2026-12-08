<script lang="ts">
  import { DEMO_STATES, demoState, enterDemo } from '../lib/demo-states.ts';
  /**
   * Demo States (developer only): a small button in the top right opens the states grouped by area; picking one
   * reloads the page into it. While one is on, the button names it and offers Exit. The caller decides who sees it.
   */
  let { preview = false }: { preview?: boolean } = $props();
  const active = demoState();
  let open = $state(false);
  let toggle = $state<HTMLButtonElement>();
  let root = $state<HTMLElement>();
  function close() { open = false; toggle?.focus(); }
  const groups = [...new Set(DEMO_STATES.map(s => s.group))];
</script>

<div class="demo" bind:this={root}>
  {#if active}
    <span class="badge on">Demo State · {active.label} · Sample Data</span>
    <button bind:this={toggle} onclick={() => (open = !open)} aria-expanded={open} aria-controls="demo-states" aria-label="Change demo state">Change</button>
    <button onclick={() => enterDemo(null)}>Exit</button>
  {:else}
    {#if preview}<span class="badge" title="Developer preview with made-up data. No Amp account is connected.">Sample Data</span>{/if}
    <button bind:this={toggle} onclick={() => (open = !open)} aria-expanded={open} aria-controls="demo-states">Demo States</button>
  {/if}
  {#if open}
    <div class="panel" id="demo-states">
      <p class="note">Shows one state with sample data in this tab. Nothing is sent.</p>
      {#each groups as g}
        <h2>{g}</h2>
        <ul>{#each DEMO_STATES.filter(s => s.group === g) as s (s.id)}<li><button class="row" class:current={s.id === active?.id} onclick={() => enterDemo(s.id)}>{s.label}</button></li>{/each}</ul>
      {/each}
    </div>
  {/if}
</div>
<svelte:window onkeydown={e => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }} onpointerdown={e => { if (open && !root?.contains(e.target as Node)) open = false; }} />

<style>
  /* 4px inside the content card's top-right corner; the panel ends 8px above the card's bottom edge. Only the button
     and its panel take clicks, so the badge never blocks a view header's controls under it. */
  .demo { pointer-events: none; position: fixed; z-index: 70; top: var(--sp-3); right: var(--sp-3); display: flex; align-items: center; gap: var(--sp-1); font-size: var(--text-xs); }
  .demo > button, .panel { pointer-events: auto; }
  .demo > button { height: 20px; padding: 0 var(--sp-2); font-size: var(--text-xs); background: var(--bg-raised); }
  .badge { padding: 2px var(--sp-2); line-height: 14px; border: 1px solid var(--rule-strong); border-radius: var(--radius-s); background: var(--bg-raised); color: var(--muted); }
  .badge.on { border-color: var(--accent); color: var(--fg); }
  .panel { box-sizing: border-box; position: absolute; top: 24px; right: 0; width: 260px; max-height: calc(100vh - 52px); overflow: auto; padding: var(--sp-2) var(--sp-3) var(--sp-3); border: 1px solid var(--rule); border-radius: var(--radius-m); background: var(--bg-raised); box-shadow: var(--shadow-pop); }
  .note { margin: 0 0 var(--sp-1); color: var(--muted); font-size: var(--text-xs); }
  h2 { margin: var(--sp-3) 0 var(--sp-1); font-size: var(--text-xs); font-weight: var(--weight-medium); color: var(--muted); }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { width: 100%; height: 26px; padding: 0 var(--sp-2); justify-content: flex-start; border: 0; background: none; font-size: var(--text-s); }
  .row:hover { background: var(--hover); }
  .row.current { background: var(--selected); }
</style>
