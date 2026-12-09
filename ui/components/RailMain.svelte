<script lang="ts">
  import Icon from './Icon.svelte';
  import { boxName, type Box } from './RailSide.svelte';

  /** The rail's Boxes page (docs/build-plan.md, "Rail"): its boxes, then one box. Read only. */
  let {
    boxes,
    selected,
    onnewbox,
    onselect,
    error = null,
    onretry,
  }: {
    boxes: Box[] | null;
    selected: string | null;
    onnewbox: () => void;
    /** Picks a box by name, or null for all boxes. */
    onselect: (name: string | null) => void;
    error?: string | null;
    onretry: () => void;
  } = $props();

  const box = $derived(boxes?.find((b) => boxName(b) === selected) ?? null);
  const title = $derived(box ? boxName(box) : 'Boxes');
</script>

<section class="rail-main">
  <header><h1>{title}</h1></header>
  <div class="page"><div class="col">
    {#if error}
      <div class="notice"><span class="label" title={error}>Couldn't load boxes</span><button onclick={onretry}>Retry</button></div>
    {:else if !boxes}
      <p class="muted">Loading…</p>
    {:else if box}
      <button class="link" onclick={() => onselect(null)}>‹ All Boxes</button>
      <p class="muted">Apps, deploys and state show on Amp's Boxes page for now.</p>
      <a class="btn" href="https://ampcode.com/boxes" target="_blank" rel="noreferrer">Open in Amp<Icon name="external" size={14} /></a>
    {:else}
      {#if boxes.length}
        <ul class="boxes">{#each boxes as b, i (i)}<li><button class="row" onclick={() => onselect(boxName(b))}><span class="label">{boxName(b)}</span></button></li>{/each}</ul>
      {:else}<h2>No boxes</h2>{/if}
      <p class="muted">A box is an always-on Amp machine that hosts apps you deploy.</p>
      <button class="primary" onclick={onnewbox}><Icon name="plus" size={14} />New Box</button>
    {/if}
  </div></div>
</section>

<style>
  .rail-main { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header { display: flex; align-items: center; height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  h1 { margin: 0; font-size: var(--text-m); font-weight: var(--weight-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  h2 { margin: 0; font-size: var(--text-m); font-weight: var(--weight-medium); }
  .page { flex: 1; overflow-y: auto; padding: var(--sp-4) var(--sp-5) var(--sp-6); }
  .col { display: flex; flex-direction: column; align-items: flex-start; gap: var(--sp-3); max-width: var(--content-w); margin: 0 auto; }
  .btn { display: inline-flex; box-sizing: border-box; align-items: center; gap: 6px; height: var(--button-h); padding: 0 var(--button-px); font-size: var(--button-fs); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); background: var(--bg-raised); color: var(--fg); text-decoration: none; }
  .btn:hover { background: var(--hover); }
  .btn :global(.icon) { color: var(--muted); }
  p { margin: 0; font-size: var(--text-s); }
  .primary { display: inline-flex; align-items: center; gap: 6px; }
  .boxes { list-style: none; margin: 0; padding: 0; align-self: stretch; }
</style>
