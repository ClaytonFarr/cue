<script lang="ts">
  import { onMount } from 'svelte';
  import type { SpeechStatus } from '../../server/speech-install.ts';
  import { api, BROWSER_SPEECH, FAKE_PREVIEW } from '../lib/api.ts';

  const enabled = !BROWSER_SPEECH && !FAKE_PREVIEW;
  let status = $state<SpeechStatus>();
  let busy = $state(false);
  let error = $state('');
  const active = $derived(status?.state === 'running' || status?.state === 'cancelling');
  const size = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;

  async function refresh(action?: SpeechStatus['action'] | 'cancel') {
    if (busy) return;
    busy = true;
    try {
      status = await api<SpeechStatus>('voice/models', action ? { action } : undefined);
      error = '';
    } catch (e: any) { error = e.message; }
    finally { busy = false; }
  }
  onMount(() => {
    if (!enabled) return;
    void refresh();
    const timer = setInterval(() => { if (active) void refresh(); }, 500);
    return () => clearInterval(timer);
  });
</script>

{#if enabled}
  <section class="group">
    <h2>Speech Models</h2>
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
            {#if status.state !== 'ready'}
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
        <p class="note">Verify checks local files only. Install, update and repair reuse matching files and download up to {size(status.total)} from Hugging Face.</p>
      {/if}
    {:else if error}
      <button disabled={busy} onclick={() => refresh()}>Try Again</button>
    {:else}
      <span role="status">Checking setup…</span>
    {/if}
    {#if error || status?.error}<p class="note error" role="alert">{error || status?.error}</p>{/if}
  </section>
{/if}

<style>
  progress { width: 100%; accent-color: var(--accent); }
</style>
