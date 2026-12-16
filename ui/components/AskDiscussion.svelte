<script lang="ts">
  import { onDestroy, onMount, untrack, tick } from 'svelte';
  import { api } from '../lib/api.ts';
  import { browserSpeech, speak, stopSpeech } from '../lib/browser-speech.svelte.ts';
  import type { Character, Exchange } from '../../server/discussions.ts';

  let { ask, busy, quote, onexpire }: { ask: string; busy: boolean; quote: { turn: string; question: string } | null; onexpire: () => void } = $props();
  type Permission = { token: string; allow: boolean };
  let history = $state<{ turns: Exchange[]; provider: string; character: Character; uncertain: string | null; permission: Permission }>();
  let changing = $state(false);
  let refresh = $state(0);
  onMount(() => {
    const reload = () => { onexpire(); history = undefined; refresh++; };
    window.addEventListener('cue-agent-changed', reload);
    return () => window.removeEventListener('cue-agent-changed', reload);
  });
  async function changeAccess() {
    if (!history || changing) return;
    const { token, allow } = history.permission;
    onexpire();
    changing = true;
    try {
      await api<Permission>(`cue/discussion/${ask}/permission`, { token, allow: !allow });
      refresh++;
    } catch {
      history = undefined;
      unavailable = true;
    } finally { changing = false; }
  }
  let unavailable = $state(false);
  let submitted = false;
  $effect(() => {
    void refresh;
    if (busy) { submitted = true; return; }
    let active = true;
    // The parent keys this instance by ask. Unrelated snapshots must not reload its history.
    void untrack(() => api(`cue/discussion/${ask}`)).then(async value => {
      if (!active) return;
      history = value;
      unavailable = false;
      await tick();
      if (active && submitted) document.querySelector('[data-discussion]:last-of-type')?.scrollIntoView({ block: 'nearest' });
      submitted = false;
    }).catch(() => { if (active) { history = undefined; unavailable = true; } });
    return () => { active = false; };
  });
  onDestroy(() => { if (browserSpeech.key?.startsWith(`ask:${ask}:`)) stopSpeech(); });
</script>

{#if unavailable}<p class="reason" role="status">Discussion unavailable. <button class="text-btn" onclick={() => refresh++}>Check Again</button></p>{/if}
{#if history}
  {#each history.turns as turn, i}
    {@const key = `ask:${ask}:${i}`}
    {@const reply = quote && quote.turn === turn.quoteTurn ? quote.question : turn.reply}
    {@const playing = browserSpeech.key === key && browserSpeech.speaking}
    <section class="handoff" aria-label="Discussion" data-discussion>
      <p class="msg">{turn.text}</p>
      <p class="meta">{#if turn.name !== 'Puck'}<span class="mono" aria-hidden="true">{turn.name.slice(0, 1).toUpperCase()}</span>{/if}{turn.name}{#if turn.provider !== turn.name} · {turn.provider ?? history.provider}{/if} · Nothing sent to the worker</p>
      <p class="msg">{reply.replace(/^---\s*(?:\*\*ANSWER\*\*\s*)?/, '').replace(/\*\*([^*]+)\*\*/g, '$1')}</p>
      <button class="text-btn" onclick={() => playing ? stopSpeech() : speak(reply, key, history?.character?.voice)}>{playing ? 'Stop' : 'Read Aloud'}</button>
      {#if browserSpeech.key === key && browserSpeech.error}<p role="alert">{browserSpeech.error}</p>{/if}
    </section>
  {/each}
  {#if history.turns.length}
    <p class="reason" role="status">
      {history.provider} · {history.permission.allow ? 'Discussion history' : 'History access revoked'}
      <button class="text-btn" disabled={changing || (busy && !history.permission.allow)} onclick={changeAccess}>{history.permission.allow ? 'Revoke Access' : 'Restore Access'}</button>
    </p>
  {/if}
  {#if history.uncertain}
    <p class="reason" role="status">Discussion reply uncertain. Cue won’t resend. <a href={`https://ampcode.com/threads/${history.uncertain}`} target="_blank" rel="noreferrer">Open in Amp</a></p>
  {/if}
{/if}

<style>
  .mono { display: inline-grid; place-items: center; width: 1.6em; height: 1.6em; border: 1px solid currentColor; border-radius: 50%; margin-right: .5em; }
</style>
