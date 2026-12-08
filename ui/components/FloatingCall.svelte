<script lang="ts">
  import { call, callLabels, endCall, inCall, toggleMute, type CallTarget } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  let { current, onopen }: { current: string; onopen: (target: CallTarget) => void } = $props();
  const key = $derived(call.target ? `${call.target.kind}:${call.thread ?? ''}` : '');
</script>

{#if (inCall() || call.error) && call.target && current !== key}
  <div class="floating-call" aria-label="Active call">
    <button class="ghost title" onclick={() => call.target && onopen(call.target)}>{call.target.title}</button>
    <span role={call.error ? 'alert' : 'status'}>{call.error || (call.muted ? 'Muted' : callLabels[call.state])}</span>
    {#if inCall()}
    <button class="icon" aria-label={call.muted ? 'Unmute' : 'Mute'} aria-pressed={call.muted} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} /></button>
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
