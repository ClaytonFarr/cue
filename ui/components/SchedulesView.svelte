<script lang="ts">
  import { tick } from 'svelte';
  import { api } from '../lib/api.ts';
  import { confirmAction, showError } from '../lib/dialog.svelte.ts';
  import { loadSchedules, nextRun, putSchedule, schedules, schedulesOn, stateOf, type Automation } from '../lib/schedules.svelte.ts';
  import Icon from './Icon.svelte';

  /**
   * A chat's or Space's schedules in its content area (docs/build-plan.md, "Schedules on their work"), in place of the
   * transcript: one row each, active first. A row opens to its task, last run, and Pause or Resume, Change…, Delete.
   * A new time or task is asked of the thread itself (`onask`); a schedule on a thread inside a Space opens that thread.
   */
  let { id, space = false, onask }: { id: string; space?: boolean; onask?: (text: string) => void } = $props();

  const list = $derived(schedulesOn(id, space));
  const summary = $derived.by(() => {
    const on = list.filter((a) => a.enabled).length;
    const failed = list.filter((a) => a.lastRunError).length;
    return [`${list.length} ${list.length === 1 ? 'schedule' : 'schedules'}`, on < list.length ? `${on} active` : null, failed ? `${failed} failed last run` : null].filter(Boolean).join(' · ');
  });

  let root: HTMLElement | undefined = $state();
  let expanded = $state<string | null>(null);
  let busy = $state<string | null>(null);
  /** The saved task, read each time a row opens, so a change made in the chat shows. */
  let prompts = $state<Record<string, string | null>>({});

  async function toggle(a: Automation) {
    expanded = expanded === a.id ? null : a.id;
    if (expanded !== a.id) return;
    prompts[a.id] = null;
    try {
      prompts[a.id] = (await api<Automation>(`automations/${a.id}`)).prompt ?? '';
    } catch (e: any) {
      delete prompts[a.id];
      expanded = null;
      void loadSchedules();
      showError(`Could not load the task: ${e.message}`);
    }
  }
  async function setEnabled(a: Automation, enabled: boolean) {
    busy = a.id;
    try {
      putSchedule(a.id, await api<Automation>(`automations/${a.id}/enabled`, { enabled }));
    } catch (e: any) {
      showError(`Could not ${enabled ? 'resume' : 'pause'} “${a.title}”: ${e.message}`);
      void loadSchedules();
    } finally {
      busy = null;
    }
  }
  async function remove(a: Automation) {
    if (!(await confirmAction({ title: 'Delete schedule?', body: `“${a.title}” will stop running. The chat and its history stay.`, action: 'Delete Schedule', danger: true }))) return;
    busy = a.id;
    const at = list.findIndex((x) => x.id === a.id);
    try {
      await api(`automations/${a.id}/delete`, {});
      putSchedule(a.id, null);
      expanded = null;
      // Focus moves to the next row, or to the header's actions when the last one goes with the view.
      await tick();
      const rows = root?.querySelectorAll<HTMLElement>('.row') ?? [];
      (rows[Math.min(at, rows.length - 1)] ?? root?.closest('.chat')?.querySelector<HTMLElement>('header [aria-label="Chat actions"]'))?.focus();
    } catch (e: any) {
      showError(`Could not delete “${a.title}”: ${e.message}`);
      void loadSchedules();
    } finally {
      busy = null;
    }
  }
  const openThread = (a: Automation) => window.dispatchEvent(new CustomEvent('cue-open', { detail: { id: a.threadId, space: false, inSpace: id } }));
</script>

