<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { browserSpeechPack, checkBrowserSpeech, installBrowserSpeech, browserDictation, browserSpeech, speechChoice,
    neuralSpeech, loadNeuralSpeech, useSystemSpeech, speak, stopSpeech, VOICE_SAMPLE, NEURAL_VOICES, chooseNeuralVoice } from '../lib/browser-speech.svelte.ts';
  import { checkParakeet, parakeet, setParakeet } from '../lib/browser-stt.svelte.ts';
  import { PHONON_BYTES, TURN_BYTES, mb } from '../lib/voice-models.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { call, endCall, inCall, loadDevices, setMic, setMode, setSpeaker, type Mode } from '../lib/voice.svelte.ts';

  /**
   * Settings > Voice shows only what works where the page runs (docs/voice-input-design.md):
   * the Mac app has devices, spoken replies and the voice process; the browser has local dictation, read-aloud and calls.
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
      void checkParakeet();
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
    unchecked: 'Checking…', checking: 'Checking…', available: 'Ready', downloadable: 'Not downloaded',
    downloading: 'Downloading…', unavailable: 'Not available in this browser', unsupported: 'Not available in this browser', error: 'Download failed',
  } as Record<string, string>)[browserSpeechPack.status] ?? browserSpeechPack.status);
  const accurate = $derived(parakeet.status === 'loading' ? `Downloading${parakeet.progress ? ` · ${parakeet.progress}` : '…'}`
    : parakeet.status === 'unsupported' ? 'Not available in this browser. It needs WebGPU.'
    : parakeet.status === 'error' ? `Could not load: ${parakeet.error}`
    : parakeet.enabled && parakeet.status === 'downloadable' ? 'The browser deleted the download. Turn this off and on again to download it. Until then, Chrome dictation is used.'
    : parakeet.error ? parakeet.error
    : parakeet.enabled ? '' : `Fewer wrong words than Chrome dictation. Downloads ${mb(parakeet.bytes)} once and runs on this device.`);
  const natural = $derived(speechChoice.engine === 'neural');
  const process = $derived(status?.state === 'ready' ? 'Running' : status?.state === 'starting' ? 'Starting' : status?.state === 'error' ? 'Stopped with an error' : 'Not running');
</script>

<section class="group" aria-labelledby="voice-heading">
  <h2 id="voice-heading">Voice</h2>
  {#if FAKE_PREVIEW}
    <p class="note">Voice is not available in this preview.</p>
  {:else if BROWSER_SPEECH}
    <h3>Dictation</h3>
    <div class="item">
      <div class="set">
        <span>Chrome Dictation</span>
        <span class="value" role="status">{dictation}
          {#if browserSpeechPack.status === 'downloadable' || browserSpeechPack.status === 'error'}<button onclick={installBrowserSpeech}>{browserSpeechPack.status === 'error' ? 'Try Again' : 'Download'}</button>{/if}
        </span>
      </div>
      {#if browserSpeechPack.status === 'downloadable'}<p class="note">Chrome downloads English speech once. What you say stays on this device.</p>{/if}
    </div>
    <div class="item">
      <div class="set">
        <span id="accurate-label">More Accurate Dictation</span>
        <label class="switch"><input type="checkbox" role="switch" aria-labelledby="accurate-label" checked={parakeet.enabled}
          disabled={browserDictation.active || inCall() || parakeet.status === 'loading' || (!parakeet.enabled && (parakeet.status === 'unsupported' || parakeet.status === 'checking' || parakeet.status === 'unchecked'))}
          onchange={(e) => setParakeet(e.currentTarget.checked)} /><span class="track"></span></label>
      </div>
      {#if accurate}<p class="note" class:error={parakeet.status === 'error'} role={parakeet.status === 'error' ? 'alert' : 'status'}>{accurate}</p>{/if}
    </div>

    <h3>Reading Aloud</h3>
    <div class="item">
      <div class="set">
        <span id="natural-label">Lifelike Voices</span>
        <label class="switch"><input type="checkbox" role="switch" aria-labelledby="natural-label" checked={natural} disabled={browserDictation.active || neuralSpeech.status === 'generating'}
          onchange={(e) => (e.currentTarget.checked ? loadNeuralSpeech() : useSystemSpeech())} /><span class="track"></span></label>
      </div>
      {#if neuralSpeech.status === 'loading'}<p class="note" role="status">Downloading{neuralSpeech.progress ? ` · ${neuralSpeech.progress}` : '…'}</p>
      {:else if neuralSpeech.status === 'error'}<p class="note error" role="alert">This device could not start lifelike voices. Turn them off to use the built-in voices.</p>
      {:else if !natural}<p class="note">Sound like a person, where built-in voices sound synthetic. Downloads {mb(PHONON_BYTES)} once and runs on this device.</p>{/if}
    </div>
    <div class="item">
      <div class="set">
        <label for="voice">Voice</label>
        <span class="controls">
          {#if natural}
            <select id="voice" value={speechChoice.neuralVoice} onchange={(e) => chooseNeuralVoice(e.currentTarget.value)}>
              {#each NEURAL_VOICES as voice}<option value={voice.id}>{voice.name}</option>{/each}
            </select>
          {:else}
            <select id="voice" bind:value={speechChoice.systemVoice} onchange={stopSpeech}>
              <option value="">Automatic</option>
              {#each localVoices as voice}<option value={voice.voiceURI}>{voice.name}</option>{/each}
            </select>
          {/if}
          <button onclick={() => previewing ? stopSpeech() : speak(VOICE_SAMPLE, 'voice-preview')}
            disabled={browserDictation.active || (!previewing && natural && neuralSpeech.status === 'loading')}>{previewing ? 'Stop' : 'Play Sample'}</button>
        </span>
      </div>
      {#if browserSpeech.key === 'voice-preview' && browserSpeech.error}<p class="note error" role="alert">{browserSpeech.error}</p>{/if}
    </div>

    <h3>Calls</h3>
    <p class="note">Calls use the dictation and voice above. The first call downloads {mb(TURN_BYTES)} so Cue can tell when you have finished speaking.</p>
  {:else}
    <div class="item set">
      <label for="mic">Microphone</label>
      <select id="mic" value={call.mic} onchange={(e) => setMic(e.currentTarget.value)} onfocus={loadDevices}>
        <option value="">Default</option>
        {#each call.mics.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Microphone'}</option>{/each}
      </select>
    </div>
    {#if call.speakerPick}
      <div class="item set">
        <label for="speaker">Speaker</label>
        <select id="speaker" value={call.speaker} onchange={(e) => setSpeaker(e.currentTarget.value)} onfocus={loadDevices}>
          <option value="">Default</option>
          {#each call.speakers.filter((d) => d.deviceId !== 'default') as d (d.deviceId)}<option value={d.deviceId}>{d.label || 'Speaker'}</option>{/each}
        </select>
      </div>
    {/if}
    <div class="item set">
      <label for="mode">Spoken Replies</label>
      <select id="mode" value={call.mode} onchange={(e) => setMode(e.currentTarget.value as Mode)}><option value="condensed">Short Summary</option><option value="verbatim">Full Reply</option></select>
    </div>
    <div class="item set">
      <span>Speech Engine</span>
      <span class="value" role="status">{process}{#if status?.memory?.physical_footprint_bytes} · {(status.memory.physical_footprint_bytes / 1e9).toFixed(1)} GB{/if}
        <button onclick={stop} disabled={stopping || !status || status.state === 'off'}>Stop</button></span>
    </div>
    <p class="note">Starts when you dictate or call, and stops by itself when idle.</p>
    {#if error || status?.error}<p class="note error" role="alert">{error || status.error}</p>{/if}
  {/if}
</section>
