<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { browserSpeechPack, checkBrowserSpeech, installBrowserSpeech, browserDictation, browserSpeech, speechChoice,
    neuralSpeech, loadNeuralSpeech, useSystemSpeech, speak, stopSpeech, VOICE_SAMPLE } from '../lib/browser-speech.svelte.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { call, endCall, inCall, loadDevices, setMic, setMode, setSpeaker, type Mode } from '../lib/voice.svelte.ts';

  /**
   * Settings > Voice shows only what works where the page runs (docs/voice-input-design.md):
   * the Mac app has devices, spoken replies and the voice process; the browser has local dictation and read-aloud.
   */
  let status = $state<any>(null);
  let error = $state('');
  let stopping = $state(false);
  let localVoices = $state<SpeechSynthesisVoice[]>([]);
  const previewing = $derived(browserSpeech.speaking && browserSpeech.key === 'voice-preview');
  onDestroy(() => { if (browserSpeech.key === 'voice-preview') stopSpeech(); });
  async function refresh() {
    try { status = await api('voice/status'); error = ''; } catch (e: any) { error = e.message; }
  }
  onMount(() => {
    if (FAKE_PREVIEW) return;
    if (BROWSER_SPEECH) {
      // Checks only: this never downloads anything or starts the microphone.
      void checkBrowserSpeech();
      const update = () => { localVoices = window.speechSynthesis?.getVoices().filter(v => v.localService && /^en(?:[-_]|$)/i.test(v.lang)) ?? []; };
      update();
      window.speechSynthesis?.addEventListener('voiceschanged', update);
      return () => window.speechSynthesis?.removeEventListener('voiceschanged', update);
    }
    void loadDevices();
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  });
  async function stop() {
    if (inCall() && !(await confirmAction({ title: 'Stop Voice?', body: 'This ends the call.', action: 'End and Stop', danger: true }))) return;
    stopping = true;
    try { await endCall(); await api('voice/stop', {}); await refresh(); }
    catch (e: any) { error = e.message; }
    finally { stopping = false; }
  }
  const dictation = $derived(({
    unchecked: 'Checking…', checking: 'Checking…', available: 'Ready', downloadable: 'Needs a speech pack',
    downloading: 'Installing…', unavailable: 'Not available in this browser', unsupported: 'Not available in this browser', error: 'Could not install the speech pack',
  } as Record<string, string>)[browserSpeechPack.status] ?? browserSpeechPack.status);
  const natural = $derived(speechChoice.engine === 'webgpu');
  const process = $derived(status?.state === 'ready' ? 'Running' : status?.state === 'starting' ? 'Starting' : status?.state === 'error' ? 'Stopped with an error' : 'Not running');
</script>

<section class="group" aria-labelledby="voice-heading">
  <h2 id="voice-heading">Voice</h2>
  {#if FAKE_PREVIEW}
    <p class="note">Voice is not available in this preview.</p>
  {:else if BROWSER_SPEECH}
    <div class="set">
      <span>Dictation</span>
      <span class="value" role="status">{dictation}
        {#if browserSpeechPack.status === 'downloadable' || browserSpeechPack.status === 'error'}<button onclick={installBrowserSpeech}>{browserSpeechPack.status === 'error' ? 'Try Again' : 'Install'}</button>{/if}
      </span>
    </div>
    {#if browserSpeechPack.status === 'downloadable'}<p class="note">Chrome downloads the pack once and keeps your speech on this device.</p>{/if}
    <div class="set">
      <label for="system-voice">Read-Aloud Voice</label>
      <select id="system-voice" bind:value={speechChoice.systemVoice} onchange={stopSpeech} disabled={natural}>
        <option value="">Automatic</option>
        {#each localVoices as voice}<option value={voice.voiceURI}>{voice.name}</option>{/each}
      </select>
    </div>
    <div class="set">
      <span id="natural-label">Natural Voice</span>
      <label class="switch"><input type="checkbox" role="switch" aria-labelledby="natural-label" checked={natural} disabled={browserDictation.active || neuralSpeech.status === 'generating'}
        onchange={(e) => (e.currentTarget.checked ? loadNeuralSpeech() : useSystemSpeech())} /><span class="track"></span></label>
    </div>
    {#if neuralSpeech.status === 'loading'}<p class="note" role="status">Loading{neuralSpeech.progress ? ` · ${neuralSpeech.progress}` : '…'}</p>
    {:else if neuralSpeech.status === 'error'}<p class="note error" role="alert">This device could not start the natural voice. Turn it off to use the read-aloud voice above.</p>
    {:else if natural && neuralSpeech.status === 'off'}<p class="note" role="status">Natural voice stopped. <button onclick={() => loadNeuralSpeech()}>Load Again</button></p>
    {:else if !natural}<p class="note">Downloads about 350 MB once and runs on this device's graphics chip.</p>{/if}
    {#if natural && neuralSpeech.voices.length}
      <div class="set">
        <label for="natural-voice">Natural Voice Style</label>
        <select id="natural-voice" bind:value={speechChoice.neuralVoice} onchange={stopSpeech}>
          {#each neuralSpeech.voices as voice}<option value={voice.id}>{voice.name}</option>{/each}
        </select>
      </div>
    {/if}
    <div class="set">
      <span>Preview</span>
      <button onclick={() => previewing ? stopSpeech() : speak(VOICE_SAMPLE, 'voice-preview')}
        disabled={browserDictation.active || (!previewing && natural && neuralSpeech.status !== 'ready')}>{previewing ? 'Stop' : 'Play Sample'}</button>
    </div>
    {#if browserSpeech.key === 'voice-preview' && browserSpeech.error}<p class="note error" role="alert">{browserSpeech.error}</p>{/if}
    <p class="note">Calls need the Mac app.</p>
  {:else}
    <div class="set">
      <label for="mic">Microphone</label>
      <select id="mic" value={call.mic} onchange={(e) => setMic(e.currentTarget.value)} onfocus={loadDevices}>
        <option value="">Default</option>
        {#each call.mics.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Microphone'}</option>{/each}
      </select>
    </div>
    {#if call.speakerPick}
      <div class="set">
        <label for="speaker">Speaker</label>
        <select id="speaker" value={call.speaker} onchange={(e) => setSpeaker(e.currentTarget.value)} onfocus={loadDevices}>
          <option value="">Default</option>
          {#each call.speakers.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Speaker'}</option>{/each}
        </select>
      </div>
    {/if}
    <div class="set">
      <label for="mode">Spoken Replies</label>
      <select id="mode" value={call.mode} onchange={(e) => setMode(e.currentTarget.value as Mode)}><option value="condensed">Short Summary</option><option value="verbatim">Full Reply</option></select>
    </div>
    <div class="set">
      <span>Voice Process</span>
      <span class="value" role="status">{process}{#if status?.memory?.physical_footprint_bytes} · {(status.memory.physical_footprint_bytes / 1e9).toFixed(1)} GB{/if}
        <button onclick={stop} disabled={stopping || !status || status.state === 'off'}>Stop</button></span>
    </div>
    <p class="note">It starts when you dictate or call, and stops by itself when idle.</p>
    {#if error || status?.error}<p class="note error" role="alert">{error || status.error}</p>{/if}
  {/if}
</section>
