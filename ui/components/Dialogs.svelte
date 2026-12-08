<script lang="ts">
  import { dialogs } from '../lib/dialog.svelte.ts';
  import Icon from './Icon.svelte';

  let el: HTMLDialogElement | undefined = $state();
  $effect(() => {
    if (dialogs.ask && el && !el.open) el.showModal();
    if (!dialogs.ask && el?.open) el.close();
  });
  function done(ok: boolean) {
    dialogs.ask?.resolve(ok);
    dialogs.ask = null;
  }
</script>

<dialog bind:this={el} oncancel={(e) => (e.preventDefault(), done(false))} onclick={(e) => e.target === el && done(false)}>
  {#if dialogs.ask}
    <h2>{dialogs.ask.title}</h2>
    <p>{dialogs.ask.body}</p>
    <div class="actions">
      <!-- svelte-ignore a11y_autofocus -->
      <button autofocus={dialogs.ask.danger} onclick={() => done(false)}>Cancel</button>
      <!-- svelte-ignore a11y_autofocus -->
      <button class={dialogs.ask.danger ? 'danger' : 'primary'} autofocus={!dialogs.ask.danger} onclick={() => done(true)}>{dialogs.ask.action}</button>
    </div>
  {/if}
</dialog>

{#if dialogs.toast}
  <div class="toast" role="alert">
    <Icon name="alert" />
    <span>{dialogs.toast}</span>
    <button class="icon" onclick={() => (dialogs.toast = null)} aria-label="Dismiss"><Icon name="close" size={14} /></button>
  </div>
{/if}

<style>
  dialog { width: 420px; max-width: calc(100vw - 32px); padding: var(--sp-5); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); color: var(--fg); box-shadow: var(--shadow-pop); }
  dialog::backdrop { background: var(--backdrop); }
  h2 { font-size: var(--text-l); font-weight: var(--weight-medium); margin-bottom: var(--sp-2); }
  p { margin: 0 0 var(--sp-5); color: var(--muted); overflow-wrap: anywhere; }
  .actions { display: flex; justify-content: flex-end; gap: var(--sp-2); }
  .toast { position: fixed; z-index: 60; bottom: var(--sp-4); left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: var(--sp-2); max-width: 520px; padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3); border: 1px solid var(--rule); border-radius: var(--radius-m); background: var(--bg-raised); color: var(--danger); box-shadow: var(--shadow-pop); }
  .toast span { color: var(--fg); }
</style>
