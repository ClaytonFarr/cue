<script lang="ts">
  import { FAKE_PREVIEW } from '../lib/api.ts';
  import { accessScope } from '../lib/access.ts';
  import type { OperationDiscovery } from '../lib/coordinator-operations.ts';
  import type { SavedSource } from '../lib/coordinator-recovery.ts';
  let { discovery, error, busy, source, topics, title, currentId, comparison, expanded = false, onopen, onrefresh, onrevise, oncancel, onreconcile, oninspect, onclearsource }: {
    discovery: OperationDiscovery | null; error: string; busy: boolean; source: SavedSource | null; topics: {id:string; title:string}[]; title: string; currentId: string | null; comparison: 'same' | 'changed' | 'unknown'; expanded?: boolean; onopen: () => void;
    onrefresh: () => void; onrevise: () => void; oncancel: (id: string) => void; onreconcile: (id: string) => void;
    oninspect: (source: SavedSource) => void; onclearsource: () => void;
  } = $props();
  const stateLabel = {reserved:'Prepared Locally - Not Sent', dispatching:'Outcome Pending - Do Not Resend', received:'Received by Puck - Not Worker Delivery', unconfirmed:'Outcome Unconfirmed - Do Not Resend', cancelled:'Cancelled Before Sending'};
  const uncertain = $derived(discovery?.operations.filter(op => op.state === 'unconfirmed' || op.state === 'dispatching').length ?? 0);
  const current = $derived(discovery?.operations.find(op => op.id === currentId));
  const pending = $derived([...(discovery?.operations ?? [])].filter(op => op.state !== 'received' && op.state !== 'cancelled').sort((a,b) => Number(b.state !== 'reserved') - Number(a.state !== 'reserved') || Number(b.id === currentId) - Number(a.id === currentId)));
  const history = $derived([...(discovery?.operations ?? [])].filter(op => op.state === 'received' || op.state === 'cancelled').reverse());
</script>

{#snippet operation(op: OperationDiscovery['operations'][number])}
  <section data-operation={op.id}>
    <p class:warning={op.state === 'unconfirmed' || op.state === 'dispatching'}>{op.id === currentId ? 'This Draft’s Preparation' : 'Previous Preparation'} · {stateLabel[op.state]}</p>
    <p>{op.recipient ? topics.find(t => t.id === op.recipient)?.title ?? 'Puck Conversation' : 'New Puck Conversation - Not Created'}</p>
    {#if op.state === 'reserved'}<button disabled={busy} onclick={() => oncancel(op.id)}>Cancel Unsent Reservation</button>{/if}
    {#if op.state === 'unconfirmed' && op.recipient}<button disabled={busy} onclick={() => onreconcile(op.id)}>Check Exact Receipt</button>{/if}
    {#if op.state === 'unconfirmed' && !op.recipient}<p>The recipient is unknown. No retry is available.</p>{/if}
    <details>
      <summary>Snapshot and Identity Details</summary>
      {#if op.payload}{@const payload = JSON.parse(op.payload)}<pre>{payload.text}</pre>{#if payload.source}<p>Reference: {topics.find(t => t.id === payload.source.thread)?.title ?? 'Saved Source'}</p><button class="link" onclick={() => oninspect(payload.source)}>Inspect Reserved Source</button>{/if}
      {:else}<p>Payload removed. The safety record remains.</p>{/if}
      <p class="identity">Topic: {op.topic}<br />Recipient: {op.recipient ?? 'Not created'}<br />Operation: {op.id}</p>
    </details>
  </section>
{/snippet}

<div class="operation-recovery" class:expanded>
  {#if !expanded}
    <p class="conversation-title" title={title}>Puck · {title}</p>
    <p>Preview: sending disabled <span>· Current draft: not sent</span></p>
    {#if error}<p class="warning" role="status">{error} No replacement was made. Sending remains disabled.</p>{/if}
    <button class="link" class:warning={Boolean(uncertain)} aria-haspopup="dialog" onclick={onopen}>{current ? `Previous: ${stateLabel[current.state]}` : uncertain ? `${uncertain} Other Outcome${uncertain === 1 ? '' : 's'} Unconfirmed - Do Not Resend` : 'Operation Recovery - This Scope'}{current && current.state !== 'unconfirmed' && current.state !== 'dispatching' && uncertain ? ` · ${uncertain} Other Unconfirmed` : ''}{current || uncertain ? ' · Review' : ''}{!discovery ? ' · Unavailable' : ''}</button>
    {#if current?.state === 'reserved'}<p role="status">{comparison === 'changed' ? 'Draft changed since preparation' : comparison === 'unknown' ? 'Draft comparison unavailable' : 'Snapshot unchanged'}</p>{/if}
    {#if source}<p class="reference"><span>Reference:</span> <button class="link source-title" title={topics.find(t => t.id === source.thread)?.title ?? 'Saved Source'} onclick={() => oninspect(source!)}>{topics.find(t => t.id === source.thread)?.title ?? 'Saved Source'}</button> <button class="link" aria-label="Remove Draft Source" onclick={onclearsource}>Remove</button></p>{/if}
  {:else}
    <div class="recovery-heading">
      {#if uncertain}<p class="warning" role="status">{uncertain} {uncertain === 1 ? 'outcome is' : 'outcomes are'} unconfirmed. Do not resend.</p>{/if}
      {#if error}<p class="warning" role="status">{error} No replacement was made. Sending remains disabled.</p>{/if}
      <button class="link" onclick={onrefresh} disabled={busy}>Refresh Recovery</button>
    </div>
    <div class="history-scroll">
      {#if discovery && !discovery.operations.length}<p>No operations returned in this scope.</p>{/if}
      {#each pending as op (op.id)}{@render operation(op)}{/each}
      {#if history.length}<details class="terminal-history"><summary>Previous Completed or Cancelled Operations · {history.length}</summary>{#each history as op (op.id)}{@render operation(op)}{/each}</details>{/if}
      <details class="development"><summary>Development-Only Preparation Gate</summary>
        <p>Prepare is a local test gate, not the final sending UX. Snapshots cannot change with the draft. A new revision requires a cancelled or received predecessor; uncertainty never permits a replacement.</p>
        {#if FAKE_PREVIEW}<p>Fixture Recovery - Resets on preview restart. No account is connected.</p>{/if}
        <p class="identity">{discovery?.generation ? `Journal generation: ${discovery.generation}` : 'Discovery unavailable'}</p>
        <p class="identity">Authenticated scope: {accessScope() ?? 'Unavailable'}</p>
        <button onclick={onrevise} disabled={busy || !discovery}>Start New Revision</button>
      </details>
    </div>
  {/if}
</div>

<style>
  .operation-recovery { font-size: var(--text-s); color: var(--muted); overflow-wrap: anywhere; }
  .operation-recovery > button { white-space: normal; text-align: left; max-width: 100%; }
  .expanded { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: var(--sp-2) var(--sp-4); overflow: hidden; }
  .recovery-heading { flex: none; }
  .history-scroll { flex: 1; min-height: 0; overflow: auto; }
  .conversation-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); }
  .reference { display: flex; align-items: baseline; gap: var(--sp-1); }
  .reference > :not(.source-title) { flex: none; }
  .source-title { display: block; text-align: left; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .warning { color: var(--danger); }
  p { margin: var(--sp-1) 0; }
  section { border-top: 1px solid var(--rule); padding: var(--sp-2) 0; }
  details { margin: var(--sp-2) 0; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: var(--sp-1) 0; max-height: 25vh; overflow: auto; }
  .identity { font-size: var(--text-xs); }
</style>
