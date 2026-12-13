<script lang="ts">
  import { onMount } from 'svelte';
  import type { SpeechStatus } from '../../server/speech-install.ts';
  import { api } from '../lib/api.ts';

  let { michaelAvailable = $bindable() }: { michaelAvailable?: boolean } = $props();
  let heading: HTMLHeadingElement;
  let status = $state<SpeechStatus>();
  let busy = $state(false);
  let polling = false;
  let request = 0;
  let error = $state('');
  const active = $derived(status?.state === 'running' || status?.state === 'cancelling');
  const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;

  async function refresh(action?: SpeechStatus['action'] | 'cancel') {
    if (busy || polling && !action) return;
    const id = ++request; // A user action supersedes an in-flight status poll.
    if (action || error) {
      // The activated button can disappear. Keep keyboard focus next to its replacement.
      heading.focus({ preventScroll: true });
      busy = true;
    } else polling = true;
    try {
      const next = await api<SpeechStatus>('voice/models', action ? { action } : undefined);
      if (id !== request) return;
      status = next;
      michaelAvailable = status.michaelAvailable;
      error = '';
    } catch {
      if (id !== request) return;
      // A lost reply doesn't mean the installer stopped. Read its state before offering another action.
      status = undefined;
      michaelAvailable = undefined;
      error = 'Could not confirm speech setup. Check status before trying again.';
    }
    finally { if (id === request) busy = polling = false; }
  }
  onMount(() => {
    void refresh();
    const progress = setInterval(() => { if (active) void refresh(); }, 500);
    const idle = setInterval(() => { if (!active && !error) void refresh(); }, 5000);
    return () => { clearInterval(progress); clearInterval(idle); };
  });
</script>

    <h3 tabindex="-1" bind:this={heading}>Speech Models</h3>
    {#if status}
      {#each status.models as model (model.model)}
        <div class="set">
          <span>{model.model.split('/').at(-1)}</span>
          <span class="value" title={model.revision}>Version {model.revision.slice(0, 8)} · {size(model.bytes)}</span>
        </div>
      {/each}
      <div class="set state">
        {#if active}
          <span role="status">{status.state === 'cancelling' ? 'Cancelling…' : status.phase === 'downloading' ? 'Downloading' : 'Checking'}
            {status.file ?? ''} · {Math.floor(100 * status.bytes / status.total)}%</span>
          <button disabled={busy || status.state === 'cancelling'} onclick={() => refresh('cancel')}>Cancel</button>
        {:else}
          <span role="status">{status.state === 'ready' ? 'Verified' : status.state === 'cancelled' ? 'Cancelled' : 'Not verified'}</span>
          <div class="controls">
            {#if status.state === 'unchecked'}
              <button disabled={busy} onclick={() => refresh('update')}>Install or Update</button>
            {/if}
            <button disabled={busy} onclick={() => refresh('verify')}>Verify</button>
            <button disabled={busy} onclick={() => refresh('repair')}>Repair</button>
          </div>
        {/if}
      </div>
      {#if active}
        <progress aria-label="Speech model setup" value={status.bytes} max={status.total}></progress>
      {:else}
        <p class="note">{status.state === 'cancelled' || status.state === 'error' ? 'Choose Repair to continue, or keep typing. ' : ''}Verify checks local files only. Install, update and repair reuse matching files and download up to {size(status.models.reduce((n, m) => n + m.bytes, 0))} from Hugging Face.</p>
      {/if}
    {:else if error}
      <button disabled={busy} onclick={() => refresh()}>Check Status</button>
    {:else}
      <span role="status">Checking setup…</span>
    {/if}
    {#if error || status?.error}<p class="note error" role="alert">{error || status?.error}</p>{/if}

<style>
  .controls { flex-wrap: wrap; }
  progress { width: 100%; accent-color: var(--accent); }
</style>
