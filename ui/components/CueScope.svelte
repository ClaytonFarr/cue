<script lang="ts">
  import type { CoordinatorRead } from '../lib/coordinator.ts';
  import { localRecipientReview, reviewScope } from '../lib/cue-scope.ts';

  let { read }: { read: CoordinatorRead } = $props();
  let scope = $state('');
  let instruction = $state('');
  const review = $derived(reviewScope(read.work, scope));
  let reviewed = $state<string>();
  const draft = $derived(localRecipientReview(read.work, scope, instruction));
  const hint = $props.id();
</script>

<details class="cue-scope">
  <summary>Review scope · Local only</summary>
  <p>Nothing is sent or saved. Matches are not recipients.</p>
  <p>Partial view · {read.coverage.loaded} loaded · Limit {read.coverage.limit} · Observed {new Date(read.observedAt).toLocaleString()}</p>
  <p role="status">{scope.trim() ? `${review.count} matched · ${review.excluded} outside scope · ${review.missing.length} unmatched lines` : 'Enter a scope to review loaded work.'}</p>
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
    <div class="match-group">
      {#if group.length > 1}<strong>Linked work · Review together, responsibility unresolved</strong>{/if}
      <ul>
        {#each group as row (row.id)}
          {@const links = row.related ?? (row.startedBy ? [row.startedBy] : [])}
          <li data-work-id={row.id}>
            <b>{row.title || 'Untitled'}</b> · {row.projectName || 'No project listed'} · <code>{row.id}</code>
            <span>{row.kind === 'space' ? 'Space' : row.startedBy || row.related?.length || group.length > 1 ? 'Linked chat' : row.standalone ? 'Appears standalone · Independence unverified' : 'Relationship unknown'}</span>
            {#if row.handAdded}<span>Manually linked</span>{/if}
            {#if row.sharing}<span>Sharing detected · Audience unknown</span>{/if}
            {#each links as id}
              <span>Linked to <code>{id}</code>{read.work.some(w => w.id === id) ? '' : ' · Outside this view'}</span>
            {/each}
          </li>
        {/each}
      </ul>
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
