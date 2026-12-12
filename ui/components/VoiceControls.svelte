<script lang="ts">
  import { BROWSER_SPEECH } from '../lib/api.ts';
  import { call, callStatus, endCall, inCall, setMode, toggleMute, type CallTarget } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  /** The live call's strip (its state and a way back to Talk mode) above the field, or its Mute and End beside Talk. Talk itself is the composer's main button. */
  let { target, strip = false }: { target: CallTarget; strip?: boolean } = $props();
  const here = $derived(call.thread === target.thread && call.target?.kind === target.kind);
  const live = $derived(here && inCall());
</script>

{#if strip}
  {#if live}
    <!-- The chat shows every turn as it is sent and answered, so the strip shows only the state and the way back. -->
    <div class="call-strip">
      <span class="state" role="status">{call.muted ? "Muted · the agent can't hear you" : callStatus()}</span>
      {#if target.kind === 'space'}<span class="caption">Members see your words</span>{/if}
      <span class="grow"></span>
      <button class="link" onclick={() => (call.focus = true)}>Talk Mode</button>
    </div>
  {/if}
  {#if here && call.error}<p class="error" role="alert">{call.error}</p>{/if}
{:else if live}
  {#if call.state !== 'preparing' && call.state !== 'connecting'}
    <!-- The browser call reads the final answer in full: no local model condenses it. -->
    {#if !BROWSER_SPEECH && call.shortening && target.kind !== 'coordinator'}<button class="ghost" onclick={() => setMode(call.mode === 'condensed' ? 'verbatim' : 'condensed')} title="Change spoken rendering; the full reply stays in the chat">{call.mode === 'condensed' ? 'Condensed' : 'Verbatim'}</button>{/if}
    <button class="ghost" aria-pressed={call.muted} onclick={toggleMute}><Icon name="mic-off" />{call.muted ? 'Unmute' : 'Mute'}</button>
  {/if}
  <button class="end" onclick={() => endCall()}><Icon name="hangup" />End</button>
{/if}

<style>
  .call-strip { display: flex; align-items: baseline; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2) var(--sp-2); margin-bottom: var(--sp-1); border-bottom: 1px solid var(--rule); font-size: var(--text-s); }
  .grow { flex: 1; }
  .state { color: var(--accent); }
  .caption { color: var(--muted); }
  .end { color: var(--danger); }
  .error { color: var(--danger); margin: var(--sp-1) var(--sp-2); }
</style>
