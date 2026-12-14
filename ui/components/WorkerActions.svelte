<script lang="ts">
  let { destination, draft, locked, correcting, ask, answer, ambiguous, review }: {
    destination: string;
    draft: string;
    locked: boolean;
    correcting: boolean;
    ask?: () => void;
    answer?: () => void;
    ambiguous?: boolean;
    review?: boolean;
  } = $props();
  const question = $derived(draft.trim().endsWith('?'));
</script>

<div class="worker-actions" role="group" aria-label={`Send to ${destination}`}>
  <span>To <b>{destination}</b>
    {#if draft.trim()}
      {#if ambiguous} · Write the full question or instruction
      {:else if review} · Review before sending
      {:else if question && ask} · Keeps this decision open
      {:else if !answer} · End your question with “?”
      {:else if question} · Write the correction as a statement
      {:else if !correcting} · Answer to remove from Needs You, or add “?” to ask{/if}
    {/if}
  </span>
  {#if ask}
    <button type="button" class="btn ask-worker" disabled={locked || !question || ambiguous} onclick={ask}
      aria-label={`${review ? 'Review question for' : correcting ? 'Correct question for' : 'Ask Worker:'} ${destination}`}>{review ? 'Review Question' : correcting ? 'Correct Question' : 'Ask Worker'}</button>
  {/if}
  {#if answer}
    <button type="button" class="btn send-work" disabled={locked || question || ambiguous} onclick={answer}
      aria-label={`${review ? 'Review answer for' : correcting ? 'Send correction to' : 'Send answer to'} ${destination}`}>{review ? 'Review Answer' : correcting ? 'Send Correction' : 'Send Answer'}</button>
  {/if}
</div>

<style>
  .worker-actions { order:1; flex-basis:100%; display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:6px; min-width:0; margin-top:4px; padding-top:8px; border-top:1px solid var(--rule); }
  span { flex:1 1 220px; text-align:left; overflow-wrap:anywhere; color:var(--muted); font-size:var(--text-s); }
  b { color:var(--fg); }
  button { flex:none; }
</style>
