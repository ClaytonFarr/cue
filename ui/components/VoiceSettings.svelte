<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { browserSpeechPack, checkBrowserSpeech, installBrowserSpeech, browserDictation, browserSpeech, speechChoice,
    neuralSpeech, loadNeuralSpeech, unloadNeuralSpeech, useSystemSpeech, speak, stopSpeech, VOICE_SAMPLE } from '../lib/browser-speech.svelte.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { call, endCall, inCall, loadDevices, setMic, setMode, setSpeaker, type Mode } from '../lib/voice.svelte.ts';
  let status = $state<any>(null);
  let error = $state('');
  let stopping = $state(false);
  let localVoices = $state<SpeechSynthesisVoice[]>([]);
  const previewing = $derived(browserSpeech.speaking && browserSpeech.key === 'voice-preview');
  onDestroy(() => { if (browserSpeech.key === 'voice-preview') stopSpeech(); });
  async function refresh() {
    try { status = await api('voice/status'); } catch (e: any) { error = e.message; }
  }
  onMount(() => {
    if (FAKE_PREVIEW) return;
    if (BROWSER_SPEECH) {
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
    if (inCall() && !(await confirmAction({ title: 'Stop Voice?', body: 'End the call and stop the voice process?', action: 'End and Stop', danger: true }))) return;
    stopping = true;
    try { await endCall(); await api('voice/stop', {}); await refresh(); }
    catch (e: any) { error = e.message; }
    finally { stopping = false; }
  }
</script>

<section aria-labelledby="voice-heading">
  <h2 id="voice-heading">Voice</h2>
  {#if FAKE_PREVIEW}
    <p>Voice is disabled in this preview. The local Parakeet, Kokoro and Smart Turn pipeline is unchanged.</p>
  {:else if BROWSER_SPEECH}
    <p>Browser development: local English dictation and read-aloud. Mac voice is unchanged.</p>
    <h3>Dictation</h3>
    <p role="status">Recognition: {browserSpeechPack.status}.</p>
    <div class="process">
      <button onclick={checkBrowserSpeech} disabled={['checking', 'downloading'].includes(browserSpeechPack.status)}>Check Availability</button>
      {#if browserSpeechPack.status === 'downloadable'}<button onclick={installBrowserSpeech}>Install English Speech Pack</button>{/if}
    </div>
    <p>Dictate records your voice. Finish Dictation adds the words to your draft; Discard drops the take. Send is always separate.</p>
    <p>Chrome's default local recognition quality is used. Audio is not sent to a server; no fallback is automatic. Installing the pack downloads a browser-managed model and does not start the microphone.</p>
    {#if browserSpeechPack.error}<p class="error" role="alert">{browserSpeechPack.error}</p>{/if}
    <h3>Read Aloud</h3>
    <p role="status">Playback selection: {speechChoice.engine === 'system' ? 'System Voices' : 'Kokoro · Local WebGPU'}. Local English system voices: {localVoices.length}.</p>
    <div class="fields">
      <label>System Voice<select bind:value={speechChoice.systemVoice} onchange={stopSpeech}>
        <option value="">Automatic Local English</option>
        {#each localVoices as voice}<option value={voice.voiceURI}>{voice.name} ({voice.lang})</option>{/each}
      </select></label>
      <button onclick={useSystemSpeech}>Use System Voices</button>
    </div>
    <h3>Optional Local GPU Voice</h3>
    <p>Kokoro uses this device's GPU, not a remote GPU. Loading may download a 326 MB model plus approximately 22 MB of runtime and voice files from Hugging Face and jsDelivr. Reply text and audio are not uploaded. System voices need no model download from this app.</p>
    <div class="fields">
      <button onclick={() => loadNeuralSpeech()} disabled={browserDictation.active || neuralSpeech.status === 'loading'}>Load and Enable Local GPU Voice</button>
      {#if neuralSpeech.status !== 'off'}<button onclick={unloadNeuralSpeech}>{neuralSpeech.status === 'loading' ? 'Cancel Loading' : 'Unload Kokoro'}</button>{/if}
    </div>
    <p role="status">Loaded Kokoro backend: {neuralSpeech.backend === 'webgpu' ? 'Local WebGPU' : 'None'}. Status: {neuralSpeech.status === 'error' ? 'unavailable' : neuralSpeech.status === 'loading' ? 'initializing' : neuralSpeech.status}{neuralSpeech.progress ? ` · ${neuralSpeech.progress}` : ''}.</p>
    <p>Initial target: current desktop Chrome or Edge with compatible GPU, drivers and enough memory. Ready means model initialization succeeded, not just that the browser exposes WebGPU. Initialization and speech use device resources; cached files remain after unload. Stopping during generation unloads the worker. Load again explicitly to resume.</p>
    <p>No CPU or automatic system fallback. If unavailable, choose Use System Voices explicitly. Safari and Firefox have not been verified for this model.</p>
    {#if neuralSpeech.voices.length}
      <label>Kokoro Voice<select bind:value={speechChoice.neuralVoice} onchange={stopSpeech}>
        {#each neuralSpeech.voices as voice}<option value={voice.id}>{voice.name} ({voice.language})</option>{/each}
      </select></label>
    {/if}
    <div class="process">
      <button onclick={() => previewing ? stopSpeech() : speak(VOICE_SAMPLE, 'voice-preview')}
        disabled={browserDictation.active || (!previewing && speechChoice.engine !== 'system' && neuralSpeech.status !== 'ready')}>{previewing ? 'Stop Preview' : 'Preview Voice'}</button>
    </div>
    {#if neuralSpeech.error}<p class="error" role="alert">{neuralSpeech.error}</p>{/if}
    {#if browserSpeech.key === 'voice-preview' && browserSpeech.error}<p class="error" role="alert">{browserSpeech.error}</p>{/if}
    <p>Read Aloud plays a completed reply. Stop Reading appears on that reply during playback. Neither control records your microphone.</p>
    {#if !localVoices.length}<p>No local English system voice is available in this browser.</p>{/if}
    <p>Live calls still need the Mac voice service.</p>
  {:else}
  <div class="fields">
    <label>Microphone<select value={call.mic} onchange={(e) => setMic(e.currentTarget.value)} onfocus={loadDevices}>
      <option value="">Default Mic</option>
      {#each call.mics.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Microphone'}</option>{/each}
    </select></label>
    {#if call.speakerPick}
      <label>Speaker<select value={call.speaker} onchange={(e) => setSpeaker(e.currentTarget.value)} onfocus={loadDevices}>
        <option value="">Default Speaker</option>
        {#each call.speakers.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Speaker'}</option>{/each}
      </select></label>
    {/if}
    <label>Spoken Replies<select value={call.mode} onchange={(e) => setMode(e.currentTarget.value as Mode)}><option value="condensed">Condensed</option><option value="verbatim">Verbatim</option></select></label>
  </div>
  <div class="process"><span role="status">{status?.state === 'ready' ? 'Running' : status?.state === 'starting' ? 'Getting ready · loading the speech models' : status?.state === 'error' ? 'Voice process failed' : 'Stopped'}{#if status?.memory?.physical_footprint_bytes} · {(status.memory.physical_footprint_bytes / 1e9).toFixed(2)} GB{/if}</span><button onclick={stop} disabled={stopping || !status || status.state === 'off'}>Stop</button></div>
  {#if error || status?.error}<p class="error" role="alert">{error || status.error}</p>{/if}
  {/if}
</section>

<style>
  section { padding: var(--sp-4) 0; border-bottom: 1px solid var(--rule); }
  h2 { font-size: var(--text-m); font-weight: var(--weight-medium); margin: 0 0 var(--sp-3); }
  h3 { font-size: var(--text-s); font-weight: var(--weight-medium); margin: var(--sp-4) 0 var(--sp-2); }
  .fields { display: flex; flex-wrap: wrap; gap: var(--sp-3); }
  label { display: grid; gap: var(--sp-1); color: var(--muted); font-size: var(--text-s); }
  select { max-width: 220px; }
  .process { display: flex; align-items: center; gap: var(--sp-3); margin-top: var(--sp-3); color: var(--muted); font-size: var(--text-s); }
  .error { color: var(--danger); }
</style>
