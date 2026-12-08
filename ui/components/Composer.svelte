<script lang="ts" module>
  import { api, store, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { onAccessRefused } from '../lib/access.ts';

  /** Amp's composer settings, loaded once per page: what Enter does, whether a message sent while the agent works steers or queues, and whether suggested replies show. */
  export const composerSettings = $state({ sendBehavior: 'steer', enterKey: 'send', suggestedReplies: true });
  export const voiceDraftFiles = new Map<string, Attachment[]>();
  export const voiceDraftErrors = new Map<string, string>();
  let loading: Promise<void> | null = null;
  export function purgeComposerCaches() { voiceDraftFiles.clear(); voiceDraftErrors.clear(); loading = null; }
  // Loaded only once a view needs it; from then on, a refused account clears this page's copy too.
  onAccessRefused(purgeComposerCaches);
  function loadSettings() {
    loading ??= api<typeof composerSettings>('composer-settings').then(
      (v) => void Object.assign(composerSettings, v),
      () => void (loading = null),
    );
  }
</script>

<script lang="ts">
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import { onDestroy, onMount, tick, type Snippet } from 'svelte';
  import { readFiles, type Attachment } from '../lib/files.ts';
  import { createDictation, dictation } from '../lib/dictation.svelte.ts';
  import { createBrowserDictation, browserDictation } from '../lib/browser-speech.svelte.ts';
  import { call, followCallThread, inCall, sendTypedToCall, startCall, type CallTarget } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  import VoiceControls from './VoiceControls.svelte';

  /**
   * The one composer (docs/design-system.md, Composer): files, the text field, then a toolbar with attach, the
   * caller's tools (model menu, folder chip), the caller's extras and the primary button. Used by a chat, New Chat
   * and Puck. Enter follows Amp's setting: "send" sends on Enter (Shift+Enter adds a line, Cmd+Enter does the other
   * action); "newline" adds a line on Enter and sends on Cmd+Enter. `onsubmit(other)` gets true for the other action.
   */
  let {
    text = $bindable(''),
    files = $bindable([]),
    placeholder = 'Message',
    label,
    title,
    disabled = false,
    attach = true,
    tall = false,
    autofocus = false,
    onsubmit,
    tools,
    extra,
    voiceTarget,
    callDisabled = '',
    onvoicethread,
    onedit,
  }: {
    text?: string;
    files?: Attachment[];
    placeholder?: string;
    label: string;
    title?: string;
    disabled?: boolean;
    attach?: boolean;
    tall?: boolean;
    autofocus?: boolean;
    onsubmit: (other: boolean) => void;
    tools?: Snippet;
    extra?: Snippet;
    voiceTarget?: CallTarget;
    callDisabled?: string;
    onvoicethread?: (id: string) => void;
    onedit?: () => void;
  } = $props();

  loadSettings();
  let picker: HTMLInputElement | undefined = $state();
  let field: HTMLTextAreaElement | undefined = $state();
  const recording = (BROWSER_SPEECH ? createBrowserDictation : createDictation)((words) => {
    // Keep text typed while transcription ran; dictation appends rather than replacing a selection.
    text += (text && !/\s$/.test(text) ? ' ' : '') + words;
    void focusText();
  });
  let command = 0;
  let disposed = false;
  let voiceSending = $state(false);
  let sendError = $state('');
  let boundThread: string | null = null;
  function openBoundThread(id: string) {
    store.set(`compose:${id}`, text);
    voiceDraftFiles.set(id, [...files]);
    if (sendError) voiceDraftErrors.set(id, sendError);
    if (!disposed) onvoicethread?.(id);
  }
  function threadBound(id: string) {
    if (voiceSending) boundThread = id;
    else openBoundThread(id);
  }
  const unboundCall = $derived(Boolean(voiceTarget && !voiceTarget.thread && inCall() && call.target?.kind === voiceTarget.kind && !call.thread));
  const sendDisabled = $derived(disabled || recording.busy || recording.canRetry || voiceSending || (unboundCall && ['preparing', 'connecting'].includes(call.state)));
  $effect(() => { if (voiceTarget) followCallThread(voiceTarget, threadBound); });
  onMount(() => {
    const key = voiceTarget && !voiceTarget.thread ? `${voiceTarget.kind}:` : null;
    if (key && voiceDraftFiles.has(key)) {
      files = voiceDraftFiles.get(key)!;
      voiceDraftFiles.delete(key);
    }
  });
  onDestroy(() => {
    if (unboundCall && voiceTarget) voiceDraftFiles.set(`${voiceTarget.kind}:`, [...files]);
    disposed = true;
    command++;
    recording.destroy();
  });
  async function focusText() {
    await tick();
    field?.focus();
    field?.setSelectionRange(text.length, text.length);
  }
  let selection: { start: number; end: number; direction: 'forward' | 'backward' | 'none' } | null = null;
  /** Coordinator navigation retains the same editor, including its attachments and undo history. */
  export function pause() {
    if (field) selection = { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  }
  export function snapshot() { pause(); return selection; }
  export function restore(saved: typeof selection) {
    selection = saved;
    if (saved) field?.setSelectionRange(saved.start, saved.end, saved.direction);
  }
  export async function resume() {
    await tick();
    field?.focus({ preventScroll: true });
    if (selection) field?.setSelectionRange(selection.start, selection.end, selection.direction);
  }
  function discard() { command++; recording.cancel(); void focusText(); }
  async function dictate() {
    if (FAKE_PREVIEW) return;
    if (recording.recording) await recording.stop();
    else if (!recording.busy && !recording.canRetry) await requestVoice('dictate', () => (!disposed ? recording.start() : undefined));
  }
  async function phone() {
    if (FAKE_PREVIEW || !voiceTarget || callDisabled) return;
    const request = ++command;
    const target = { ...voiceTarget };
    if (recording.busy) await recording.stop();
    if (disposed || request !== command || recording.error || dictation.active) return;
    // Binding is not a send acknowledgement. The current composer owns the draft until send settles.
    await requestVoice('talk', () => (!disposed && request === command ? startCall(target, threadBound) : undefined));
  }
  async function submit(other = false) {
    if (sendDisabled) return;
    if (!unboundCall) return onsubmit(other);
    voiceSending = true;
    sendError = '';
    const sent = text;
    const attachments = [...files];
    try {
      await sendTypedToCall(sent, attachments);
      if (text === sent) text = '';
      files = files.filter(f => !attachments.includes(f));
    } catch (e: any) { sendError = e.message; }
    finally {
      voiceSending = false;
      if (boundThread) {
        const id = boundThread;
        boundThread = null;
        openBoundThread(id);
      }
    }
  }
  function shortcut(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.metaKey && e.shiftKey && !e.ctrlKey && e.code === 'KeyD') { e.preventDefault(); void dictate(); }
    else if (e.ctrlKey && e.shiftKey && !e.metaKey && e.code === 'Slash') { e.preventDefault(); void phone(); }
    else if (e.key === 'Escape' && (recording.busy || recording.canRetry)) { e.preventDefault(); discard(); }
  }

  async function addFiles(list: Iterable<File>) {
    if (attach && !FAKE_PREVIEW) files.push(...(await readFiles(list)));
  }
  function paste(e: ClipboardEvent) {
    const f = [...(e.clipboardData?.files ?? [])];
    if (attach && f.length) (e.preventDefault(), addFiles(f));
  }
  function keydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    const mod = e.metaKey || e.ctrlKey;
    if (composerSettings.enterKey === 'newline' && !mod) return;
    e.preventDefault();
    void submit(composerSettings.enterKey === 'send' && mod);
  }
