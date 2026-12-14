<script lang="ts">
  import type { CueChange, CuePriority } from '../../server/cue-store.ts';
  import { tick } from 'svelte';
  import { api } from '../lib/api.ts';
  import type { DiscussionLine } from '../lib/cue-discussion-stream.ts';
  import { approvedPriority, priorityContext, priorityRequest, reviewPriority } from '../lib/cue-priority.ts';
  let nameInput = $state<HTMLInputElement>(), add = $state<HTMLButtonElement>();
  let { priorities, columns, change, busy, now, editable, assistance }: {
    assistance?: { generation: string; revision: number };
    priorities: CuePriority[]; columns: { id: string | null; name: string }[];
    change: (value: CueChange) => Promise<boolean | undefined>; busy: boolean; now: number; editable: boolean;
  } = $props();
  const choices = $derived(columns.flatMap(c => c.id ? [{ id: c.id, name: c.name }] : []));
  function label(id: string) {
    const name = choices.find(c => c.id === id)?.name;
    return !name ? 'Unavailable project' : choices.filter(c => c.name === name).length > 1 ? `${name} (${id})` : name;
  }
  let editing = $state<string | null>(null);
  let projects = $state<string[]>([]), text = $state(''), until = $state(''), failed = $state(false);
  let describing = $state(false), request = $state(''), describe = $state<HTMLButtonElement>();
  let proposal = $state<{ order: string; context: string }>();
  const context = $derived(JSON.stringify([assistance, request, priorityContext(columns, priorities)]));
  let review = $state<ReturnType<typeof reviewPriority> | null>(null);
  let pending = $state<AbortController>();
  $effect(() => {
    const controller = pending;
    return () => controller?.abort();
  });
  async function suggest() {
    if (!assistance || busy || pending || !request.trim()) return;
    const started = context;
    const controller = pending = new AbortController();
    review = null;
    try {
      const result = await api<{ order: string; projects: string[] }>('cue/suggest', { ...assistance, request }, undefined, controller.signal);
      if (controller.signal.aborted || pending !== controller) return;
      const checked = reviewPriority({ ...input, order: result.order, now: Math.max(now, Date.now()) });
      if (started !== context || !('draft' in checked) || JSON.stringify(result.projects) !== JSON.stringify(checked.draft.projects)) throw Error();
      proposal = { order: result.order, context: started };
      review = checked;
    } catch { if (pending === controller) review = { error: 'No suggestion available. Review the order locally.' }; }
    finally { if (pending === controller) pending = undefined; }
  }
  const input = $derived({ order: proposal?.order ?? request, until, columns, priorities, now });
  const draft = $derived(review && 'draft' in review ? review.draft : null);
  const ready = $derived(draft && approvedPriority(draft, input));
  $effect(() => {
    if (!editable && editing !== null) finish();
    else if (proposal && proposal.context !== context) {
      proposal = undefined;
      review = { error: 'Work changed. Request a new suggestion or review locally.' };
    } else if (draft && !ready) review = { error: 'Projects, priorities or expiry changed. Review again.' };
  });
  const expiresAt = $derived(until ? new Date(until).getTime() : null);
  const stale = $derived(!!editing && !priorities.some(p => p.id === editing));
  const valid = $derived(!busy && !stale && projects.length && projects.every(id => choices.some(c => c.id === id)) && (expiresAt === null || expiresAt > now));
  function edit(p?: CuePriority) {
    editing = p?.id ?? ''; projects = p ? [...p.projects] : []; text = p?.text ?? ''; failed = false;
    const end = p?.expiresAt;
    until = end ? new Date(end - new Date(end).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    void tick().then(() => nameInput?.focus());
  }
  export function canDescribePriority() {
    return editable && !busy && editing === null && choices.length > 0;
  }
  export function describePriority(line?: DiscussionLine) {
    if (!canDescribePriority()) return;
    const initial = line ? priorityRequest(line) : '';
    if (initial === null) return;
    request = initial;
    describing = true;
    edit();
  }
  function finish() {
    pending = undefined;
    const wasDescribing = describing;
    describing = false; review = null; request = ''; proposal = undefined; until = '';
    editing = null; failed = false;
    void tick().then(() => (wasDescribing ? describe : add)?.focus());
  }
  async function approve() {
    if (!describing || !editable || busy || !draft || (proposal && proposal.context !== context)) return;
    const priority = approvedPriority(draft, { ...input, now: Math.max(now, Date.now()) });
    if (!priority) { review = { error: 'The order or expiry changed. Review again.' }; return; }
    review = null;
    failed = !await change({ kind: 'priority', priority: { ...priority, id: crypto.randomUUID() } });
    if (!failed) finish();
  }
  async function save() {
    if (!valid || editing === null || !editable || describing || (expiresAt !== null && expiresAt <= Date.now())) return;
    failed = !await change({ kind: 'priority', ...(editing && { replaces: editing }), priority: {
      id: crypto.randomUUID(), text: text.trim() || `${projects.map(label).join(' → ')} first`, projects, origin: 'user', expiresAt,
    } });
    if (!failed) finish();
  }
</script>

<p class="none">Urgent first, then project order, pinned work and longest wait.</p>
{#if priorities.length}
  <ul class="priority-list">{#each priorities as p, i (p.id)}
    <li><b>{i + 1}. {p.text}</b><small>{p.origin === 'assumed' ? 'Assumed · ' : ''}{p.projects.map(label).join(' → ')}{p.expiresAt ? ` · Until ${new Date(p.expiresAt).toLocaleString()}` : ''}</small>
      {#if editable && editing === null}
        <button class="text-btn" disabled={busy} onclick={() => edit(p)}>Edit</button>
        <button class="text-btn" disabled={busy} onclick={async () => failed = !await change({ kind: 'retire-priority', id: p.id })}>Retire</button>
      {/if}
    </li>
  {/each}</ul>
{/if}
{#if editable && describing}
  <form oninput={() => { pending = undefined; review = null; failed = false; }} onsubmit={e => {
    e.preventDefault();
    pending = undefined;
    if (!busy) review = reviewPriority({ ...input, now: Math.max(now, Date.now()) });
  }}>
    <label>Describe Priority<input bind:this={nameInput} maxlength="300" placeholder="Atlas first, then Beacon" bind:value={request} oninput={() => proposal = undefined} disabled={busy} /></label>
    {#if proposal}
      <label>Model proposal (editable)<input maxlength="300" bind:value={proposal.order} disabled={busy} /></label>
      <button class="text-btn" type="button" disabled={busy} onclick={() => { proposal = undefined; review = null; }}>Discard Proposal</button>
    {/if}
    <label>Until (optional)<input type="datetime-local" bind:value={until} disabled={busy} /></label>
    <small>Use exact project names, like “Atlas first, then Beacon”. Review is local. Nothing is sent to a worker.</small>
    <div><button class="text-btn" disabled={busy || !input.order.trim()}>Review Priority</button><button class="text-btn" type="button" disabled={busy} onclick={finish}>Cancel</button></div>
    {#if assistance && !proposal}
      <small>Suggest Order sends your request and project names and IDs to the model provider. Set expiry here.</small>
      <button class="text-btn" type="button" disabled={busy || !!pending || !request.trim()} onclick={suggest}>{pending ? 'Drafting…' : 'Suggest Order with Model'}</button>
    {/if}
    <div role="status">
      {#if review && 'error' in review}{review.error}
      {:else if ready}
        <b>Proposed order within each urgency band</b>
        <ol>{#each ready.projects as id}<li>{label(id)} ({id})</li>{/each}</ol>
        {ready.expiresAt === null ? 'No expiry' : `Until ${new Date(ready.expiresAt).toLocaleString()}`} · Ahead of existing priorities.
      {/if}
    </div>
    {#if ready}<button class="btn" type="button" disabled={busy} onclick={approve}>Save Priority</button>{/if}
  </form>
{:else if editable && editing !== null}
  <form onsubmit={e => { e.preventDefault(); void save(); }}>
    <label>Priority name<input bind:this={nameInput} maxlength="300" placeholder="Use project order" bind:value={text} /></label>
    <label>Project order<select onchange={e => { if (e.currentTarget.value) projects.push(e.currentTarget.value); e.currentTarget.value = ''; }}>
      <option value="">Add Project</option>
      {#each choices as c}<option value={c.id} disabled={projects.includes(c.id)}>{label(c.id)}</option>{/each}
    </select></label>
    <label>Until (optional)<input type="datetime-local" bind:value={until} /></label>
    <div>{#each projects as id, i}<button type="button" class="text-btn" aria-label="Remove {label(id)}" onclick={() => projects.splice(i, 1)}>{i+1}. {label(id)} ×</button>{/each}</div>
    <small>{stale ? 'This priority is no longer active.' : expiresAt !== null && !(expiresAt > now) ? 'Choose a future time.' : editing ? 'Edits keep your priority in place. Your choices come before assumptions.' : 'New priorities come first within each urgency band.'}</small>
    <div><button class="text-btn" type="submit" disabled={!valid}>Save Priority</button><button class="text-btn" type="button" disabled={busy} onclick={finish}>Cancel</button></div>
  </form>
{:else if editable && choices.length}<button bind:this={add} class="text-btn add" disabled={busy} onclick={() => edit()}>Add Priority</button>
  <button bind:this={describe} class="text-btn add" disabled={busy} onclick={() => describePriority()}>Describe Priority</button>
{:else if editable}<small>No projects with a known ID in this view.</small>{/if}
{#if failed}<p role="alert">Could not save. Review the current priorities and try again.</p>{/if}

<style>
  form { display:flex; flex-wrap:wrap; align-items:end; gap:10px 16px; margin-top:12px; font-size:14px }
  label { display:grid; gap:4px; min-width:0; max-width:100% }
  input,select { color:inherit; background:transparent; font:inherit; padding:6px; border:1px solid var(--line); border-radius:4px; min-width:0; max-width:100% }
  div, form small { flex-basis:100% }
  div:empty { display:none }
  small { color:var(--mute); font-size:13px }
  li { overflow-wrap:anywhere }
  button + button, li button { margin-left:10px }
  button:disabled { opacity:.55 }
  .add { margin-top:8px }
</style>
