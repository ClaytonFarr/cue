<script lang="ts">
  import { onMount } from 'svelte';
  import type { CuePreferences } from '../../server/cue-preferences.ts';
  import type { Connection } from '../../server/chatgpt.ts';
  import { api, FAKE_PREVIEW } from '../lib/api.ts';
  import { pretending } from '../lib/demo-states.ts';
  import { sampleOn } from '../lib/sample-data.ts';

  const labels = { agent: 'Conversation', ask: 'Ask Writing', answer: 'Answer Matching', evidence: 'Evidence', priority: 'Priority Drafts', speech: 'Speech Shortening' };
  let prefs = $state<CuePreferences>(), draft = $state(''), busy = $state(false), status = $state('');
  let connection = $state<Connection | null>(null);
  onMount(async () => {
    if (FAKE_PREVIEW || pretending() || sampleOn()) return;
    try {
      prefs = await api<CuePreferences>('cue/preferences');
      draft = prefs.instructions;
    } catch { status = 'Cue agent settings are unavailable.'; }
    if (prefs) await refresh();
  });
  async function refresh() {
    try { connection = (await api<{connection: Connection | null}>('cue/chatgpt')).connection; }
    catch { status = 'Could not check ChatGPT access.'; }
  }
  async function change(action: 'connect' | 'disconnect' | 'allow' | 'deny') {
    if (!connection || busy) return;
    busy = true;
    status = action === 'connect' ? 'Finish sign-in in your browser.' : '';
    try {
      connection = await api<Connection>('cue/chatgpt', { action, version: connection.version });
      status = '';
    } catch { status = 'Could not confirm the change. Reopen Settings to check the connection.'; }
    finally { busy = false; }
  }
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
  {#if connection}
    <details class="chatgpt">
      <summary>ChatGPT · {connection.connected ? connection.paused || !connection.personal ? 'Inactive' : 'Connected' : 'Optional'}</summary>
      {#if connection.paused === 'revocation'}<p role="alert">Cue could not confirm sign-out with OpenAI. Disconnect Cue in ChatGPT Settings.</p>
      {:else if connection.paused === 'limit'}<p>Direct use paused. Check your ChatGPT usage limit.</p>
      {:else if connection.paused}<p>Direct use stopped. Disconnect before signing in again.</p>{/if}
      {#if connection.busy}
        <p>Connection change in progress.</p><button class="btn" onclick={refresh}>Check Status</button>
      {:else if !connection.connected}
        <p>Amp works on its own. This build cannot use ChatGPT for your work. Signing in only saves access on this Mac.</p>
        <button class="btn" disabled={busy || connection.busy} onclick={() => change('connect')}>Sign In with ChatGPT</button>
      {:else}
        {#if !connection.personal}<p>Signed in. Cue cannot verify a personal workspace. No work goes to ChatGPT.</p>
        {:else if !connection.paused}
          <p>Discussion can share your question and relevant work with OpenAI. Background checks can also share reports and your replies. Both count toward your plan and may use credits. Teammate activity cannot start direct checks.</p>
          <label><input type="checkbox" checked={connection.background} disabled={busy || connection.busy} onchange={() => change(connection?.background ? 'deny' : 'allow')} /> Allow Background Checks</label>
        {/if}
        <button class="btn" disabled={busy || connection.busy} onclick={() => change('disconnect')}>Disconnect ChatGPT</button>
      {/if}
      <p><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">ChatGPT Usage and Limits</a></p>
    </details>
  {/if}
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