</script>

<svelte:window onkeydown={shortcut} />
<div class="composer" role="group" ondragover={(e) => e.preventDefault()} ondrop={(e) => (e.preventDefault(), addFiles(e.dataTransfer?.files ?? []))}>
  {#if voiceTarget}<VoiceControls target={voiceTarget} strip oncall={phone} />{/if}
  {#if files.length}
    <ul class="files">
      {#each files as f, i}
        <li>{#if f.url}<img src={f.url} alt="" />{/if}<span>{f.name}</span><button class="icon" onclick={() => files.splice(i, 1)} aria-label="Remove {f.name}"><Icon name="close" size={12} /></button></li>
      {/each}
    </ul>
  {/if}
  <!-- svelte-ignore a11y_autofocus -->
  <textarea class:tall bind:this={field} bind:value={text} oninput={() => onedit?.()} onselect={() => { if (field?.selectionStart || field?.selectionEnd) onedit?.(); }} onkeydown={keydown} onpaste={paste} rows="2" {placeholder} {autofocus}></textarea>
  <div class="actions">
    {#if recording.busy || recording.canRetry}
      {#if BROWSER_SPEECH}
        <button onclick={discard} title="Discard this dictation; keep the existing draft (Esc)">Discard</button>
      {:else}
        <button class="icon" onclick={discard} aria-label="Cancel dictation"><Icon name="close" /></button>
      {/if}
      <span class="record-state" role="status">{recording.recording ? (BROWSER_SPEECH ? 'Recording Dictation' : 'Recording') : recording.preparing ? (BROWSER_SPEECH ? 'Preparing Dictation' : 'Allow the microphone') : recording.readiness === 'starting' ? 'Getting ready · loading the speech models' : recording.showTranscribing ? (BROWSER_SPEECH ? 'Finishing Dictation…' : 'Transcribing…') : ''}</span>
      {#if recording.recording}
        {#if !BROWSER_SPEECH}<meter aria-hidden="true" min="0" max="1" value={Math.min(1, recording.level * 5)}></meter>{/if}
        <span aria-hidden="true">{Math.floor(recording.elapsed / 60)}:{String(Math.floor(recording.elapsed % 60)).padStart(2, '0')}</span>
        {#if recording.readiness === 'starting'}<span class="record-state">Getting ready</span>{/if}
      {/if}
      <span class="grow"></span>
      {#if recording.canRetry}<button onclick={() => recording.retry()}>Retry</button>{/if}
      {#if BROWSER_SPEECH}
        <button disabled={!recording.recording} onclick={() => recording.stop()} title="Stop recording and add the words to your draft; does not send">Finish Dictation</button>
      {:else}
        <button class="icon" disabled={!recording.recording} aria-label="Stop dictation" aria-pressed={recording.recording} onclick={() => recording.stop()}><Icon name="mic" /></button>
      {/if}
    {:else}
    {#if attach && !FAKE_PREVIEW}
      <button class="icon" onclick={() => picker?.click()} aria-label="Attach files" title="Attach files"><Icon name="attach" /></button>
      <input type="file" multiple hidden bind:this={picker} onchange={(e) => (addFiles(e.currentTarget.files ?? []), (e.currentTarget.value = ''))} />
    {/if}
    {@render tools?.()}
    <span class="grow"></span>
    {@render extra?.()}
    <button class="icon" onclick={dictate} disabled={FAKE_PREVIEW || inCall() || dictation.active || browserDictation.active} aria-label="Dictate" title={FAKE_PREVIEW ? 'Voice is disabled in this preview' : inCall() ? 'The call is using the mic' : BROWSER_SPEECH ? 'Browser Dictation · Local English (⇧⌘D)' : 'Dictate (⇧⌘D)'}><Icon name="mic" /></button>
    {#if voiceTarget}<VoiceControls target={voiceTarget} disabled={FAKE_PREVIEW ? 'Voice is disabled in this preview' : BROWSER_SPEECH && voiceTarget.kind === 'space' ? 'Call a Space from the Mac app' : callDisabled} oncall={phone} />{/if}
    {/if}
    <button class="primary" onclick={(e) => submit(e.metaKey || e.ctrlKey)} disabled={sendDisabled} {title}>{voiceSending ? 'Sending…' : label}</button>
  </div>
  {#if recording.error}<p class="voice-error" role="alert">{recording.error}</p>{/if}
  {#if sendError}<p class="voice-error" role="alert">{sendError}</p>{/if}
  {#if recording.message}<p class="record-state" role="status">{recording.message}</p>{/if}
</div>

<style>
  .composer { border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); padding: var(--sp-2); transition: border-color 0.12s, box-shadow 0.12s; }
  .composer:focus-within { border-color: var(--accent); }
  textarea { display: block; width: 100%; border: 0; background: none; resize: none; padding: var(--sp-1) var(--sp-2); min-height: 44px; max-height: 40vh; field-sizing: content; line-height: 1.5; }
  textarea.tall { min-height: 96px; max-height: 50vh; }
  textarea:focus-visible { box-shadow: none; }
  .actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-1); margin-top: var(--sp-1); }
  .record-state { color: var(--muted); font-size: var(--text-s); }
  .voice-error { color: var(--danger); font-size: var(--text-s); margin: var(--sp-2); }
  meter { width: 64px; height: 10px; }
  .grow { flex: 1; }
  .files { list-style: none; margin: 0 0 var(--sp-1); padding: 0 var(--sp-1); display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .files li { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 2px 0 var(--sp-2); border-radius: var(--radius-s); background: var(--bg-subtle); font-size: var(--text-s); }
  .files img { height: 20px; border-radius: 3px; }
  .files .icon { width: 22px; height: 22px; }
</style>
