<script lang="ts">
  import { call, callStatus, endCall, inCall, stopSpeaking, toggleMute } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  let { current }: { current: string } = $props();
  const key = $derived(call.target ? `${call.target.kind}:${call.thread ?? ''}` : '');
</script>

{#if (inCall() || call.error) && call.target && current !== key && !call.focus}
  <div class="floating-call" aria-label="Active call">
    <!-- The title opens Talk mode again; the call's chat is one step further, from Talk mode. -->
    <button class="ghost title" onclick={() => (call.focus = true)} title="Open Talk mode">{call.target.title}</button>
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
  .title { max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  span { color: var(--muted); font-size: var(--text-s); }
  .end { color: var(--danger); }
</style>
