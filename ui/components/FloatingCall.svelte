<script lang="ts">
  import { call, callStatus, endCall, flyFrom, inCall, stopSpeaking, toggleMute } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  import { puck } from '../lib/puck.svelte.ts';
  import puckArt from '../assets/puck.webp';
  let { current }: { current: string } = $props();
  const key = $derived(call.target ? `${call.target.kind}:${call.thread ?? ''}` : '');
</script>

{#if (inCall() || call.error) && call.target && current !== key && !call.focus}
  <div class="floating-call" aria-label="Active call">
    <!-- The title opens Talk mode again; the call's chat is one step further, from Talk mode. -->
    <!-- Talk mode's Puck lands here when minimized and flies back from here (TalkMode.svelte, fly). -->
    <button class="ghost title" onclick={(e) => { flyFrom.rect = e.currentTarget.querySelector('.fc-puck')?.getBoundingClientRect() ?? null; call.focus = true; }} title="Open Talk mode"><img class="fc-puck" src={puck.settings?.avatar.image || puckArt} alt="" />{call.target.title}</button>
    <span role={call.error ? 'alert' : 'status'}>{callStatus()}</span>
    {#if inCall()}
    <button class="icon" aria-label={call.muted ? 'Unmute' : 'Mute'} aria-pressed={call.muted} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} /></button>
    {#if call.state === 'speaking'}<button class="icon" aria-label="Stop Talking" title="Stop Talking" onclick={stopSpeaking}><Icon name="stop" /></button>{/if}
    <button class="end" onclick={() => endCall()}>End</button>
    {:else}<button onclick={() => { call.error = null; }}>Dismiss</button>{/if}
  </div>
{/if}

<style>
  .floating-call { align-self: flex-end; flex-shrink: 0; margin: var(--sp-2); display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); max-width: min(560px, calc(100% - 16px)); padding: var(--sp-2); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  .title { display: inline-flex; align-items: center; gap: var(--sp-2); max-width: 232px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fc-puck { width: 24px; height: 24px; object-fit: contain; flex-shrink: 0; }
  span { color: var(--muted); font-size: var(--text-s); }
  .end { color: var(--danger); }
</style>