<div class="sv" bind:this={root}>
  <div class="col">
    {#if schedules.error}<p class="summary">Couldn't load schedules{schedules.list ? '; these are the last ones that loaded' : ''}. <button class="link" onclick={() => { schedules.error = null; void loadSchedules(); }}>Try Again</button></p>{/if}
    {#if !schedules.list}{#if !schedules.error}<p class="summary">Loading…</p>{/if}
    {:else}<p class="summary">{summary}</p>{/if}
    <ul>
      {#each list as a (a.id)}
        {@const open = expanded === a.id}
        {@const elsewhere = Boolean(a.threadId && a.threadId !== id)}
        <li class:off={!a.enabled} class:open>
          <button class="row" aria-expanded={open} onclick={() => toggle(a)}>
            <span class="caret" class:open><Icon name="chevron" size={12} /></span>
            <span class="name">
              <span class="title">{#if a.lastRunError}{@const cut = a.title.lastIndexOf(' ') + 1}{a.title.slice(0, cut)}<span class="keep">{a.title.slice(cut)}<span class="err-dot" role="img" aria-label="Last run failed"></span></span>{:else}{a.title}{/if}</span>
              {#if elsewhere}<span class="sub">{a.threadTitle ?? 'A thread in this Space'}</span>{/if}
            </span>
            <span class="runs">{a.schedule ?? '-'}</span>
            <!-- The column has no header, so the time says what it is. -->
            <span class="next">{stateOf(a) ?? (nextRun(a.nextRunAt) ? `Next ${nextRun(a.nextRunAt)}` : '-')}</span>
          </button>
          {#if open}
            <div class="detail">
              <dl>
                <dt>Last run</dt><dd>{nextRun(a.lastRunAt) ?? 'Not yet'}{#if a.lastRunError}<span class="err">&nbsp;· {a.lastRunError}</span>{/if}</dd>
                <dt>Task</dt><dd class="prompt">{#if prompts[a.id] === null || !(a.id in prompts)}<span class="muted">Loading…</span>{:else}{prompts[a.id] || 'No saved task.'}{/if}</dd>
              </dl>
              <div class="acts">
                {#if a.disabledReason !== 'schedule-exhausted'}
                  <button disabled={busy === a.id} onclick={() => setEnabled(a, !a.enabled)}>{a.enabled ? 'Pause' : 'Resume'}</button>
                {/if}
                {#if elsewhere}<button onclick={() => openThread(a)}>Open Thread</button>
                {:else if onask}<button onclick={() => onask(`Change the “${a.title}” schedule: `)} title="Write the change in this chat">Change…</button>{/if}
                <span class="grow"></span>
                <button class="ghost danger-text" disabled={busy === a.id} onclick={() => remove(a)}>Delete</button>
              </div>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
</div>

<style>
  .sv { flex: 1; min-height: 0; overflow-y: auto; padding: var(--sp-4) var(--sp-5) var(--sp-6); }
  .col { max-width: var(--content-w); margin: 0 auto; }
  .summary { margin: 0 0 var(--sp-2); padding: 0 var(--sp-2); color: var(--muted); font-size: var(--text-s); }
  ul { list-style: none; margin: 0; padding: 0; }
  li + li { border-top: 1px solid var(--rule); }
  .row { display: grid; grid-template-columns: 16px minmax(0, 1.5fr) minmax(0, 1.2fr) 10rem; align-items: baseline; gap: 2px var(--sp-3); width: 100%; min-height: 40px; height: auto; padding: var(--sp-2); border: 0; border-radius: var(--radius-s); background: none; text-align: left; justify-content: stretch; white-space: normal; }
  .row:hover { background: var(--hover); }
  .caret { display: flex; align-self: center; color: var(--faint); transition: transform 0.12s; }
  .caret.open { transform: rotate(90deg); }
  .name { display: flex; flex-direction: column; min-width: 0; }
  .title { min-width: 0; overflow-wrap: anywhere; }
  /* The failed-run dot stays with the title's last word. */
  .keep { white-space: nowrap; }
  .title .err-dot { display: inline-block; margin-left: 6px; vertical-align: middle; }
  .sub, .runs, .next { color: var(--muted); font-size: var(--text-s); overflow-wrap: anywhere; }
  .next { font-variant-numeric: tabular-nums; }
  .off .title, .off .next { color: var(--faint); }
  .err-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--danger); }
  .detail { padding: 0 var(--sp-2) var(--sp-3) calc(var(--sp-2) + 16px + var(--sp-3)); }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 4px var(--sp-4); margin: 0; font-size: var(--text-s); }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .prompt { white-space: pre-wrap; max-height: 240px; overflow-y: auto; }
  .err { color: var(--danger); }
  .acts { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-3); }
  .grow { flex: 1; }
  .danger-text { color: var(--danger); }
  @media (max-width: 700px) {
    .sv { padding: var(--sp-3); }
    .row { grid-template-columns: 16px minmax(0, 1fr) auto; row-gap: 2px; }
    .runs { grid-column: 2 / -1; grid-row: 2; }
    .next { grid-row: 1; grid-column: 3; }
    .detail { padding-left: var(--sp-2); }
  }
</style>
