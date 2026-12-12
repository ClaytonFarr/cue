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
  import { parakeet } from '../lib/browser-stt.svelte.ts';
  import { call, followCallThread, inCall, prewarmVoice, sendTypedToCall, startCall, type CallTarget } from '../lib/voice.svelte.ts';
  import { CUE_THEMES, cueTheme } from '../lib/cue-theme.svelte.ts';
  import { CUE_GLYPHS } from '../lib/cue-themes.ts';
  import Icon from './Icon.svelte';
  import VoiceControls from './VoiceControls.svelte';
  import DictationWave from './DictationWave.svelte';

  /**
   * The one composer (docs/design-system.md, Composer), voice first, on Home, in chats, Spaces, Puck and New Chat:
   * files, the text field, then a toolbar with + (attach, or the caller's `menu` with attach), the caller's tools (the
   * model menu, folder chip), the caller's extras, the mic, and one main button: Talk while the draft is empty, the
   * send arrow once it has text (named Send, Post, Queue or Steer for screen readers), and Stop instead of Talk while
   * the caller's agent works (`onstop`), as in Amp's own box. Enter follows Amp's setting: "send" sends on Enter
   * (Shift+Enter adds a line, Cmd+Enter does the other action); "newline" adds a line on Enter and sends on Cmd+Enter.
   * `onsubmit(other)` gets true for the other action. `ontalk` replaces the call for Talk; `suggestion` fills on Tab.
   */
  let {
    text = $bindable(''),
    files = $bindable([]),
    placeholder = 'Message',
    label,
    screenCommand,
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
    menu,
    suggestion = '',
    onkey,
    ontalk,
    onstop,
    fieldId,
    fieldLabel,
    field = $bindable(),
  }: {
    text?: string;
    files?: Attachment[];
    placeholder?: string;
    label: string;
    screenCommand?: boolean;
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
    menu?: Snippet<[() => void]>;
    suggestion?: string;
    onkey?: (e: KeyboardEvent) => void;
    ontalk?: (from?: HTMLElement | null) => void;
    /** Set while the agent works: an empty box's main button stops it; text typed meanwhile is queued or steers. */
    onstop?: () => void;
    fieldId?: string;
    fieldLabel?: string;
    field?: HTMLTextAreaElement;
  } = $props();

  loadSettings();
  let picker: HTMLInputElement | undefined = $state();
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
  async function dictate(from?: HTMLElement | null) {
    if (FAKE_PREVIEW) return;
    if (recording.recording) await recording.stop();
    else if (!recording.busy && !recording.canRetry) await requestVoice('dictate', () => { if (disposed) return; void focusText(); return recording.start(); }, from);
  }
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  // Talk: why it cannot start here, or ''.
  const talkOff = $derived(FAKE_PREVIEW ? 'Voice is off in this preview' : callDisabled);
  const live = $derived(Boolean(voiceTarget && call.thread === voiceTarget.thread && call.target?.kind === voiceTarget.kind && inCall()));
  const stopFirst = $derived(Boolean(onstop) && !text.trim() && !files.length && !recording.busy && !recording.canRetry);
  // No Talk while any call is on: the call has its own controls (Clayton, 2026-12-09: Talk mid-call confused him).
  const talkFirst = $derived(!text.trim() && !files.length && !inCall() && !recording.busy && !recording.canRetry && Boolean(ontalk || voiceTarget));
  /** Talk, as the main button does (Home's Space key uses it too); `from` is the button pressed, where setup opens. */
  export async function talk(from?: HTMLElement | null) {
    if (!ontalk) return phone(from);
    if (recording.busy) await recording.stop();
    if (!disposed && !recording.error) ontalk(from);
  }
  /** True while a dictation is recording, transcribing or waiting for Retry; a caller's own send should wait. */
  export function busy() { return recording.busy || recording.canRetry; }
  const glyph = (n: string) => CUE_THEMES[cueTheme.id]?.glyphs?.[n] ?? CUE_GLYPHS[n];
  const menuId = `composer-menu-${Math.random().toString(36).slice(2)}`;
  let menuEl: HTMLElement | undefined = $state();
  const closeMenu = () => menuEl?.hidePopover();
  async function phone(from?: HTMLElement | null) {
    if (!voiceTarget || talkOff) return;
    const request = ++command;
    const target = { ...voiceTarget };
    if (recording.busy) await recording.stop();
    if (disposed || request !== command || recording.error || dictation.active) return;
    // Binding is not a send acknowledgement. The current composer owns the draft until send settles.
    await requestVoice('talk', () => (!disposed && request === command ? startCall(target, threadBound) : undefined), from);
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
    // A composer kept mounted on a hidden view (Home, a coordinator draft) leaves the shortcuts to the one on screen.
    if (!field?.getClientRects().length) return;
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.metaKey && e.shiftKey && !e.ctrlKey && e.code === 'KeyD') { e.preventDefault(); void dictate(); }
    else if (e.ctrlKey && e.shiftKey && !e.metaKey && e.code === 'Slash') { e.preventDefault(); if (inCall()) call.focus = true; else void talk(); } // mid-call it opens the call, never another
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
    onkey?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Tab' && !e.shiftKey && !text && suggestion) { e.preventDefault(); text = suggestion; onedit?.(); return; }
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    const mod = e.metaKey || e.ctrlKey;
    if (composerSettings.enterKey === 'newline' && !mod) return;
    e.preventDefault();
    void submit(composerSettings.enterKey === 'send' && mod);
  }
