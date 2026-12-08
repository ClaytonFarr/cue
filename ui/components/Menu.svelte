<script lang="ts">
  import type { MenuItem } from '../lib/actions.ts';

  /** A small context menu at a point; closes on choice, outside click or Escape. Arrow keys move between items. */
  let { x, y, items, onclose }: { x: number; y: number; items: MenuItem[]; onclose: () => void } = $props();
  let el: HTMLElement | undefined = $state();
  let size = $state({ w: 200, h: 240 });

  $effect(() => {
    if (el) size = { w: el.offsetWidth, h: el.offsetHeight };
    el?.querySelector('button')?.focus();
    const down = (e: MouseEvent) => !el?.contains(e.target as Node) && onclose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onclose();
    setTimeout(() => window.addEventListener('mousedown', down));
    window.addEventListener('keydown', key);
    return () => (window.removeEventListener('mousedown', down), window.removeEventListener('keydown', key));
  });
  function arrows(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const list = [...(el?.querySelectorAll('button') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
  }
  const left = $derived(Math.max(8, Math.min(x, window.innerWidth - size.w - 8)));
  const top = $derived(Math.max(8, Math.min(y, window.innerHeight - size.h - 8)));
</script>

<div class="menu" role="menu" tabindex="-1" bind:this={el} style:left="{left}px" style:top="{top}px" onkeydown={arrows}>
  {#each items as it}
    {#if it.separator}<hr />{/if}
    <button role="menuitem" class:destructive={it.danger} class:hinted={it.hint} onclick={() => (onclose(), it.run())}>{it.label}{#if it.hint}<span class="hint">{it.hint}</span>{/if}</button>
  {/each}
</div>

<style>
  .menu { position: fixed; z-index: 50; min-width: 188px; padding: var(--sp-1); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  .menu:focus { outline: none; }
  button { display: flex; justify-content: flex-start; width: 100%; height: 28px; border: 0; background: none; padding: 0 var(--sp-2); border-radius: 4px; }
  button:hover:not(:disabled), button:focus-visible { background: var(--hover); outline: none; }
  .destructive { color: var(--danger); }
  .hinted { flex-direction: column; align-items: flex-start; height: auto; padding-top: var(--sp-1); padding-bottom: var(--sp-1); max-width: 280px; text-align: left; }
  .hint { color: var(--muted); font-size: var(--text-xs); line-height: 1.35; white-space: normal; }
  hr { border: 0; border-top: 1px solid var(--rule-strong); margin: var(--sp-1) var(--sp-1); }
</style>
