<script lang="ts">
  import { onMount } from 'svelte';
  import { api, FAKE_PREVIEW } from '../lib/api.ts';
  import type { Character } from '../../server/discussions.ts';

  let provider = $state(''), error = $state(''), notice = $state('');
  let custom = $state(false), name = $state(''), style = $state('brief'), voice = $state('');
  let voices = $state<SpeechSynthesisVoice[]>([]), saving = $state(false);
  onMount(() => {
    if (FAKE_PREVIEW) return;
    void api<{ provider: string; character: Character }>('cue/character').then(result => {
      provider = result.provider;
      if (result.character) {
        custom = true;
        ({ name, style, voice = '' } = result.character);
      }
    }).catch(() => error = 'Could not load the discussion character.');
    const synth = window.speechSynthesis;
    const update = () => voices = synth?.getVoices().filter(v => v.localService && /^en(?:[-_]|$)/i.test(v.lang)) ?? [];
    update();
    synth?.addEventListener('voiceschanged', update);
    return () => synth?.removeEventListener('voiceschanged', update);
  });
  async function save() {
    saving = true;
    error = notice = '';
    try {
      provider = (await api('cue/character', custom ? { name, style, voice } : null)).provider;
      notice = 'Saved for the next discussion turn.';
    } catch (e: any) { error = e.message; }
    finally { saving = false; }
  }
</script>

{#if provider}
  <form class="item" onsubmit={e => { e.preventDefault(); void save(); }} oninput={() => notice = error = ''}>
    <div class="set"><label for="character">Discussion Character</label>
      <select id="character" bind:value={custom} disabled={saving}><option value={false}>Puck</option><option value={true}>Custom</option></select>
    </div>
    <p class="note">Agent: {provider}. Changing the character keeps the same agent and billing.</p>
    {#if custom}
      <div class="set"><label for="character-name">Name</label><input id="character-name" required maxlength="24" placeholder="One word" bind:value={name} disabled={saving} /></div>
      <div class="set"><label for="character-style">Speaking Style</label><select id="character-style" bind:value={style} disabled={saving}>
        <option value="brief">Brief</option><option value="warm">Warm</option><option value="analytical">Analytical</option>
      </select></div>
      <div class="set"><label for="character-voice">Local Voice</label><select id="character-voice" bind:value={voice} disabled={saving}>
        <option value="">Read Aloud Default</option>
        {#if voice && !voices.some(v => v.voiceURI === voice)}<option value={voice}>Unavailable on This Device</option>{/if}
        {#each voices as v}<option value={v.voiceURI}>{v.name}</option>{/each}
      </select></div>
    {/if}
    <div class="set"><span role="status" class="note">{notice}</span><button disabled={saving}>Save Character</button></div>
  </form>
{/if}
{#if error}<p role="alert">{error}</p>{/if}

<style>
  .set + .set, .note + .set { margin-top: var(--sp-2); }
  input { max-width: 12em; }
</style>
