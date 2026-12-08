<script lang="ts">
  import { api } from '../lib/api.ts';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';

  /** New Project, modeled on Amp's: start from scratch (an Amp-hosted repository) or use an existing repository. */
  let { onclose, oncreated }: { onclose: () => void; oncreated: () => void } = $props();

  let mode = $state<'scratch' | 'existing' | null>(null);
  let text = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  // The server maps a value with "/" or ":" to an existing repository, and a bare name to a new Amp-hosted one.
  const valid = $derived(mode === 'scratch' ? /^[\w.-]+$/.test(text.trim()) : /[/:]/.test(text.trim()));

  async function create() {
    if (!valid || busy) return;
    busy = true;
    error = null;
    try {
      await api('projects', { source: text.trim() });
      oncreated();
      onclose();
    } catch (e: any) {
      error = e.message;
    } finally {
      busy = false;
    }
  }
</script>

<Modal title="New Project" {onclose}>
  {#if !mode}
    <div class="choices">
      <!-- svelte-ignore a11y_autofocus -->
      <button class="choice" autofocus onclick={() => (mode = 'scratch')}>
        <Icon name="folder-plus" size={20} />
        <span class="text"><span class="name">Start From Scratch</span><span class="sub">A blank repository managed by Amp</span></span>
        <Icon name="chevron" size={14} />
      </button>
      <button class="choice" onclick={() => (mode = 'existing')}>
        <Icon name="folder" size={20} />
        <span class="text"><span class="name">Use an Existing Repository</span><span class="sub">Connect code from GitHub or another remote</span></span>
        <Icon name="chevron" size={14} />
      </button>
    </div>
    <div class="actions"><button onclick={onclose}>Cancel</button></div>
  {:else}
    <label class="field">
      <span>{mode === 'scratch' ? 'Project name' : 'Repository'}</span>
      <input bind:value={text} {@attach (el) => void requestAnimationFrame(() => el.focus())} placeholder={mode === 'scratch' ? 'my-project' : 'owner/repo or https://github.com/owner/repo'} onkeydown={(e) => e.key === 'Enter' && create()} />
    </label>
    {#if text.trim() && !valid}<p class="hint">{mode === 'scratch' ? 'Use letters, numbers, dots, dashes or underscores.' : 'Give owner/repo or a full URL.'}</p>{/if}
    {#if error}<p class="notice">{error}</p>{/if}
    <div class="actions">
      <button class="ghost back" onclick={() => ((mode = null), (text = ''), (error = null))}>Back</button>
      <span class="grow"></span>
      <button onclick={onclose}>Cancel</button>
      <button class="primary" onclick={create} disabled={!valid || busy}>{busy ? 'Creating…' : 'Create Project'}</button>
    </div>
  {/if}
</Modal>

<style>
  .choices { display: flex; flex-direction: column; gap: var(--sp-2); }
  .choice:focus-visible { outline-offset: 0; border-color: var(--accent); }
  .choice { height: auto; justify-content: flex-start; gap: var(--sp-3); padding: var(--sp-3) var(--sp-4); border-radius: var(--radius-m); text-align: left; }
  .choice :global(.icon) { color: var(--muted); }
  .text { flex: 1; display: flex; flex-direction: column; white-space: normal; }
  .name { font-weight: var(--weight-medium); }
  .sub { color: var(--muted); font-size: var(--text-s); }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field span { color: var(--muted); font-size: var(--text-s); }
  .field input { width: 100%; }
  .hint { margin: var(--sp-2) 0 0; color: var(--muted); font-size: var(--text-s); }
  .notice { margin-top: var(--sp-2); }
  .actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-5); }
  .grow { flex: 1; }
  .back { padding: 0 var(--sp-2); margin-left: calc(-1 * var(--sp-2)); }
</style>
