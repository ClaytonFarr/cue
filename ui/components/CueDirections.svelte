<script lang="ts">
  import { tick } from 'svelte';
  import type { CueDirectionView, CueLegView } from '../../server/cue-direction.ts';
  import { cueProjectStyle } from '../lib/cue-theme.svelte.ts';

  /** A split waiting for the person: same ID until sent, so a repeated Send cannot send twice. */
  export type CueSplit = { id: string; ask: string; text: string; corrects: string | null; why: string | null; legs: { destination: string; text: string }[] };
  type Work = { title: string; project: { id: string | null; name: string } | null };
  /** done: the ask is settled, so nothing more can be sent on it and no correction is offered. */
  let { split = $bindable(), directions, question, done = false, busy, work, onsend, oncancel, onleg, oncorrect }: {
    split: CueSplit | null; directions: CueDirectionView[]; question: string; done?: boolean; busy: boolean; work: (thread: string) => Work;
    onsend: () => void; oncancel: () => void; onleg: (operation: string, action: 'check' | 'cancel' | 'abandon') => void; oncorrect: (id: string) => void;
  } = $props();
  /** The server's limit per direction (CUE_MAX_LEGS in server/cue-direction.ts). */
  const MAX_LEGS = 8;
  // Words come from the operation journal's state only; no receipt is never shown as lost.
  const label = (l: CueLegView) => ({ reserved: l.archived ? 'Waiting: work archived or unavailable' : l.review ? 'Waiting for your review' : l.held ? 'Waiting behind your earlier direction' : 'Sending…', dispatching: 'Sending…', received: 'Received',
    unconfirmed: 'Not confirmed', cancelled: 'Not sent', missing: 'Delivery record unavailable' })[l.state];
  const when = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  /** Only the newest reply that went (or may still go) offers a correction; a correction after it, or a newer reply, takes its place. */
  const newest = $derived(directions.filter(d => d.legs.some(l => l.state !== 'cancelled')).at(-1)?.id);
  /** A reply sent as written to one piece of work reads as one sent message; a split to several shows each leg. */
  const single = (d: CueDirectionView) => d.legs.length === 1 && d.legs[0].text === d.text;
  /** A leg about to go, with nothing in its way: on a single reply its Don't Send sits on the status line, so the line doesn't jump when it goes. */
  const plain = (l: CueLegView) => l.state === 'reserved' && !l.archived && !l.review && !l.held;
</script>

