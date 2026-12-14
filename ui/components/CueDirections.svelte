<script lang="ts">
  import type { CueDirectionView, CueLegView } from '../../server/cue-direction.ts';
  import { deliveryHold, deliveryLabel, receiptExplanation } from '../lib/coordinator.ts';
  import { cueProjectStyle } from '../lib/cue-theme.svelte.ts';

  /** One exact reply waiting for confirmation. Keep its ID until sent. */
  export type CueSplit = {
    id: string; ask: string; text: string; corrects: string | null; why: string | null;
    generation: string; revision: number;
    legs: { destination: string; text: string }[]; evidence: string; questionOnly: boolean; preserveDraft: boolean;
  };
  type Work = { title: string; project: { id: string | null; name: string } | null };
  let { split, direction: d, directions, question, done = false, busy, pending, canCorrect, preview, work, onsend, oncancel, onleg, oncorrect }: {
    direction?: CueDirectionView;
    preview: { generation: string; revision: number; ask: string; destination: string; draft: string } | null;
    pending: boolean; canCorrect: string | null;
    split: CueSplit | null; directions: CueDirectionView[]; question: string; done?: boolean; busy: boolean; work: (thread: string) => Work;
    onsend: () => void; oncancel: () => void; onleg: (operation: string, action: 'cancel' | 'dismiss') => void; oncorrect: (id: string) => void;
  } = $props();

  const label = (l: CueLegView) => ({
    reserved: deliveryHold(l) || 'Sending…',
    dispatching: 'Sending…', received: 'Received', unconfirmed: 'Uncertain',
    cancelled: l.notSent ? 'Not Sent' : 'Cancelled', missing: 'Delivery record unavailable',
  })[l.state];
  const when = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const single = (d: CueDirectionView) => d.legs.length === 1 && d.legs[0].text === d.text;
  const plain = (l: CueLegView) => l.state === 'reserved' && !deliveryHold(l);
</script>

{#snippet head(thread: string)}{@const w = work(thread)}{#if w.project}<span class="mk">{w.project.name}</span>{/if}<b>{w.title}</b>{/snippet}
{#snippet status(l: CueLegView)}
  <span class="st st-{l.state}" role="status">{label(l)}{l.queued ? ' · Queued' : ''}</span>
{/snippet}
{#snippet resolve(d: CueDirectionView, l: CueLegView)}
  {@const explanation = receiptExplanation(l, d.questionOnly)}
  {#if explanation}<p class="leg-res" role="status">{explanation}.</p>{/if}
  {#if l.notice}
    <p class="leg-res" role="status">
      {#if !explanation}{l.notSent ? 'Cue couldn’t find this message in the queue or history.' : 'Cue still can’t confirm delivery.'}{/if}
      Sending it again could create a duplicate.
      <button class="btn quiet" disabled={busy} onclick={() => onleg(l.operation, 'dismiss')}>Dismiss</button>
    </p>
  {/if}
  {#if l.state === 'reserved' && !(single(d) && plain(l))}
    <p class="leg-res">
      {#if !single(d)}This earlier handoff won’t be forwarded.
      {:else if l.archived}The work is archived or unavailable.
      {:else if l.review && d.corrects && directions.find(p => p.id === d.corrects)?.legs.some(p => p.review || p.state === 'cancelled')}This correction depends on an earlier reply that can’t go through. Discard the correction before writing a new reply.
      {:else if l.review}Cue can’t verify this reply against the current evidence. Choose Don’t Send to discard it before writing a new reply.
      {:else if l.held}Cue is waiting to confirm it’s safe to send this message in order.{/if}
      <button class="btn quiet" disabled={busy} onclick={() => onleg(l.operation, 'cancel')}>Don’t Send</button>
    </p>
  {/if}
{/snippet}
{#if d}
  {#if single(d)}{@const l = d.legs[0]}
    <section class="handoff sent one" tabindex="-1" data-direction={d.id} aria-label="Your reply at {when(d.createdAt)}">
      <div class="leg one" data-leg={l.operation} data-state={l.state} tabindex="-1">
        <p class="msg">{d.text}</p>
        <p class="meta">{when(d.createdAt)} · {deliveryLabel(l, d.questionOnly)} {work(l.destination).title}{d.corrects ? ' · Corrects your earlier reply' : ''} · {@render status(l)}{#if plain(l)}{' · '}<button class="text-btn" disabled={busy} onclick={() => onleg(l.operation, 'cancel')}>Don’t Send</button>{/if}</p>
        {#if d.question && d.question !== question}<p class="meta">About an earlier version: “{d.question}”</p>{/if}
        {@render resolve(d, l)}
      </div>
      {#if !done && canCorrect === d.id}
        <p class="ho-more"><button class="text-btn" disabled={busy} title="Write a correction; it goes to the same work as a new message, after this one" onclick={() => oncorrect(d.id)}>{d.questionOnly ? 'Correct Question' : 'Send a Correction'}</button></p>
      {/if}
    </section>
  {:else}
    <section class="handoff sent" tabindex="-1" data-direction={d.id} aria-label="Your direction at {when(d.createdAt)}">
      <p class="ho-you"><span>You said</span>“{d.text}”<small>{when(d.createdAt)}{d.corrects ? ' · Corrects your earlier direction' : ''}</small>{#if d.question && d.question !== question}<small class="earlier-q">About an earlier version: “{d.question}”</small>{/if}</p>
      <ol class="legs">
        {#each d.legs as l (l.operation)}
          <li class="leg" data-leg={l.operation} data-state={l.state} tabindex="-1" style={cueProjectStyle(work(l.destination).project?.id)}>
            <div class="leg-h">{@render head(l.destination)}<span class="spacer"></span>{@render status(l)}</div>
            <p>{l.text}</p>
            {@render resolve(d, l)}
          </li>
        {/each}
      </ol>
    </section>
  {/if}
{/if}
{#if split && !done}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <section class="handoff" aria-label="Direction before sending" onkeydown={e => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); oncancel(); } }}>
    {#if preview && split.generation === preview.generation && split.revision === preview.revision && split.ask === preview.ask
      && split.legs.length === 1 && split.legs[0]?.destination === preview.destination && split.legs[0].text === split.text
      && typeof split.text === 'string' && (split.preserveDraft === true || split.text === preview.draft) && split.evidence}
      <h2>{split.corrects ? 'Correction to' : split.questionOnly ? 'Question to' : 'Reply to'} {@render head(split.legs[0].destination)}</h2>
      <p class="ho-you" style="white-space:pre-wrap">{split.text}</p>
      {#if split.why}<p class="ho-why">{split.why}</p>{/if}
      <div class="chips"><button class="btn primary" disabled={busy || pending || !split.text.trim()} onclick={onsend}>Send</button><button class="btn quiet" disabled={busy} onclick={oncancel}>Don’t Send</button></div>
    {:else}
      <p class="ho-why" role="status">This handoff is out of date. Review your reply before sending it to the work that asked.</p>
      <button class="btn quiet" disabled={busy} onclick={oncancel}>Don’t Send</button>
    {/if}
  </section>
{/if}
