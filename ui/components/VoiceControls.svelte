<script lang="ts">
  import { BROWSER_SPEECH } from '../lib/api.ts';
  import { call, callLabels, endCall, inCall, setMode, toggleMute, type CallTarget } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  let { target, strip = false, disabled = '', oncall }: { target: CallTarget; strip?: boolean; disabled?: string; oncall: () => void } = $props();
  const here = $derived(call.thread === target.thread && call.target?.kind === target.kind);
  const live = $derived(here && inCall());
</script>

{#if strip}
  {#if live}
    <div class="call-strip" role="status">
      <div class="state">{call.muted ? "Muted · the agent can't hear you" : callLabels[call.state]}</div>
      {#if target.kind === 'space'}<div class="caption">Talking in the Space · members see your words</div>{/if}
      {#each call.lines.slice(-2) as line}<div class="caption"><span>{line.who === 'you' ? 'You' : 'Agent'}</span>{line.text}</div>{/each}
    </div>
  {/if}
  {#if here && call.error}<p class="error" role="alert">{call.error}</p>{/if}
{:else if live}
  {#if call.state !== 'preparing' && call.state !== 'connecting'}
    <!-- The browser call reads the final answer in full: no local model condenses it. -->
    {#if !BROWSER_SPEECH}<button class="ghost" onclick={() => setMode(call.mode === 'condensed' ? 'verbatim' : 'condensed')} title="Change spoken rendering; the full reply stays in the chat">{call.mode === 'condensed' ? 'Condensed' : 'Verbatim'}</button>{/if}
    <button class="ghost" aria-pressed={call.muted} onclick={toggleMute}><Icon name="mic-off" />{call.muted ? 'Unmute' : 'Mute'}</button>
  {/if}
  <button class="end" onclick={() => endCall()}><Icon name="hangup" />End</button>
{:else}
  <button onclick={oncall} disabled={Boolean(disabled)} title={disabled || (target.kind === 'space' ? 'Call the Space · members see your words (⌃⇧/)' : 'Call (⌃⇧/)')}><Icon name="call" />Call</button>
{/if}

<style>
  .call-strip { padding: var(--sp-1) var(--sp-2) var(--sp-2); margin-bottom: var(--sp-1); border-bottom: 1px solid var(--rule); font-size: var(--text-s); }
  .state { color: var(--accent); }
  .caption { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
  .caption span { display: inline-block; width: 3.5em; color: var(--faint); }
  .end { color: var(--danger); }
  .error { color: var(--danger); margin: var(--sp-1) var(--sp-2); }
</style>