{#snippet head(thread: string)}{@const w = work(thread)}{#if w.project}<span class="mk">{w.project.name}</span>{/if}<b>{w.title}</b>{/snippet}
{#snippet resolve(d: CueDirectionView, l: CueLegView)}
{#if l.state === 'unconfirmed' && l.look === 'absent'}<p class="leg-res">Cue read that work and your words are not there now. Marking it not sent lets later direction to this work go; it is never sent again. <button class="btn" aria-disabled={busy} onclick={() => !busy && onleg(l.operation, 'abandon')}>Mark Not Sent</button> <button class="btn quiet" aria-disabled={busy} onclick={() => !busy && onleg(l.operation, 'check')}>Check Again</button></p>
          {:else if l.state === 'unconfirmed'}<p class="leg-res">{l.look === 'queued' ? 'It is waiting in that work’s queue and goes in when the work is free.' : l.look === 'too-soon' ? 'Not in that work yet. Amp can take a while to list a message, so Cue waits 10 minutes and looks twice, minutes apart, before it can mark it not sent.' : 'It may still have arrived. Checking looks again without sending it twice.'} <button class="btn" aria-disabled={busy} onclick={() => !busy && onleg(l.operation, 'check')}>Check Again</button></p>
          {:else if l.state === 'reserved' && !(single(d) && plain(l))}<p class="leg-res">{l.archived ? 'This work, or the report it answers, is archived or no longer available. If the work is only archived, unarchive it in Amp and this goes by itself; otherwise, don’t send it.' : l.review ? 'The evidence for this work changed. It goes once you review the update.' : l.held ? 'It goes by itself once the earlier one is received.' : ''}<button class="btn quiet" aria-disabled={busy} onclick={() => !busy && onleg(l.operation, 'cancel')}>Don’t Send</button></p>
          {:else if l.state === 'received' && d.legs.some(o => o.state === 'unconfirmed')}<p class="leg-res quiet">Confirmed. Not resent.</p>{/if}
{/snippet}
{#snippet more(d: CueDirectionView)}{#if !done && d.id === newest}<p class="ho-more"><button class="text-btn" disabled={busy} title="Write a correction; it goes to the same work as a new message, after this one" onclick={() => oncorrect(d.id)}>Send a Correction</button></p>{/if}{/snippet}
{#each directions as d (d.id)}
  {#if single(d)}{@const l = d.legs[0]}
  <section class="handoff sent one" tabindex="-1" data-direction={d.id} aria-label="Your reply at {when(d.createdAt)}">
    <div class="leg one" data-leg={l.operation} data-state={l.state} tabindex="-1">
      <p class="msg">{d.text}</p>
      <p class="meta">{when(d.createdAt)} · to {work(l.destination).title}{d.corrects ? ' · Corrects your earlier reply' : ''} · <span class="st st-{l.state}" role="status">{label(l)}</span>{#if plain(l)}{' · '}<button class="text-btn" aria-disabled={busy} onclick={() => !busy && onleg(l.operation, 'cancel')}>Don’t Send</button>{/if}</p>
      {#if d.question && d.question !== question}<p class="meta">Answered an earlier version: “{d.question}”</p>{/if}
      {@render resolve(d, l)}
    </div>
    {@render more(d)}
  </section>
  {:else}
  <section class="handoff sent" tabindex="-1" data-direction={d.id} aria-label="Your direction at {when(d.createdAt)}">
    <p class="ho-you"><span>You said</span>“{d.text}”<small>{when(d.createdAt)}{d.corrects ? ' · Corrects your earlier direction' : ''}</small>{#if d.question && d.question !== question}<small class="earlier-q">Answered an earlier version: “{d.question}”</small>{/if}</p>
    <ol class="legs">
      {#each d.legs as l (l.operation)}
        <li class="leg" data-leg={l.operation} data-state={l.state} tabindex="-1" style={cueProjectStyle(work(l.destination).project?.id)}><div class="leg-h">{@render head(l.destination)}<span class="spacer"></span><span class="st st-{l.state}" role="status">{label(l)}</span></div>
          <p>{l.text}</p>
          {@render resolve(d, l)}
        </li>
      {/each}
    </ol>
    {@render more(d)}
  </section>
  {/if}
{/each}
{#if split && !done}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <section class="handoff" aria-label="Direction before sending" onkeydown={e => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); oncancel(); } }}>
    <p class="ho-you"><span>You</span>“{split.text}”</p>
    <h2>{split.corrects ? 'Here’s the correction' : 'Here’s how I’d hand this off'}</h2>
    {#if split.why}<p class="ho-why">{split.why} So you see it before it goes.</p>{/if}
    <ol class="legs">
      {#each split.legs as leg, i (leg.destination)}
        <li class="leg" style={cueProjectStyle(work(leg.destination).project?.id)}><div class="leg-h">{@render head(leg.destination)}<span class="spacer"></span>{#if split.legs.length > 1}<button class="text-btn" disabled={busy} onclick={async () => { split!.legs.splice(i, 1); await tick(); (document.querySelectorAll('.handoff:not(.sent) .leg-text')[Math.min(i, split!.legs.length - 1)] as HTMLElement | undefined)?.focus(); }}>Leave Out</button>{/if}</div>
          <textarea class="leg-text" rows="2" aria-label="Direction for {work(leg.destination).title}" disabled={busy} bind:value={leg.text}></textarea></li>
      {/each}
    </ol>
    {#if split.legs.length > MAX_LEGS}<p class="ho-why" role="status">Send to at most {MAX_LEGS} pieces of work at once. Leave out {split.legs.length - MAX_LEGS} more.</p>{/if}
    <div class="chips"><button class="btn primary" disabled={busy || split.legs.length > MAX_LEGS || split.legs.some(l => !l.text.trim())} onclick={onsend}>{split.legs.length === 1 ? 'Send' : split.legs.length === 2 ? 'Send Both' : `Send All ${split.legs.length}`}</button><button class="btn quiet" disabled={busy} onclick={oncancel}>Don’t Send</button></div>
  </section>
{/if}
