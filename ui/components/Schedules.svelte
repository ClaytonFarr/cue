<script lang="ts">
  import { tick } from 'svelte';
  import { api } from '../lib/api.ts';
  import { confirmAction, showError } from '../lib/dialog.svelte.ts';
  import { loadSchedules, nextRun, putSchedule, schedulesOn, type Automation } from '../lib/schedules.svelte.ts';
  import Icon from './Icon.svelte';

  /**
   * The schedules on a chat or Space, in its header (docs/build-plan.md, "Schedules on their work"): a quiet chip that
   * says when it next runs, and a panel with what it does, Pause or Resume, and Delete. A new time or task is asked of
   * the thread itself (`onask`), as Amp's docs advise; a schedule on a thread inside a Space opens that thread.
   */
  let { id, space = false, onask }: { id: string; space?: boolean; onask?: (text: string) => void } = $props();

  const list = $derived(schedulesOn(id, space));
  const active = $derived(list.filter((a) => a.enabled));
  const stateOf = (a: Automation) => (a.enabled ? null : a.disabledReason === 'schedule-exhausted' ? 'Ended' : 'Paused');
  const chip = $derived(
    list.length > 1 ? `${list.length} schedules` : active.length ? (active[0].schedule ?? 'Scheduled') : list.length ? (stateOf(list[0]) ?? 'Scheduled') : '',
  );
  const failed = $derived(list.some((a) => a.lastRunError));

  let open = $state(false);
  let btn: HTMLButtonElement | undefined = $state();
  let panel: HTMLElement | undefined = $state();
  let busy = $state<string | null>(null);
  let prompts = $state<Record<string, string | null>>({});

  /** The panel sits under the chip, right-aligned to it, and inside the window on narrow screens. */
  let pos = $state({ top: 0, left: 0 });
  async function toggle() {
    open = !open;
    if (!open) return;
    const r = btn!.getBoundingClientRect();
    const w = Math.min(340, innerWidth - 24);
    pos = { top: r.bottom + 6, left: Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) };
    await tick();
    panel?.focus();
  }
  function close(refocus = true) {
    open = false;
    // The task is read again next time, so a change made in the chat shows.
    prompts = {};
    if (refocus) btn?.focus();
  }
  $effect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !panel?.contains(e.target as Node) && !btn?.contains(e.target as Node) && !(e.target as Element).closest?.('dialog') && close(false);
    // Escape closes it from anywhere, unless a dialog (the delete confirmation) owns it.
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open]') && close(panel?.contains(document.activeElement) || document.activeElement === document.body);
    window.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
    return () => (window.removeEventListener('pointerdown', down), window.removeEventListener('keydown', key));
  });
  $effect(() => { if (open && !list.length) open = false; });
  /** Tab out of the panel closes it; a dialog opened from it (Delete) does not. */
  const focusOut = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && !panel?.contains(to) && !btn?.contains(to) && !(to as Element).closest?.('dialog')) close(false);
  };

  async function loadPrompt(a: Automation) {
    if (a.id in prompts) return;
    prompts[a.id] = null;
    try {
      prompts[a.id] = (await api<Automation>(`automations/${a.id}`)).prompt ?? '';
    } catch (e: any) {
      delete prompts[a.id];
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
    const last = list.length === 1;
    try {
      await api(`automations/${a.id}/delete`, {});
      putSchedule(a.id, null);
      // The chip goes with the last schedule; focus moves to the chat's actions beside it.
      if (last) tick().then(() => document.querySelector<HTMLElement>('header [aria-label="Chat actions"]')?.focus());
    } catch (e: any) {
      showError(`Could not delete “${a.title}”: ${e.message}`);
      void loadSchedules();
    } finally {
      busy = null;
    }
  }
  function ask(a: Automation) {
    close(false);
    onask?.(`Change the “${a.title}” schedule: `);
  }
  function openThread(a: Automation) {
    close(false);
    window.dispatchEvent(new CustomEvent('amc-open', { detail: { id: a.threadId, space: false, inSpace: id } }));
  }
</script>

{#if list.length}
  <span class="wrap">
    <button
      bind:this={btn}
      class="chip"
      class:off={!active.length}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={`Schedules: ${chip}${failed ? ', last run failed' : ''}`}
      onclick={toggle}
    >
      <Icon name="scheduled" size={14} /><span class="txt">{chip}</span>{#if failed}<span class="err-dot" aria-hidden="true"></span>{/if}
    </button>
    {#if open}
      <div class="panel" style:top="{pos.top}px" style:left="{pos.left}px" role="dialog" aria-label="Schedules" tabindex="-1" bind:this={panel} onfocusout={focusOut}>
        {#each list as a (a.id)}
          {@const elsewhere = a.threadId && a.threadId !== id}
          <section class:off={!a.enabled}>
            <h3>{a.title}</h3>
            <dl>
              <dt>Runs</dt><dd>{a.schedule ?? '-'}</dd>
              <dt>Next</dt><dd>{stateOf(a) ?? nextRun(a.nextRunAt) ?? '-'}</dd>
              {#if a.lastRunAt || a.lastRunError}<dt>Last</dt><dd>{nextRun(a.lastRunAt) ?? '-'}{#if a.lastRunError}<span class="err">&nbsp;· {a.lastRunError}</span>{/if}</dd>{/if}
              {#if elsewhere}<dt>Wakes</dt><dd>{a.threadTitle ?? 'A thread in this Space'}</dd>{/if}
            </dl>
            <details ontoggle={(e) => (e.currentTarget as HTMLDetailsElement).open && loadPrompt(a)}>
              <summary>Task</summary>
              {#if prompts[a.id] === null || !(a.id in prompts)}<p class="muted">Loading…</p>
              {:else}<p class="prompt">{prompts[a.id] || 'No saved task.'}</p>{/if}
            </details>
            <div class="acts">
              {#if a.disabledReason !== 'schedule-exhausted'}
                <button disabled={busy === a.id} onclick={() => setEnabled(a, !a.enabled)}>{a.enabled ? 'Pause' : 'Resume'}</button>
              {/if}
              {#if elsewhere}<button onclick={() => openThread(a)}>Open Thread</button>
              {:else if onask}<button onclick={() => ask(a)} title="Write the change in this chat">Change…</button>{/if}
              <span class="grow"></span>
              <button class="ghost danger-text" disabled={busy === a.id} onclick={() => remove(a)}>Delete</button>
            </div>
          </section>
        {/each}
      </div>
    {/if}
  </span>
{/if}

<style>
  .wrap { display: inline-flex; flex: none; min-width: 0; }
  .chip { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 var(--sp-2); border: 1px solid transparent; border-radius: var(--radius-s); background: none; color: var(--muted); font-size: var(--text-s); white-space: nowrap; }
  .chip:hover, .chip[aria-expanded='true'] { background: var(--hover); color: var(--fg); }
  .chip.off { color: var(--faint); }
  .chip .txt { max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 700px) { .chip .txt { display: none; } }
  .err-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); }
  .panel { position: fixed; z-index: 40; width: 340px; max-width: calc(100vw - 24px); max-height: 70vh; overflow-y: auto; padding: var(--sp-1) var(--sp-3); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); box-shadow: var(--shadow-pop); }
  .panel:focus { outline: none; }
  section { padding: var(--sp-2) 0; }
  section + section { border-top: 1px solid var(--rule); }
  h3 { margin: 0 0 var(--sp-1); font-size: var(--text-m); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
  section.off h3 { color: var(--muted); }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 2px var(--sp-3); margin: 0; font-size: var(--text-s); }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .err { color: var(--danger); }
  details { margin-top: var(--sp-1); font-size: var(--text-s); }
  summary { color: var(--muted); cursor: pointer; }
  .prompt { margin: var(--sp-1) 0 0; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 160px; overflow-y: auto; }
  p { margin: var(--sp-1) 0 0; }
  .acts { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); }
  .acts button { height: 26px; padding: 0 var(--sp-2); font-size: var(--text-s); }
  .grow { flex: 1; }
  .danger-text { color: var(--danger); }
</style>
