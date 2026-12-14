<script lang="ts">
  import { call, callFocus, callStatus, dock, endCall, flyFrom, inCall, toggleMute } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  import { puck } from '../lib/puck.svelte.ts';
  import puckArt from '../assets/puck.webp';
  let { current }: { current: string } = $props();
  // A Puck call names the ask it is on, not "Puck": his picture already says who (Clayton, 2026-12-09).
  const title = $derived(call.target?.kind === 'coordinator' ? callFocus()?.title || 'Cue' : call.target?.kind === 'puck' ? callFocus()?.title ?? '' : call.target?.title ?? '');
  const key = $derived(call.target ? `${call.target.kind}:${call.thread ?? ''}` : '');
</script>

{#if (inCall() || call.error) && call.target && current !== key && !call.focus && !dock.home}
  <div class="floating-call" aria-label="Active call">
    <!-- The title opens Talk mode again; the call's chat is one step further, from Talk mode. -->
    <!-- Talk mode's Puck lands here when minimized and flies back from here (TalkMode.svelte, fly). -->
    <button class="ghost title" onclick={(e) => { flyFrom.rect = e.currentTarget.querySelector('.fc-puck')?.getBoundingClientRect() ?? null; call.focus = true; }} title="Open Talk mode" aria-label={title ? undefined : 'Open Talk mode'}>
      <img class="fc-puck" src={puck.settings?.avatar.image || puckArt} alt=""
        onerror={e => { if (e.currentTarget.getAttribute('src') !== puckArt) e.currentTarget.setAttribute('src', puckArt); }} />
      {#if title}<span class="name">{title}</span>{/if}
    </button>
    <span role={call.error ? 'alert' : 'status'}>{callStatus()}</span>
    {#if inCall()}
    <button class="icon" aria-label={call.muted ? 'Unmute' : 'Mute'} aria-pressed={call.muted} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} /></button>
    <button class="end" onclick={() => endCall()}>End</button>
    {:else}<button onclick={() => { call.error = null; }}>Dismiss</button>{/if}
  </div>
{/if}

<style>
  .floating-call { align-self: flex-end; flex-shrink: 0; margin: var(--sp-2); display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); max-width: min(560px, calc(100% - 16px)); padding: var(--sp-2); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  .title { display: inline-flex; align-items: center; gap: var(--sp-2); max-width: 232px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name { overflow: hidden; text-overflow: ellipsis; color: var(--fg); font-size: var(--text-m); }
  .fc-puck { width: 24px; height: 24px; object-fit: contain; flex-shrink: 0; }
  span { color: var(--muted); font-size: var(--text-s); }
  .end { color: var(--danger); }
</style>
