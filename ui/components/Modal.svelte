<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /** A modal dialog with a title, a close button, and Escape and backdrop click to cancel. */
  let { title, onclose, children, width = 440 }: { title: string; onclose: () => void; children: Snippet; width?: number } = $props();
  let el: HTMLDialogElement | undefined = $state();
  $effect(() => {
    el?.showModal();
    return () => el?.close();
  });
</script>

<dialog bind:this={el} style:width="{width}px" oncancel={(e) => (e.preventDefault(), onclose())} onclick={(e) => e.target === el && onclose()}>
  <header>
    <h2>{title}</h2>
    <button class="icon" onclick={onclose} aria-label="Close"><Icon name="close" size={14} /></button>
  </header>
  {@render children()}
</dialog>

<style>
  dialog { max-width: calc(100vw - 32px); padding: var(--sp-5); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); color: var(--fg); box-shadow: var(--shadow-pop); }
  dialog::backdrop { background: var(--backdrop); }
  header { display: flex; align-items: center; justify-content: space-between; margin: -4px -8px var(--sp-3) 0; }
  h2 { font-size: var(--text-l); font-weight: var(--weight-medium); }
</style>
