<script lang="ts">
  import Icon from './Icon.svelte';
  import { boxName, stateLabel, type Automation, type Box } from './RailSide.svelte';

  /** The main pane for the rail's Scheduled and Boxes items (docs/build-plan.md, "Rail"). Read only: changes stay in chat. */
  let {
    kind,
    automations,
    boxes,
    selected,
    onopenthread,
    onnewbox,
  }: {
    kind: 'scheduled' | 'boxes';
    automations: Automation[] | null;
    boxes: Box[] | null;
    selected: string | null;
    onopenthread: (id: string) => void;
    onnewbox: () => void;
  } = $props();

  const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-';
  /** App picks the shown automation, so the list marks the same row. */
  const auto = $derived(automations?.find((a) => a.id === selected) ?? null);
  const box = $derived(boxes?.find((b) => boxName(b) === selected) ?? null);
  const title = $derived(kind === 'scheduled' ? (auto?.title ?? 'Scheduled') : box ? boxName(box) : 'Overview');
</script>

<section class="rail-main">
  <header><h1>{title}</h1></header>
  <div class="page"><div class="col">
    {#if kind === 'scheduled'}
      {#if !automations}
        <p class="muted">Loading…</p>
      {:else if !auto}
        <h2>No automations</h2>
        <p class="muted">Ask in any chat to run something on a schedule.</p>
      {:else}
        <dl>
          <dt>Runs</dt><dd>{auto.schedule ?? '-'}</dd>
          <dt>State</dt><dd>{stateLabel(auto) ?? 'Active'}</dd>
          <dt>Next run</dt><dd>{auto.enabled ? when(auto.nextRunAt) : '-'}</dd>
          <dt>Last run</dt><dd>{when(auto.lastRunAt)}{#if auto.lastRunError}<span class="err"> - {auto.lastRunError}</span>{/if}</dd>
          <dt>Runs in</dt><dd>{auto.threadTitle ?? auto.threadId ?? '-'}</dd>
        </dl>
        {#if auto.threadId}<button onclick={() => onopenthread(auto.threadId!)}>Open Thread</button>{/if}
        <p class="muted">To change or pause it, ask in that thread or in any chat.</p>
      {/if}
    {:else if !boxes}
      <p class="muted">Loading…</p>
    {:else if box}
      <p class="muted">Apps, deploys and state show on Amp's Boxes page for now.</p>
      <a class="btn" href="https://ampcode.com/boxes" target="_blank" rel="noreferrer">Open in Amp<Icon name="external" size={14} /></a>
    {:else}
      <h2>{boxes.length ? `${boxes.length} box${boxes.length === 1 ? '' : 'es'}` : 'No boxes'}</h2>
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
  .btn { display: inline-flex; align-items: center; gap: 6px; height: var(--control-h); padding: 0 var(--sp-3); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); background: var(--bg-raised); color: var(--fg); text-decoration: none; }
  .btn:hover { background: var(--hover); }
  .btn :global(.icon) { color: var(--muted); }
  p { margin: 0; font-size: var(--text-s); }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 4px var(--sp-4); margin: 0; font-size: var(--text-s); }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .primary { display: inline-flex; align-items: center; gap: 6px; }
</style>
