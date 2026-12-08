<script lang="ts">
  import { api } from '../lib/api.ts';
  import Modal from './Modal.svelte';

  /** New Space with no project (the sidebar's Spaces group). Opens the Space once Amp makes it. */
  let { onclose, oncreated }: { onclose: () => void; oncreated: (id: string) => void } = $props();

  let name = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function create() {
    if (!name.trim() || busy) return;
    busy = true;
    error = null;
    try {
      const s = await api<{ threadID: string }>('spaces', { name: name.trim() });
      oncreated(s.threadID);
      onclose();
    } catch (e: any) {
      error = e.message;
    } finally {
      busy = false;
    }
  }
</script>

<Modal title="New Space" {onclose}>
  <label class="field">
    <span>Name</span>
    <input bind:value={name} {@attach (el) => void requestAnimationFrame(() => el.focus())} placeholder="Weekend planning" onkeydown={(e) => e.key === 'Enter' && create()} />
  </label>
  {#if error}<p class="notice">{error}</p>{/if}
  <div class="actions">
    <button onclick={onclose}>Cancel</button>
    <button class="primary" onclick={create} disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create Space'}</button>
  </div>
</Modal>

<style>
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field span { color: var(--muted); font-size: var(--text-s); }
  .field input { width: 100%; }
  .notice { margin-top: var(--sp-2); }
  .actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-5); }
</style>
