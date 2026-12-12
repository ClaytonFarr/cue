<script lang="ts">
  import { onMount } from 'svelte';
  import type { CuePreferences } from '../../server/cue-preferences.ts';
  import { api, FAKE_PREVIEW } from '../lib/api.ts';
  import { pretending } from '../lib/demo-states.ts';
  import { sampleOn } from '../lib/sample-data.ts';

  const labels = { agent: 'Conversation', ask: 'Ask Writing', answer: 'Answer Matching', evidence: 'Evidence', priority: 'Priority Drafts', speech: 'Speech Shortening' };
  let prefs = $state<CuePreferences>(), draft = $state(''), busy = $state(false), status = $state('');
  onMount(async () => {
    if (FAKE_PREVIEW || pretending() || sampleOn()) return;
    try {
      prefs = await api<CuePreferences>('cue/preferences');
      draft = prefs.instructions;
    } catch { status = 'Cue agent settings are unavailable.'; }
  });
  async function save(patch: { instructions: string | null } | { role: string; model: string | null }) {
    if (!prefs || busy) return;
    busy = true;
    try {
      prefs = await api<CuePreferences>('cue/preferences', { generation: prefs.generation, revision: prefs.revision, ...patch });
      if ('instructions' in patch) draft = prefs.instructions;
      status = 'Saved on this device.';
    } catch { status = 'Could not save. Reopen Settings to check for changes.'; }
    finally { busy = false; }
  }
</script>

{#if prefs}
  <details class="agent-settings">
    <summary>Cue Agent Instructions</summary>
    <p>Puck handles discussion and can use its own tools. These instructions stay on this device until a qualified Cue agent is available. They do not change Puck.</p>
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
{/if}
{#if status}<p role="status">{status}</p>{/if}

<style>
  summary { cursor:pointer }
  p { margin:8px 0; font-size:14px; line-height:1.45 }
  textarea { display:block; width:100%; padding:8px; margin:8px 0; font:inherit; line-height:1.45; color:inherit; background:transparent; border:1px solid currentColor; resize:vertical }
  label { display:block; margin-top:10px }
</style>