</script>

<svelte:window onkeydown={shortcut} />
{#snippet g(n: string)}<svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d={glyph(n)} /></svg>{/snippet}
<div class="composer" role="group" ondragover={(e) => e.preventDefault()} ondrop={(e) => (e.preventDefault(), addFiles(e.dataTransfer?.files ?? []))}>
  {#if voiceTarget}<VoiceControls target={voiceTarget} strip />{/if}
  {#if files.length}
    <ul class="files">
      {#each files as f, i}
        <li>{#if f.url}<img src={f.url} alt="" />{/if}<span>{f.name}</span><button class="icon" onclick={() => files.splice(i, 1)} aria-label="Remove {f.name}"><Icon name="close" size={12} /></button></li>
      {/each}
    </ul>
  {/if}
  <label class="cfield">
    <span class="visually-hidden">{fieldLabel ?? placeholder}</span>
    <!-- svelte-ignore a11y_autofocus -->
    <textarea id={fieldId} class="cin" class:tall class:sug={!text && Boolean(suggestion)} bind:this={field} bind:value={text} oninput={() => onedit?.()} onselect={() => { if (field?.selectionStart || field?.selectionEnd) onedit?.(); }} onkeydown={keydown} onpaste={paste} rows="2" placeholder={suggestion || placeholder} {autofocus}></textarea>
    {#if !text && suggestion}<kbd aria-hidden="true">Tab</kbd>{/if}
  </label>
  <div class="actions">
    <!-- One status that stays mounted, so screen readers hear each change of state. -->
    <span class="visually-hidden" role="status">{recording.recording ? 'Recording' : 'downloading' in recording && recording.downloading ? 'Downloading voice' : recording.preparing ? 'Starting dictation' : recording.transcribing ? 'Transcribing' : recording.canRetry ? 'Transcription failed' : ''}</span>
    {#if recording.recording}
      <!-- Recording, after Amp's own box: the waveform under a mic bubble, and Stop where the mic was. Stop adds the
           words to the draft; Esc discards the take. The buttons keep focus in the box, where the words land. -->
      <DictationWave level={recording.level} metered={!('metered' in recording) || recording.metered} glyph={glyph('mic')} />
      <button type="button" class="cb cmic dict-stop" onmousedown={(e) => e.preventDefault()} onclick={() => recording.stop()} aria-label="Stop dictation" title="Stop and add the words to your draft. Nothing is sent (Esc discards)">{@render g('stop')}</button>
    {:else if recording.busy || recording.canRetry}
      <span class="record-state">
        {#if 'downloading' in recording && recording.downloading}Downloading voice · about 2.8 GB, only once{#if !recording.transcribing}{' · '}<span class="clock">{clock(recording.elapsed)}</span>{/if}
        {:else if recording.preparing}{BROWSER_SPEECH ? 'Starting dictation…' : 'Starting the mic…'}
        {:else if recording.transcribing}{BROWSER_SPEECH ? 'Finishing…' : recording.readiness === 'starting' ? 'Loading voice, then transcribing…' : 'Transcribing…'}{/if}
      </span>
      <span class="grow"></span>
      {#if recording.canRetry}
        <button class="dict-btn" onmousedown={(e) => e.preventDefault()} onclick={discard} title="Discard this take. Your draft stays (Esc)">Discard</button>
        <button class="dict-btn" onclick={() => recording.retry()}>Retry</button>
      {:else if recording.transcribing}
        <!-- A take that waits, such as for the first download: Discard leaves without Esc. -->
        <button class="dict-btn" onmousedown={(e) => e.preventDefault()} onclick={discard} title="Discard this take. Your draft stays (Esc)">Discard</button>
      {:else}
        <!-- Starting, or the first download: Stop ends it, as the mic button would. -->
        <button type="button" class="cb cmic dict-stop" onmousedown={(e) => e.preventDefault()} onclick={() => recording.stop()} aria-label="Stop dictation" title="Stop (Esc)">{@render g('stop')}</button>
      {/if}
    {:else}
      {#if menu}
        <button type="button" class="cb cplus" aria-label="More actions" title="More actions" popovertarget={menuId}>{@render g('plus')}</button>
      {:else if attach && !FAKE_PREVIEW}
        <button type="button" class="cb cplus" onclick={() => picker?.click()} aria-label="Attach files" title="Attach files">{@render g('plus')}</button>
      {/if}
      {#if tools}<span class="ctools">{@render tools()}</span>{/if}
      <span class="grow"></span>
      {@render extra?.()}
      {#if voiceTarget && live}<VoiceControls target={voiceTarget} />{/if}
      <button type="button" class="cb cmic" onpointerenter={() => !FAKE_PREVIEW && prewarmVoice()} onclick={(e) => dictate(e.currentTarget)} disabled={FAKE_PREVIEW || inCall() || dictation.active || browserDictation.active} aria-label="Dictate" title={FAKE_PREVIEW ? 'Voice is off in this preview' : inCall() ? 'The call is using the mic' : BROWSER_SPEECH ? `Dictate · Dictation Type: ${parakeet.enabled ? 'More Accurate' : 'Built-In'} (⇧⌘D)` : 'Dictate (⇧⌘D)'}>{@render g('mic')}</button>
    {/if}
    {#if stopFirst}
      <button type="button" class="cb cgo stop" onclick={() => onstop?.()} aria-label="Stop" title="Stop the agent">{@render g('stop')}</button>
    {:else if talkFirst}
      <button type="button" class="cb cgo talk" onclick={(e) => talk(e.currentTarget)} disabled={!ontalk && Boolean(talkOff)} aria-label="Talk" title={(!ontalk && talkOff) || (voiceTarget?.kind === 'space' ? 'Talk in the Space · members see your words (⌃⇧/)' : 'Talk (⌃⇧/)')}>{@render g('talk')}<span class="lbl">Talk</span></button>
    {:else if screenCommand !== undefined}
      {#if screenCommand}<button type="button" class="text-btn" onclick={() => submit(false)} disabled={sendDisabled} {title}>{label}</button>{/if}
    {:else}
      <!-- A label ending in … ("Starting…") is a send in progress: the arrow turns into a spinner, since the word no longer shows. -->
      <button type="button" class="cb cgo send" onclick={(e) => submit(e.metaKey || e.ctrlKey)} disabled={sendDisabled} aria-label={voiceSending ? 'Sending…' : label} title={voiceSending ? 'Sending…' : title ?? label}>{#if voiceSending || label.endsWith('…')}<span class="spinner"></span>{:else}{@render g('send')}{/if}</button>
    {/if}
  </div>
  {#if attach && !FAKE_PREVIEW}<input type="file" multiple hidden bind:this={picker} onchange={(e) => (addFiles(e.currentTarget.files ?? []), (e.currentTarget.value = ''))} />{/if}
  {#if menu}
    <div id={menuId} class="cmenu" popover bind:this={menuEl} onbeforetoggle={(e) => { if (e.newState !== 'open' || !menuEl) return; const b = menuEl.parentElement?.querySelector('.cplus')?.getBoundingClientRect(); if (b) { menuEl.style.left = `${b.left}px`; menuEl.style.bottom = `${innerHeight - b.top + 10}px`; } }}>
      {#if attach && !FAKE_PREVIEW}<button class="citem" onclick={() => { closeMenu(); picker?.click(); }}>Attach Files</button>{/if}
      {@render menu(closeMenu)}
    </div>
  {/if}
  {#if recording.error}<p class="voice-error" role="alert">{recording.error}</p>{/if}
  {#if sendError}<p class="voice-error" role="alert">{sendError}</p>{/if}
  {#if recording.message && !recording.busy && !recording.canRetry}<p class="record-state note" role="status">{recording.message}</p>{/if}
</div>

<style>
  .composer { border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); padding: var(--sp-1) var(--sp-2) var(--sp-2); transition: border-color 0.12s, box-shadow 0.12s; }
  .composer:focus-within { border-color: var(--accent); }
  .cfield { display: flex; align-items: center; gap: var(--sp-2); }
  textarea { display: block; flex: 1; min-width: 0; border: 0; background: none; resize: none; padding: var(--sp-1); min-height: 44px; max-height: 40vh; field-sizing: content; line-height: 1.5; }
  textarea.tall { min-height: 96px; max-height: 50vh; }
  textarea:focus-visible { box-shadow: none; }
  textarea.sug::placeholder { color: var(--muted); }
  kbd { font: 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace; padding: 4px 6px; border: 1px solid var(--rule); border-radius: 4px; color: var(--muted); }
  .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; margin-top: 2px; }
  .ctools { display: flex; }
  .cb { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; height: 32px; min-width: 32px; padding: 0; border-color: transparent; border-radius: 16px; background: none; color: var(--muted); }
  .cb:hover:not(:disabled) { background: var(--hover); color: var(--fg); }
  .cb.cgo { padding: 0 12px 0 9px; margin-left: var(--sp-1); background: var(--fg); color: var(--bg); }
  .cb.cgo:hover:not(:disabled) { background: var(--fg); color: var(--bg); opacity: 0.85; }
  .cb.cgo:disabled { background: var(--bg-subtle); color: var(--faint); }
  /* Send and Stop are icon-only circles, as in Amp's box; Talk keeps its word. */
  .cb.cgo:is(.send, .stop) { padding: 0; width: 32px; }
  .cb.stop .pi path { fill: currentColor; }
  /* The theme's line weight in screen pixels, as every other icon. */
  .pi { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: var(--icon-stroke, 1.6); stroke-linecap: var(--ic, round); stroke-linejoin: var(--ij, round); }
  .pi path { vector-effect: non-scaling-stroke; }
  .cmenu { margin: 0; position: fixed; inset: auto; min-width: 230px; padding: 6px; background: var(--bg-raised); color: var(--fg); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  .cmenu :global(.citem) { display: block; width: 100%; height: auto; padding: 6px var(--sp-2); border: 0; border-radius: 4px; background: none; text-align: left; }
  .cmenu :global(.citem:hover), .cmenu :global(.citem:focus-visible) { background: var(--hover); }
  .record-state { color: var(--muted); font-size: var(--text-s); }
  .voice-error { color: var(--danger); font-size: var(--text-s); margin: var(--sp-2); }
  .record-state { display: inline-flex; align-items: center; gap: 6px; padding: 0 var(--sp-2); }
  p.record-state.note { display: block; margin: var(--sp-1) var(--sp-2) 0; padding: 0; }
  .clock { font-variant-numeric: tabular-nums; }
  .dict-btn { height: 32px; border-radius: 16px; }
  .cb.dict-stop { background: var(--bg-subtle); color: var(--fg); }
  .cb.dict-stop .pi { fill: currentColor; }
  .grow { flex: 1; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .files { list-style: none; margin: 0 0 var(--sp-1); padding: 0 var(--sp-1); display: flex; flex-wrap: wrap; gap: var(--sp-1); }
  .files li { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 2px 0 var(--sp-2); border-radius: var(--radius-s); background: var(--bg-subtle); font-size: var(--text-s); }
  .files img { height: 20px; border-radius: 3px; }
  .files .icon { width: 22px; height: 22px; }
</style>
