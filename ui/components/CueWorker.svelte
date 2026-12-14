<script lang="ts">
  import type { CueWorker } from '../../server/cue-worker.ts';
  import type { CoordinatorRead } from '../lib/coordinator.ts';
  import { api } from '../lib/api.ts';

  let { read, receipts, reload, openThread }: { read: CoordinatorRead; receipts: ReturnType<CueWorker['view']>; reload: () => Promise<void>; openThread: (id: string) => void } = $props();
  let target = $state(''), text = $state(''), busy = $state(false), error = $state('');
  let review = $state<Awaited<ReturnType<CueWorker['review']>>>();
  const owner = $derived(read.scope.ownerId);
  const choices = $derived(read.work.filter(w => w.standalone && w.ownerId === owner && w.finished && !w.archived && w.state === 'idle' && !w.asking));
  const selected = $derived(choices.find(w => w.id === target));
  const startHold = $derived(receipts.find(row => row.blocksStarts));
  const startBlocked = $derived(target === 'new' && !!startHold);
  const checkDelivery = $derived(receipts.some(row => row.notice || row.state === 'unconfirmed' || row.state === 'dispatching'));
  const changed = $derived(review && (review.owner !== owner || review.text !== text ||
    (review.thread ? selected?.id !== review.thread || selected.title !== review.title || selected.finished !== review.latest : target !== 'new')));

  let panel: HTMLDetailsElement;
  let message = $state<HTMLTextAreaElement>();
  export function canDraft() { return !busy && !review && !target && !text; }
  export function draft(words: string) {
    if (!canDraft() || !words.trim() || words.length > 16000) return;
    error = '';
    text = words;
    panel.open = true;
    message?.focus();
  }

  async function prepare() {
    if (busy || !target || startBlocked || !text.trim()) return;
    busy = true; error = '';
    try { review = await api('cue/worker/review', { owner, thread: target === 'new' ? null : target, text }); }
    catch { error = 'Choose your own idle, private work. Answer open questions on their decision page. Nothing was sent.'; }
    finally { busy = false; }
  }
  async function confirm() {
    if (!review || changed || startBlocked || busy) return;
    busy = true; error = '';
    try {
      await api('cue/worker/confirm', { id: review.id });
      target = ''; text = '';
    } catch { error = 'Could not confirm this action. Check delivery below before trying again.'; }
    finally { review = undefined; await reload(); busy = false; }
  }
</script>

<details class="worker" bind:this={panel}>
  <summary>Start or Message Work{#if startHold?.state === 'unconfirmed'}
      <strong> · Start uncertain</strong>
      <span>Cue has no thread ID to check. New starts are blocked, but you can still message eligible existing work. Check Work to avoid a duplicate. Checking or dismissing this notice won’t clear the hold.</span>
    {:else if receipts.length} · {checkDelivery || receipts[0].state !== 'received' ? 'Check delivery' : 'Received'}{/if}</summary>
  {#if review}
    <strong>{review.title ?? 'New private orb · No project'}</strong>
    {#if review.thread}<span>{review.thread} · After {review.latest}</span>{/if}
    <div class="words">{review.text}</div>
    <span>Amp CLI · {owner} · The worker can use tools. Without proof, delivery stays uncertain.</span>
    {#if changed}<span role="alert">Destination changed. Review again.</span>{/if}
    <div><button class="btn" disabled={busy || changed || startBlocked} onclick={confirm}>{review.thread ? 'Send Message' : 'Start Private Work'}</button>
      <button class="text-btn" disabled={busy} onclick={() => review = undefined}>Edit</button></div>
  {:else}
    <select aria-label="Worker destination" bind:value={target} disabled={busy}>
      <option value="">Choose a destination…</option>
      <option value="new" disabled={!!startHold}>New private orb · {startHold ? 'On hold' : 'No project'}</option>
      {#each choices as w (w.id)}<option value={w.id}>{w.title} · {w.id}</option>{/each}
    </select>
    <textarea aria-label="Worker message" placeholder="Exact message to the worker" rows="3" maxlength="16000" bind:this={message} bind:value={text} disabled={busy}></textarea>
    <button class="btn" disabled={busy || !target || startBlocked || !text.trim()} onclick={prepare}>Review Message</button>
  {/if}
  {#if error}<span role="alert">{error}</span>{/if}
  {#each receipts as row (row.id)}
    <div class="receipt">
      <strong>{row.start ? row.thread ? 'Created · Opening message' : 'Private start' : 'Message'} · {row.state === 'received' ? 'Received' : row.notSent || row.state === 'cancelled' ? 'Not sent' : row.state === 'reserved' ? 'Not attempted' : row.state === 'dispatching' ? 'Sending' : 'Uncertain'}{row.queued ? ' · Queued' : ''}</strong>
      <span>{row.thread ?? 'No thread ID'} · {row.message ?? 'No message ID'}</span>
      {#if row.thread}<button class="text-btn" onclick={() => openThread(row.thread!)}>Open Original Chat</button>{/if}
      <div class="words">{row.text ?? 'Message text expired'}</div>
      {#if row.notice || row.state === 'unconfirmed'}<span>Sending again could create a duplicate.</span>{/if}
    </div>
  {/each}
</details>

<style>
  .worker { width:min(100%,620px); margin:0 auto 16px; font-size:var(--text-s); overflow-wrap:anywhere; }
  summary { cursor:pointer; color:var(--muted); text-align:center; padding:6px; }
  .worker[open] { border:1px solid var(--line); border-radius:14px; padding:12px 16px; background:var(--panel); }
  select, textarea { display:block; width:100%; font:inherit; color:var(--ink); background:var(--panel); padding:9px; margin:8px 0; border:1px solid var(--line); border-radius:8px; }
  select { height:auto; }
  span { display:block; color:var(--muted); margin:6px 0; }
  .words { white-space:pre-wrap; margin:12px 0; font-size:var(--text-m); }
  .receipt { padding-top:12px; margin-top:14px; border-top:1px solid var(--line); }
  button + button { margin-left:12px; }
</style>
