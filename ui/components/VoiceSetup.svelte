<script lang="ts">
  import { tick } from 'svelte';
  import { BROWSER_SPEECH } from '../lib/api.ts';
  import { parakeet } from '../lib/browser-stt.svelte.ts';
  import { acceptVoiceSetup, closeVoiceSetup, openVoiceSettings, setupText, voiceSetup } from '../lib/voice-setup.svelte.ts';

  /** The first-use voice panel (lib/voice-setup.svelte.ts), beside the mic or Talk button that opened it. */
  let panel: HTMLElement | undefined = $state();
  let width = $state(innerWidth), height = $state(innerHeight);
  const text = $derived(setupText(voiceSetup));
  const downloading = $derived(voiceSetup.phase === 'downloading');
  const percent = $derived(Number.parseFloat(parakeet.progress));
  const progress = $derived(voiceSetup.words === 'parakeet' && parakeet.progress
    ? `${voiceSetup.progress.replace(/…$/, '')} · ${parakeet.progress}` : voiceSetup.progress);
  const fraction = $derived(voiceSetup.words === 'parakeet' && parakeet.progress ? (Number.isFinite(percent) ? percent / 100 : null) : voiceSetup.fraction);
  // Above the button when there is room (the composer sits at the bottom), else below; kept inside the window.
  const place = $derived.by(() => {
    const a = voiceSetup.anchor, w = Math.min(360, width - 16);
    if (!a) return `left: ${(width - w) / 2}px; top: 30vh; width: ${w}px; max-height: 60vh`;
    const left = Math.max(8, Math.min(width - w - 8, a.left + a.width / 2 - w / 2));
    return a.top > height - a.bottom
      ? `left: ${left}px; bottom: ${height - a.top + 8}px; width: ${w}px; max-height: ${a.top - 16}px`
      : `left: ${left}px; top: ${a.bottom + 8}px; width: ${w}px; max-height: ${height - a.bottom - 16}px`;
  });
  $effect(() => {
    // Again when the phase changes: the button that was focused (Download, Try Again) is gone.
    if (voiceSetup.purpose && voiceSetup.phase) void tick().then(() => (panel?.querySelector<HTMLElement>('button.primary') ?? panel?.querySelector<HTMLElement>('.actions button'))?.focus());
  });
  function outside(e: PointerEvent) {
    if (voiceSetup.purpose && panel && !panel.contains(e.target as Node)) closeVoiceSetup();
  }
</script>

<svelte:window onpointerdown={outside} bind:innerWidth={width} bind:innerHeight={height} />

{#if voiceSetup.purpose}
  <div class="voice-setup" role="dialog" tabindex="-1" aria-labelledby="voice-setup-title" bind:this={panel} style={place}
    onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeVoiceSetup(); } }}>
    <div class="head"><h2 id="voice-setup-title">{text.title}</h2>{#if BROWSER_SPEECH}<button class="link" onclick={openVoiceSettings}>Voice Settings</button>{/if}</div>
    {#if downloading}
      <p role="status">{progress}</p>
      <progress max="1" value={fraction ?? undefined}></progress>
    {:else}
      <p>{text.body}</p>
      {#if voiceSetup.phase === 'error'}<p class="error" role="alert">{voiceSetup.error}</p>{/if}
    {/if}
    <div class="actions">
      <button onclick={() => closeVoiceSetup()}>{downloading ? 'Hide' : 'Not Now'}</button>
      {#if voiceSetup.phase === 'offer' || voiceSetup.phase === 'error'}
        <button class="primary" onclick={acceptVoiceSetup}>{voiceSetup.phase === 'error' ? 'Try Again' : text.action}</button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .voice-setup { position: fixed; overflow: auto; z-index: 70; box-sizing: border-box; padding: var(--sp-4); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); background: var(--bg-raised); color: var(--fg); box-shadow: var(--shadow-pop); }
  .head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); margin: 0 0 var(--sp-1); }
  h2 { font-size: var(--text-m); font-weight: var(--weight-medium); margin: 0; }
  .head .link { font-size: var(--text-s); }
  p { margin: 0 0 var(--sp-3); color: var(--muted); }
  p.error { color: var(--danger); }
  progress { display: block; width: 100%; height: 4px; margin: 0 0 var(--sp-3); appearance: none; border: 0; border-radius: 2px; background: var(--rule); overflow: hidden; }
  progress::-webkit-progress-bar { background: var(--rule); }
  progress::-webkit-progress-value { background: var(--accent-fill); }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); }
</style>
