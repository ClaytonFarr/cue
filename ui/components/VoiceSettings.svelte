<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { browserSpeechPack, checkBrowserSpeech, installBrowserSpeech, browserDictation, browserSpeech, speechChoice,
    neuralSpeech, loadNeuralSpeech, useSystemSpeech, speak, stopSpeech, VOICE_SAMPLE, NEURAL_VOICES, chooseNeuralVoice } from '../lib/browser-speech.svelte.ts';
  import { checkParakeet, parakeet, setParakeet } from '../lib/browser-stt.svelte.ts';
  import { PHONON_BYTES, mb } from '../lib/voice-models.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { applyShortening, call, endCall, inCall, loadDevices, setMacVoice, setMic, setMode, setSpeaker, type Mode } from '../lib/voice.svelte.ts';
  import SpeechModels from './SpeechModels.svelte';
  import { checkMicrophone } from '../lib/setup-microphone.ts';

  /**
   * Settings > Voice shows only what works where the page runs (docs/voice-input-design.md):
   * the Mac app has devices, spoken replies and the voice process; the browser has local dictation, read-aloud and calls.
   */
  let status = $state<any>(null);
  let error = $state('');
  let stopping = $state(false);
  let michaelAvailable = $state<boolean>();
  let microphone = $state<'idle' | 'checking' | 'allowed' | 'denied' | 'missing'>('idle');
  async function requestMic() {
    microphone = 'checking';
    microphone = await checkMicrophone(navigator.mediaDevices);
    if (microphone === 'allowed') await loadDevices();
  }
  let localVoices = $state<SpeechSynthesisVoice[]>([]);
  const previewing = $derived(browserSpeech.speaking && browserSpeech.key === 'voice-preview');
  onDestroy(() => { if (browserSpeech.key === 'voice-preview') stopSpeech(); });
  async function refresh() {
    try { status = await api('voice/status'); error = ''; } catch (e: any) { status = null; error = e.message; }
    applyShortening(status?.shortening === true);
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
  /** Which recognizer dictation and calls use. More Accurate downloads only when its Download button is pressed. */
  let dictationChoice = $state<'browser' | 'accurate'>(parakeet.enabled ? 'accurate' : 'browser');
  const dictationLocked = $derived(browserDictation.active || inCall() || parakeet.status === 'loading');
  const accurateUnavailable = $derived(!parakeet.enabled && (parakeet.status === 'unsupported' || parakeet.status === 'checking' || parakeet.status === 'unchecked'));
  /** Back to the browser's recognizer: turning More Accurate off deletes its download. */
  function chooseBrowserDictation() { dictationChoice = 'browser'; if (parakeet.enabled) void setParakeet(false); }
  /** Built-in dictation needs nothing, except that Chrome adds its English recognizer once (Turn On). */
  const browserNeedsSetup = $derived(browserSpeechPack.status === 'downloadable' || browserSpeechPack.status === 'error');
  /** Downloaded and on: no Download button, and the note drops the size. */
  const accurateDownloaded = $derived(parakeet.enabled && (parakeet.status === 'ready' || parakeet.status === 'downloaded'));
  const dictationError = $derived(dictationChoice === 'browser' ? browserSpeechPack.status === 'error' : parakeet.status === 'error');
  const dictationNote = $derived(dictationChoice === 'browser'
    ? (browserSpeechPack.status === 'error' ? 'Chrome could not turn on English recognition.'
      : browserSpeechPack.status === 'unavailable' || browserSpeechPack.status === 'unsupported' ? 'This browser has no built-in dictation.'
      : `${browserNeedsSetup ? 'Built into Chrome. Turn it on once to add English. ' : 'Built into the browser. '}What you say stays on this device.${parakeet.status === 'unsupported' ? ' More Accurate needs WebGPU, which this browser does not offer.' : ''}`)
    : parakeet.status === 'unsupported' ? 'Not available in this browser. It needs WebGPU.'
    : parakeet.status === 'error' ? `The download failed: ${parakeet.error}`
    : parakeet.enabled && parakeet.status === 'downloadable' ? 'The browser deleted the download. Download it again to use it; until then, Built-In is used.'
    : accurateDownloaded ? 'Fewer wrong words. Runs on this device.'
    : `Fewer wrong words. Downloads ${mb(parakeet.bytes)} once and runs on this device. Built-In is used until then.`);
  const natural = $derived(speechChoice.engine === 'neural');
  /** Which kind of voice reads aloud. Lifelike downloads only when its Download button is pressed. */
  let voiceChoice = $state<'builtin' | 'lifelike'>(speechChoice.engine === 'neural' ? 'lifelike' : 'builtin');
  const voiceLocked = $derived(browserDictation.active || neuralSpeech.status === 'generating');
  /** Back to built-in voices: turning Lifelike off deletes its download. */
  function chooseBuiltIn() { voiceChoice = 'builtin'; if (natural || neuralSpeech.status !== 'off') useSystemSpeech(); }
  const voiceNote = $derived(voiceChoice === 'builtin' ? 'Comes with this device and sounds synthetic.'
    : neuralSpeech.status === 'error' ? 'This device could not start lifelike voices.'
    : natural ? 'Sounds like a person. Runs on this device.'
    : `Sounds like a person. Downloads ${mb(PHONON_BYTES)} once and runs on this device. Built-In is used until then.`);
  // Running says why: a call or dictation holds it, or it stops by itself soon (2026-12-09: Clayton saw "Running" long
  // after his call and could not tell it was keeping the next call fast).
  const stopsIn = (s: number) => s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
  const process = $derived(status?.state === 'ready' ? (status.calls ? 'In a call' : status.exitIn != null ? `Ready · stops in ${stopsIn(status.exitIn)}` : 'Running') : status?.state === 'starting' ? 'Starting' : status?.state === 'error' ? 'Stopped with an error' : 'Not running');
</script>

<section class="group" aria-labelledby="voice-heading">
  <h2 id="voice-heading">Voice</h2>
  {#if FAKE_PREVIEW}
    <p class="note">Voice is not available in this preview.</p>
  {:else if BROWSER_SPEECH}
    <h3>Dictation</h3>
    <div class="item">
      <div class="set">
        <span id="dictation-label">Dictation Type</span>
        <div class="seg" role="radiogroup" aria-labelledby="dictation-label">
          <label><input type="radio" name="dictation" value="browser" checked={dictationChoice === 'browser'} disabled={dictationLocked} onchange={chooseBrowserDictation} />Built-In</label>
          <label><input type="radio" name="dictation" value="accurate" checked={dictationChoice === 'accurate'} disabled={dictationLocked || accurateUnavailable} onchange={() => (dictationChoice = 'accurate')} />More Accurate</label>
        </div>
      </div>
      <div class="set state">
        <p class="note" class:error={dictationError} role={dictationError ? 'alert' : 'status'}>{dictationNote}</p>
        {#if dictationChoice === 'browser'}
          {#if browserNeedsSetup}<button onclick={installBrowserSpeech}>{browserSpeechPack.status === 'error' ? 'Try Again' : 'Turn On'}</button>
          {:else if browserSpeechPack.status === 'downloading'}<span class="value" aria-live="polite">Turning on…</span>{/if}
        {:else if parakeet.status === 'checking' || parakeet.status === 'unchecked'}<span class="value" aria-live="polite">Checking…</span>
        {:else if parakeet.status === 'loading'}<span class="value" aria-live="polite">Downloading{parakeet.progress ? ` ${parakeet.progress}` : '…'}</span>
        {:else if !accurateDownloaded && parakeet.status !== 'unsupported'}<button onclick={() => setParakeet(true)} disabled={dictationLocked}>{parakeet.status === 'error' ? 'Try Again' : 'Download'} · {mb(parakeet.bytes)}</button>{/if}
      </div>
    </div>

    <h3>Reading Aloud</h3>
    <p class="note lead">Read Aloud on a reply, and answers in a call, use this voice.</p>
    <div class="item">
      <div class="set">
        <span id="kind-label">Voice Type</span>
        <div class="seg" role="radiogroup" aria-labelledby="kind-label">
          <label><input type="radio" name="voice-kind" value="builtin" checked={voiceChoice === 'builtin'} disabled={voiceLocked} onchange={chooseBuiltIn} />Built-In</label>
          <label><input type="radio" name="voice-kind" value="lifelike" checked={voiceChoice === 'lifelike'} disabled={voiceLocked} onchange={() => (voiceChoice = 'lifelike')} />Lifelike</label>
        </div>
      </div>
      <div class="set state">
        <p class="note" class:error={neuralSpeech.status === 'error'} role={neuralSpeech.status === 'error' ? 'alert' : 'status'}>{voiceNote}</p>
        {#if voiceChoice === 'lifelike' && neuralSpeech.status === 'loading'}<span class="value" aria-live="polite">Downloading{neuralSpeech.progress ? ` ${neuralSpeech.progress}` : '…'}</span>
        {:else if voiceChoice === 'lifelike' && (!natural || neuralSpeech.status === 'error')}<button onclick={() => loadNeuralSpeech()} disabled={voiceLocked}>{neuralSpeech.status === 'error' ? 'Try Again' : 'Download'} · {mb(PHONON_BYTES)}</button>{/if}
      </div>
    </div>
    <div class="item">
      <div class="set">
        <label for="voice">Voice</label>
        {#if voiceChoice === 'lifelike'}
          <select id="voice" value={speechChoice.neuralVoice} onchange={(e) => chooseNeuralVoice(e.currentTarget.value)}>
            {#each NEURAL_VOICES as voice}<option value={voice.id}>{voice.name}</option>{/each}
          </select>
        {:else}
          <select id="voice" bind:value={speechChoice.systemVoice} onchange={stopSpeech}>
            <option value="">Automatic</option>
            {#each localVoices as voice}<option value={voice.voiceURI}>{voice.name}</option>{/each}
          </select>
        {/if}
      </div>
      <div class="set sample">
        <button onclick={() => previewing ? stopSpeech() : speak(VOICE_SAMPLE, 'voice-preview')}
          disabled={browserDictation.active || (!previewing && voiceChoice === 'lifelike' && !(natural && neuralSpeech.status !== 'loading' && neuralSpeech.status !== 'error'))}>{previewing ? 'Stop' : 'Play Sample'}</button>
      </div>
      {#if browserSpeech.key === 'voice-preview' && browserSpeech.error}<p class="note error" role="alert">{browserSpeech.error}</p>{/if}
    </div>
  {:else}
    <SpeechModels bind:michaelAvailable />
    <h3>Devices</h3>
    <div class="item">
      <div class="set">
        <span>Microphone Access</span>
        <button disabled={microphone === 'checking' || inCall()} onclick={requestMic}>{microphone === 'checking' ? 'Checking…' : microphone === 'idle' ? 'Check Microphone' : 'Check Again'}</button>
      </div>
      <p role="status" class="note">
        {#if microphone === 'denied'}Microphone access was denied. Keep typing, or allow Cue in System Settings › Privacy &amp; Security › Microphone and check again.
        {:else if microphone === 'missing'}Couldn’t open a microphone. Keep typing, or connect a microphone and check again.
        {:else if microphone === 'allowed'}Access confirmed. The microphone check has stopped.
        {:else}You can check access while models download. Cue briefly opens the microphone and stops it without recording.{/if}
      </p>
    </div>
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
    <div class="item">
      <div class="set">
        <label for="mac-voice">Call Voice</label>
        <select id="mac-voice" value={call.macVoice} disabled={inCall()} onchange={(e) => setMacVoice(e.currentTarget.value)}>
          <option value="af_heart">Heart (Default)</option>
          <option value="am_michael" disabled={!michaelAvailable}>Michael</option>
        </select>
      </div>
      {#if michaelAvailable === false}
        <p class="note">{call.macVoice === 'am_michael' ? 'Using Heart for now. ' : ''}Choose Repair under Speech Models to add Michael.</p>
      {/if}
    </div>
    {#if call.shortening}
      <div class="item set">
        <label for="mode">Spoken Replies</label>
        <select id="mode" value={call.mode} onchange={(e) => setMode(e.currentTarget.value as Mode)}><option value="condensed">Short Summary</option><option value="verbatim">Full Reply</option></select>
      </div>
    {/if}
    <div class="item set">
      <span>Speech Engine</span>
      <span class="value" role="status">{process}{#if status?.memory?.physical_footprint_bytes} · {(status.memory.physical_footprint_bytes / 1e9).toFixed(1)} GB{/if}
        <button onclick={stop} disabled={stopping || !status || status.state === 'off'}>Stop</button></span>
    </div>
    <p class="note">Starts when you dictate or call, and stays ready 10 minutes after, so the next one starts at once.</p>
    {#if error || status?.error}<p class="note error" role="alert">{error || status.error}</p>{/if}
  {/if}
</section>
