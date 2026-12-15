<script lang="ts">
  import type { CueDirectionView, CueLegView } from '../../server/cue-direction.ts';
  import { cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { markdown } from '../lib/markdown.ts';

  /** Keep a pending send's ID across a lost response or reload. */
  export type CueSplit = { id: string; intent: CueDirectionView['intent']; ask: string; text: string; corrects: string | null; legs: { destination: string; text: string }[] };
  type Work = { title: string; project: { id: string | null; name: string } | null };
  /** done: the ask is settled, so nothing more can be sent on it and no correction is offered. */
  let { split = $bindable(), directions, question, done = false, busy, work, onsend, oncancel, onleg, oncorrect }: {
    split: CueSplit | null; directions: CueDirectionView[]; question: string; done?: boolean; busy: boolean; work: (thread: string) => Work;
    onsend: () => void; oncancel: () => void; onleg: (operation: string, action?: 'cancel' | 'approve') => void; oncorrect: (id: string) => void;
  } = $props();
  // Words come from the operation journal's state only; no receipt is never shown as lost.
  const label = (l: CueLegView) => ({ reserved: l.archived ? 'Waiting: work archived or unavailable' : l.review ? 'Waiting for your review' : l.approval ? 'Correction held' : l.held ? 'Waiting behind your earlier direction' : 'Sending…', dispatching: 'Sending…', received: 'Received',
    unconfirmed: l.uncertain ? 'Uncertain' : 'Checking delivery…', cancelled: 'Not Sent', missing: 'Delivery record unavailable' })[l.state];
  const when = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  /** Only the newest reply that went (or may still go) offers a correction; a correction after it, or a newer reply, takes its place. */
  const newest = $derived(directions.filter(d => d.intent !== 'ask-worker' && d.legs.some(l => l.state !== 'cancelled')).at(-1)?.id);
  /** A reply sent as written to one piece of work reads as one sent message; a split to several shows each leg. */
  const single = (d: CueDirectionView) => d.legs.length === 1 && d.legs[0].text === d.text;
  /** A leg about to go, with nothing in its way: on a single reply its Don't Send sits on the status line, so the line doesn't jump when it goes. */
  const plain = (l: CueLegView) => l.state === 'reserved' && !l.archived && !l.review && !l.held;
</script>

{#snippet head(thread: string)}{@const w = work(thread)}{#if w.project}<span class="mk">{w.project.name}</span>{/if}<b>{w.title}</b>{/snippet}
{#snippet resolve(d: CueDirectionView, l: CueLegView)}
  {#if l.uncertain && !done}
    <p class="leg-res" role="status">Sending again may make this work act twice. Cue will keep checking.</p>
  {:else if l.state === 'reserved' && !(single(d) && plain(l))}
    <p class="leg-res">
      {#if l.archived}This work or its source is unavailable.
      {:else if l.review}Review the changed evidence first.
      {:else if l.approval && !done}
        <span style="flex-basis: 100%">Your correction could arrive without the original reply.</span>
        <button class="btn primary" disabled={busy} onclick={() => onleg(l.operation, 'approve')}>Send Correction Anyway</button>
      {:else if l.held && !done}This waits until Cue settles your earlier delivery.{/if}
      <button class="btn quiet" aria-disabled={busy} onclick={() => !busy && onleg(l.operation)}>Don’t Send</button>
    </p>
  {:else if l.reply}
    <p class="meta">Worker reply</p><div class="md">{@html markdown(l.reply)}</div>
  {/if}
{/snippet}
{#snippet more(d: CueDirectionView)}{#if !done && d.id === newest && !d.legs.some(l => l.approval)}<p class="ho-more"><button class="text-btn" disabled={busy} title="Write a correction; it goes to the same work as a new message, after this one" onclick={() => oncorrect(d.id)}>Send a Correction</button></p>{/if}{/snippet}
{#each directions as d (d.id)}
  {#if single(d)}{@const l = d.legs[0]}
  <section class="handoff sent one" tabindex="-1" data-direction={d.id} aria-label="Your reply at {when(d.createdAt)}">
    <div class="leg one" data-leg={l.operation} data-state={l.state} tabindex="-1">
      {#if d.intent === 'ask-worker'}<p class="meta">Ask Worker · Not an answer</p>{/if}
      <p class="msg">{d.text}</p>
      <p class="meta">{when(d.createdAt)} · to {work(l.destination).title}{d.corrects ? ' · Corrects your earlier reply' : ''} · <span class="st st-{l.state}" role="status">{label(l)}</span>{#if plain(l)}{' · '}<button class="text-btn" aria-disabled={busy} onclick={() => !busy && onleg(l.operation)}>Don’t Send</button>{/if}</p>
      {#if d.question && d.question !== question}<p class="meta">{d.intent === 'ask-worker' ? 'Asked about' : 'Answered'} an earlier version: “{d.question}”</p>{/if}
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
  <section class="handoff" aria-label="Pending delivery">
    <p class="ho-you">{split.text}</p>
    <div class="chips">
      {#if split.legs.length === 1 && split.legs[0].text === split.text}<button class="btn primary" disabled={busy} onclick={onsend}>{split.intent === 'ask-worker' ? 'Ask Worker' : 'Answer'}</button>{/if}
      <button class="btn quiet" disabled={busy} onclick={oncancel}>Keep Draft</button>
    </div>
  </section>
{/if}
