<script lang="ts">
  import { api, store, FAKE_PREVIEW } from '../lib/api.ts';
  import { wire, type Attachment } from '../lib/files.ts';
  import type { MenuItem } from '../lib/actions.ts';
  import { call, inCall } from '../lib/voice.svelte.ts';
  import Composer from './Composer.svelte';
  import Icon from './Icon.svelte';
  import Menu from './Menu.svelte';
  import Modal from './Modal.svelte';
  import ModelPicker from './ModelPicker.svelte';

  /** New chat: no project unless one is chosen (Amp sets a chat's project only at start). */
  let { project = null, onclearproject, oncreated }: { project?: { id: string; name: string } | null; onclearproject: () => void; oncreated: (id: string) => void } = $props();

  const pendingCall = inCall() && call.target?.kind === 'new' ? call.target.newChat : null;
  let text = $state(store.get('compose:new') ?? '');
  let where = $state<'orb' | 'mac'>(pendingCall?.where === 'mac' ? 'mac' : 'orb');
  let dirs = $state<string[]>([]);
  let dir = $state(pendingCall?.dir ?? '');
  let addDir = $state('');
  let addingDir = $state(false);
  let model = $state<{ model: string; effort: string; fast: boolean } | null>(pendingCall?.model ? { model: pendingCall.model, effort: pendingCall.effort ?? '', fast: pendingCall.fast ?? false } : null);
  /** Why the chat does not start on Amp's pick, from the model picker. */
  let why = $state<string | null>(null);
  let files = $state<Attachment[]>([]);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let folderMenu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
  let addError = $state<string | null>(null);
  const voiceLocked = $derived(inCall() && call.target?.kind === 'new' && !call.thread);

  const home = (d: string) => d.replace(/^\/Users\/[^/]+/, '~');
  const base = (d: string) => d.split('/').filter(Boolean).at(-1) ?? d;
  function openFolders(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    folderMenu = {
      x: r.left,
      y: r.bottom + 4,
      items: [...dirs.map((d) => ({ label: home(d), run: () => (dir = d) })), { label: 'Add Folder…', run: () => (addingDir = true), separator: dirs.length > 0 }],
    };
  }

  $effect(() => store.set('compose:new', text));
  $effect(() => {
    if (where === 'mac') loadDirs();
  });

  async function loadDirs() {
    try {
      dirs = await api<string[]>('runner/dirs');
      if (!dirs.includes(dir)) dir = dirs[0] ?? '';
    } catch (e: any) {
      error = e.message;
    }
  }

  async function add() {
    addError = null;
    try {
      const r = await api<{ dir: string }>('runner/dirs', { dir: addDir.trim() });
      addDir = '';
      addingDir = false;
      await loadDirs();
      dir = r.dir;
    } catch (e: any) {
      addError = e.message;
    }
  }

  async function create() {
    if (!text.trim() || busy || (where === 'mac' && !dir)) return;
    busy = true;
    error = null;
    try {
      const r = await api<{ id: string }>('chats', {
        text: text.trim(),
        where,
        dir: where === 'mac' ? dir : undefined,
        project: where === 'orb' ? project?.id : undefined,
        model: model?.model || undefined,
        effort: model?.effort || undefined,
        fast: model?.fast || undefined,
        attachments: wire(files),
      });
      text = '';
      files = [];
      oncreated(r.id);
    } catch (e: any) {
      error = e.message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="new">
  <header><h1>New Chat</h1></header>
  <div class="center">
    {#if project}
      <p class="scope">
        <span>In project <strong>{project.name}</strong></span>
        <button class="link" disabled={voiceLocked} onclick={onclearproject}>No project</button>
      </p>
    {/if}
    <Composer bind:text bind:files tall autofocus attach={where === 'orb'} label={busy ? 'Starting…' : 'Start'} disabled={!text.trim() || busy || (where === 'mac' && !dir)} onsubmit={create}
      voiceTarget={{ kind: 'new', thread: null, title: 'New Chat', newChat: { where, dir: where === 'mac' ? dir : undefined, project: where === 'orb' ? project?.id : undefined, model: model?.model || undefined, effort: model?.effort || undefined, fast: model?.fast || undefined } }}
      callDisabled={where === 'mac' && !dir ? 'Choose a folder first' : busy ? 'Starting the chat' : ''} onvoicethread={oncreated}>
      {#snippet tools()}
        <fieldset class="call-options" disabled={voiceLocked} aria-label="Chat destination">
        {#if where === 'mac'}
          <button class="chip" class:unset={!dir} onclick={(e) => (dirs.length ? openFolders(e) : (addingDir = true))} aria-haspopup="menu" title={dir ? `${home(dir)}${project ? "\nOn the Mac, the folder's repository sets the project." : ''}` : 'Choose the folder this chat works in'}>
            <Icon name="folder" size={14} />{dir ? base(dir) : 'Choose Folder'}<Icon name="chevron" size={10} class="down" />
          </button>
        {/if}
        <ModelPicker fresh bind:value={model} bind:why />
        </fieldset>
      {/snippet}
      {#snippet extra()}
        <fieldset class="call-options" disabled={voiceLocked} aria-label="Execution location">
        <div class="seg" role="radiogroup" aria-label="Where it runs">
          <label class:on={where === 'orb'} title="Runs in an Amp cloud sandbox"><input type="radio" bind:group={where} value="orb" />Orb</label>
          <label class:on={where === 'mac'} title={FAKE_PREVIEW ? 'Mac runners are disabled in this preview' : 'Runs on this Mac, in a folder you pick'}><input type="radio" bind:group={where} value="mac" disabled={FAKE_PREVIEW} />My Mac</label>
        </div>
        </fieldset>
      {/snippet}
    </Composer>
    {#if why}<p class="why">{why}</p>{/if}
    {#if error}<p class="notice">{error}</p>{/if}
  </div>
</section>

{#if folderMenu}<Menu {...folderMenu} onclose={() => (folderMenu = null)} />{/if}
{#if addingDir}
  <Modal title="Add Folder" onclose={() => ((addingDir = false), (addError = null))}>
    <label class="field">
      <span>Path to a folder on this Mac</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input bind:value={addDir} autofocus placeholder="~/Documents/GitHub/project" onkeydown={(e) => e.key === 'Enter' && addDir.trim() && add()} />
    </label>
    {#if addError}<p class="notice">{addError}</p>{/if}
    <div class="dlg-actions">
      <button onclick={() => ((addingDir = false), (addError = null))}>Cancel</button>
      <button class="primary" onclick={add} disabled={!addDir.trim()}>Add Folder</button>
    </div>
  </Modal>
{/if}

<style>
  .call-options { display: contents; }
  .new { height: 100%; overflow-y: auto; }
  header { display: flex; align-items: center; height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; }
  header h1 { font-size: var(--text-m); font-weight: var(--weight-medium); margin: 0; }
  .center { max-width: var(--content-w); margin: 0 auto; padding: 18vh var(--sp-5) var(--sp-6); }
  .scope { display: flex; gap: var(--sp-3); align-items: baseline; margin: 0 0 var(--sp-3); color: var(--muted); }
  .scope strong { color: var(--fg); font-weight: var(--weight-medium); }
  .seg { display: inline-flex; padding: 2px; border-radius: var(--radius-s); background: var(--selected); margin-right: var(--sp-2); }
  .seg label { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--sp-3); border-radius: 4px; color: var(--fg); font-size: var(--text-s); cursor: pointer; }
  .seg label.on { background: var(--bg-raised); box-shadow: 0 0 0 1px var(--rule-strong); }
  .seg label:has(input:focus-visible) { outline: 2px solid var(--accent); }
  .seg input { position: absolute; opacity: 0; pointer-events: none; }
  .notice { margin-top: var(--sp-3); }
  .why { margin: var(--sp-2) var(--sp-2) 0; color: var(--muted); font-size: var(--text-s); }
  .chip { height: 28px; gap: 6px; padding: 0 var(--sp-2); border-color: transparent; background: none; color: var(--muted); font-size: var(--text-s); max-width: 240px; }
  .chip:hover:not(:disabled) { color: var(--fg); }
  .chip.unset { border: 1px dashed var(--rule-strong); }
  .chip :global(.down) { transform: rotate(90deg); opacity: 0.7; }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field span { color: var(--muted); font-size: var(--text-s); }
  .field input { width: 100%; }
  .dlg-actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-5); }
</style>
