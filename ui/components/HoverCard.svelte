<script lang="ts" module>
  import type { IconName } from './Icon.svelte';
  /** One line of a hover card: an icon (or the Space diamond) and text. */
  export type CardLine = { icon: IconName | 'space'; text: string };
  export type Card = { x: number; y: number; title: string; meta?: string; lines: CardLine[] };
</script>

<script lang="ts">
  import Icon from './Icon.svelte';

  /** A small card beside a sidebar row, as in Codex: the title, then where the item lives and its details. */
  let { card }: { card: Card } = $props();
</script>

<div class="card" role="tooltip" style:left="{card.x}px" style:top="{card.y}px">
  <div class="head"><span class="title">{card.title}</span>{#if card.meta}<span class="meta">{card.meta}</span>{/if}</div>
  {#each card.lines as l}
    <div class="line">
      <span class="ic">{#if l.icon === 'space'}<span class="diamond"></span>{:else}<Icon name={l.icon} />{/if}</span>
      <span class="text">{l.text}</span>
    </div>
  {/each}
</div>

<style>
  .card { position: fixed; z-index: 30; width: max-content; min-width: 200px; max-width: 320px; padding: var(--sp-2) var(--sp-3); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); box-shadow: var(--shadow-pop); pointer-events: none; animation: in 0.12s ease-out; }
  @keyframes in { from { opacity: 0; transform: translateX(-4px); } }
  .head { display: flex; align-items: baseline; gap: var(--sp-3); }
  .title { flex: 1; font-weight: var(--weight-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { color: var(--faint); font-size: var(--text-xs); font-variant-numeric: tabular-nums; }
  .line { display: flex; align-items: center; gap: var(--sp-2); margin-top: 4px; color: var(--muted); }
  .ic { display: flex; flex: none; justify-content: center; width: 16px; color: var(--faint); }
  .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
