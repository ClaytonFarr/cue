<script lang="ts">
  import { onMount } from 'svelte';
  import type { CuePreferences } from '../../server/cue-preferences.ts';
  import type { Connection } from '../../server/chatgpt.ts';
  import { api, FAKE_PREVIEW } from '../lib/api.ts';
  import { pretending } from '../lib/demo-states.ts';
  import { sampleOn } from '../lib/sample-data.ts';

  let { setup = false }: { setup?: boolean } = $props();
  const labels = { agent: 'Conversation', ask: 'Ask Writing', answer: 'Answer Matching', evidence: 'Evidence', priority: 'Priority Drafts', speech: 'Speech Shortening' };
  let prefs = $state<CuePreferences>(), draft = $state(''), busy = $state(false), status = $state('');
  let custom = $state(false), character = $state('');
  let connection = $state<Connection | null>(null);
  onMount(async () => {
    if (FAKE_PREVIEW || pretending() || sampleOn()) return;
    if (setup) return refresh();
    try {
      prefs = await api<CuePreferences>('cue/preferences');
      draft = prefs.instructions;
      custom = prefs.character != null;
      character = prefs.character ?? '';
    } catch { status = 'Cue agent settings are unavailable.'; }
  });
  async function refresh() {
    busy = true;
    try {
      connection = (await api<{connection: Connection | null}>('cue/chatgpt')).connection;
      status = '';
    } catch { status = 'Could not check optional connections.'; }
    finally { busy = false; }
  }
  // No verified personal subscription or qualified direct route in this build. Keep recovery available.
  async function disconnect() {
    if (!connection || busy) return;
    busy = true;
    try {
      connection = await api<Connection>('cue/chatgpt', { action: 'disconnect', version: connection.version });
      status = '';
    } catch { status = 'Could not confirm sign-out. Check the connection before trying again.'; }
    finally { busy = false; }
  }
  async function save(patch: { instructions: string | null } | { character: string | null } | { role: string; model: string | null }) {
    if (!prefs || busy) return;
    busy = true;
    try {
      prefs = await api<CuePreferences>('cue/preferences', { generation: prefs.generation, revision: prefs.revision, ...patch });
      if ('instructions' in patch) draft = prefs.instructions;
      if ('character' in patch) character = prefs.character ?? '';
      status = 'character' in patch ? 'Character saved on this device.' : 'Saved on this device.';
    } catch { status = 'Could not save. Reopen Settings to check for changes.'; }
    finally { busy = false; }
  }
</script>

{#if setup}
  {#if status || connection?.busy}
    <div class="item set"><span role="status">{status || 'Connection change in progress.'}</span><button disabled={busy} onclick={refresh}>Check Status</button></div>
  {:else if connection?.paused === 'revocation'}
    <p role="alert">Cue could not confirm sign-out with OpenAI. Disconnect Cue in ChatGPT Settings.</p>
  {:else if connection?.connected}
    <div class="item set">
      <span>ChatGPT · Direct use unavailable</span>
      <button disabled={busy} onclick={disconnect}>Disconnect ChatGPT</button>
    </div>
    <p class="note"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">ChatGPT Usage and Limits</a></p>
  {/if}
{:else if prefs}
  <div class="item">
    <div class="set">
      <label for="cue-character">Cue Agent Character</label>
      <select id="cue-character" disabled={busy} bind:value={custom} onchange={() => status = ''}>
        <option value={false}>Puck as selected in Amp</option>
        <option value={true}>Custom</option>
      </select>
    </div>
    <p class="note">Character sets the tone, not the speaking voice. Instructions take priority.</p>
    {#if custom}
      <textarea aria-label="Custom character" placeholder="Describe the character, e.g. a warm, dry-witted editor." maxlength="4000" rows="3" disabled={busy} bind:value={character} oninput={() => status = ''}></textarea>
    {/if}
    {#if custom || prefs.character}
      {#if !custom}<p class="note">Saving will remove your custom character.</p>{/if}
      <button disabled={busy || (custom && (!character.trim() || character === prefs.character))} onclick={() => save({ character: custom ? character : null })}>Save Character</button>
    {/if}
  </div>
  <details class="item agent-settings">
    <summary>Cue Agent Instructions</summary>
    <textarea aria-label="Cue agent instructions" maxlength="4000" rows="7" disabled={busy} bind:value={draft} oninput={() => status = ''}></textarea>
    <button class="btn" disabled={busy || !draft.trim() || draft === prefs.instructions} onclick={() => save({ instructions: draft })}>Save Instructions</button>
    <button class="btn" disabled={busy || draft === prefs.defaults} onclick={() => { if (prefs) draft = prefs.defaults; status = 'Default loaded. Save Instructions to apply.'; }}>Restore Default</button>
    {#each prefs.models as m}
      {#if m.options.length || m.choice}
        <label>{labels[m.role]} <select disabled={busy} value={m.choice ?? ''} onchange={e => save({ role: m.role, model: e.currentTarget.value || null })}>
          <option value="">{m.options.length ? `Recommended: ${m.options[0]}` : 'Unavailable'}</option>
          {#if m.choice && !m.selected}<option value={m.choice} disabled>Previous choice unavailable</option>{/if}
          {#each m.options as model}<option value={model}>{model}</option>{/each}
        </select></label>
      {/if}
    {/each}
  </details>
  <p class="note">Puck handles discussion and can use its own tools. Custom character and instructions stay on this device until a qualified Cue agent is available. They do not change Puck.</p>
{/if}
{#if !setup && status}<p role="status">{status}</p>{/if}

<style>
  summary { cursor:pointer }
  p { margin:8px 0; font-size:14px; line-height:1.45 }
  textarea { display:block; width:100%; padding:8px; margin:8px 0; font:inherit; line-height:1.45; color:inherit; background:transparent; border:1px solid currentColor; resize:vertical }
  details label { display:block; margin-top:10px }
</style>
