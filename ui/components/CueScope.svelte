<script lang="ts">
  import type { CoordinatorRead } from '../lib/coordinator.ts';
  import { localRecipientReview, reviewScope, type Work } from '../lib/cue-scope.ts';

  let { read }: { read: CoordinatorRead & { coverage: { excludedForeign?: number; excludedUnknown?: number } } } = $props();
  let scope = $state('');
  let instruction = $state('');
  const review = $derived(reviewScope(read.work, scope, read.scope.ownerId));
  let reviewed = $state<string>();
  const draft = $derived(localRecipientReview(read.work, scope, instruction, read.scope.ownerId));
  const hint = $props.id();
</script>

{#snippet evidence(row: Work, linked: boolean)}
  <b>{row.title || 'Untitled'}</b> · {row.projectName || 'No project listed'} · <code>{row.id}</code>
  <span>Owned by you · {row.kind === 'space' ? 'Space' : review.plainParents.has(row.id) ? 'Plain parent chat' : linked ? 'Linked chat' : row.standalone ? 'Appears standalone · Independence unverified' : 'Relationship unknown'}</span>
  <span>{row.archived ? 'Archived or unavailable' : 'Reachability unknown'}</span>
  <span>Listed visibility: {row.family?.visibility ?? 'unknown'}{row.sharing ? ' · Sharing detected' : ''}{row.family?.multiplayer ? ' · Multiplayer marker' : ''} · Effective visibility unverified</span>
  <span>Responsibility unknown · Members unknown · Slack channels unknown</span>
{/snippet}

<details class="cue-scope">
  <summary>Review scope · Local only</summary>
  <p>Nothing is sent or saved. Matches are not recipients.</p>
  <p>Partial view · {read.coverage.loaded} loaded · Limit {read.coverage.limit} · Observed {new Date(read.observedAt).toLocaleString()}</p>
  {#if read.coverage.excludedForeign || read.coverage.excludedUnknown}
    <p>Excluded from review: {read.coverage.excludedForeign ?? 0} owned by others or conflicting · {read.coverage.excludedUnknown ?? 0} with unknown ownership</p>
  {/if}
  <p role="status">{scope.trim() ? `${review.count} matched · ${review.excluded} outside scope · ${review.missing.length} unmatched lines` : 'Enter a scope to review loaded work.'}</p>
  {#if review.count}
    <p>Matches: {review.unavailable} archived or unavailable · {review.count - review.unavailable} with unknown reachability</p>
  {/if}
  <div class="fields">
    <label>Scope<textarea rows="3" bind:value={scope} aria-describedby={hint} autocomplete="off" spellcheck="false"></textarea></label>
    <label>Exact wording (local draft)<textarea rows="3" bind:value={instruction} autocomplete="off" spellcheck="false"></textarea></label>
  </div>
  <p id={hint}>One exact work title, project name or thread ID per line. Names ignore case. All matching names are included.</p>
  <button type="button" disabled={!draft} onclick={() => reviewed = JSON.stringify(draft)}>Review recipients</button>
  {#if reviewed}
    <section aria-label="Recipient review">
      {#if draft && reviewed === JSON.stringify(draft)}
        <p role="status"><strong>No verified recipients.</strong> Confirmation unavailable. This partial view cannot verify responsibility, reachability, visibility, audience members or linked Slack channels.</p>
        <b>Scope</b><p class="exact">{draft.scope}</p>
        <b>Exact wording</b><p class="exact">{draft.wording}</p>
        {#if draft.missing.length}<p>Some targets are missing from this view.</p>{/if}
      {:else}
        <p role="status">Draft or matches changed. Review again.</p>
      {/if}
    </section>
  {/if}
  {#if review.missing.length}
    <p>Not found in this snapshot, not necessarily unreachable:</p>
    <ul>{#each review.missing as term}<li>{term}</li>{/each}</ul>
  {/if}
  {#each review.groups as [key, group] (key)}
    {@const outside = review.outside.get(key)}
    <div class="match-group">
      {#if group.length > 1 || outside}<strong>Linked work · Review together, responsibility unresolved</strong>{/if}
      <ul>
        {#each group as row (row.id)}
          {@const links = row.related ?? (row.startedBy ? [row.startedBy] : [])}
          <li data-work-id={row.id}>
            {@render evidence(row, links.length > 0 || group.length > 1 || !!outside)}
            {#if row.asking}<span>Waiting · Addressee unverified</span>{/if}
            {#if row.handAdded}<span>Manually linked · No assignment implied</span>{/if}
            {#if row.family?.foreignLink}<span>Linked work owned by others or conflicting · Excluded</span>{/if}
            {#each links as id}
              <span>{row.family?.plainParents.includes(id) ? 'Plain parent' : row.family?.spaceLinks.includes(id) ? 'Space link' : 'Linked to'} <code>{id}</code>{read.work.some(w => w.id === id && w.ownerId === read.scope.ownerId) ? '' : ' · Outside this view'}</span>
            {/each}
          </li>
        {/each}
      </ul>
      {#if outside}
        <p>Outside selection · Check who is responsible. These links add no recipients.</p>
        <ul aria-label="Linked work outside selection">
          {#each outside as row (row.id)}
            <li>{@render evidence(row, true)}</li>
          {/each}
        </ul>
      {/if}
    </div>
  {/each}
</details>

<style>
  details { margin-bottom:20px; font-size:14px; line-height:1.45; overflow-wrap:anywhere; }
  summary { cursor:pointer; font-weight:600; padding:4px 0; }
  p, ul { margin:6px 0; }
  .fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr)); gap:10px; margin-top:10px; }
  textarea { display:block; box-sizing:border-box; width:100%; margin-top:4px; padding:8px; border:1px solid var(--mute); border-radius:6px; background:transparent; color:inherit; font:inherit; resize:vertical; }
  button { cursor:pointer; color:inherit; border:1px solid var(--mute); border-radius:6px; padding:6px 10px; font:inherit; background:transparent; }
  button:disabled { cursor:default; color:var(--mute); }
  section { margin:10px 0; border-left:2px solid var(--mute); padding-left:10px; }
  .exact { white-space:pre-wrap; }
  :is(summary,textarea,button):focus-visible { outline:2px solid currentColor; outline-offset:2px; }
  .match-group { border-top:1px solid var(--line); padding-top:6px; }
  ul { padding-left:1.25em; }
  li + li { margin-top:5px; }
  span { display:block; color:var(--mute); }
</style>
