<script lang="ts">
  import type { CueChange, CuePriority } from '../../server/cue-store.ts';
  import { tick } from 'svelte';
  let nameInput = $state<HTMLInputElement>(), add = $state<HTMLButtonElement>();
  let { priorities, columns, change, busy, now, editable }: {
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
  const expiresAt = $derived(until ? new Date(until).getTime() : null);
  const stale = $derived(!!editing && !priorities.some(p => p.id === editing));
  const valid = $derived(!busy && !stale && projects.length && projects.every(id => choices.some(c => c.id === id)) && (expiresAt === null || expiresAt > now));
  function edit(p?: CuePriority) {
    editing = p?.id ?? ''; projects = p ? [...p.projects] : []; text = p?.text ?? ''; failed = false;
    const end = p?.expiresAt;
    until = end ? new Date(end - new Date(end).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    void tick().then(() => nameInput?.focus());
  }
  function finish() {
    editing = null; failed = false;
    void tick().then(() => add?.focus());
  }
  async function save() {
    if (!valid || editing === null || !editable) return;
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
{#if editable && editing !== null}
  <form onsubmit={e => { e.preventDefault(); void save(); }}>
    <label>Priority name<input bind:this={nameInput} maxlength="300" placeholder="Use project order" bind:value={text} /></label>
    <label>Project order<select onchange={e => { if (e.currentTarget.value) projects.push(e.currentTarget.value); e.currentTarget.value = ''; }}>
      <option value="">Add Project</option>
      {#each choices as c}<option value={c.id} disabled={projects.includes(c.id)}>{label(c.id)}</option>{/each}
    </select></label>
    <label>Until (optional)<input type="datetime-local" bind:value={until} /></label>
    <div>{#each projects as id, i}<button type="button" class="text-btn" aria-label="Remove {label(id)}" onclick={() => projects.splice(i, 1)}>{i+1}. {label(id)} ×</button>{/each}</div>
    <small>{stale ? 'This priority is no longer active.' : expiresAt !== null && !(expiresAt > now) ? 'Choose a future time.' : editing ? 'Edits keep your priority in place. Your choices come before assumptions.' : 'New priorities come first within each urgency band.'}</small>
    <div><button class="text-btn" disabled={!valid}>Save Priority</button><button class="text-btn" type="button" disabled={busy} onclick={finish}>Cancel</button></div>
  </form>
{:else if editable && choices.length}<button bind:this={add} class="text-btn add" disabled={busy} onclick={() => edit()}>Add Priority</button>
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
