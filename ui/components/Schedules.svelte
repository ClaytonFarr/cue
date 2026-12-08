<script lang="ts">
  import { schedules, schedulesOn, type Automation } from '../lib/schedules.svelte.ts';
  import Icon from './Icon.svelte';

  /**
   * The schedules toggle in a chat or Space header (docs/build-plan.md, "Schedules on their work"): a quiet chip that
   * says when it runs, or how many there are. Pressed, the content area shows them (SchedulesView.svelte).
   */
  let { id, space = false, open = $bindable(false) }: { id: string; space?: boolean; open?: boolean } = $props();

  const list = $derived(schedulesOn(id, space));
  const active = $derived(list.filter((a) => a.enabled));
  const stateOf = (a: Automation) => (a.enabled ? null : a.disabledReason === 'schedule-exhausted' ? 'Ended' : 'Paused');
  const chip = $derived(
    list.length > 1 ? `${list.length} schedules` : active.length ? (active[0].schedule ?? 'Scheduled') : list.length ? (stateOf(list[0]) ?? 'Scheduled') : '',
  );
  const failed = $derived(list.some((a) => a.lastRunError));
  // The view closes with the last schedule (once the list has loaded, so a reload that keeps the view open survives).
  $effect(() => { if (open && schedules.list && !list.length) open = false; });
</script>

{#if list.length}
  <button
    class="chip"
    class:off={!active.length}
    aria-pressed={open}
    aria-label={`Schedules: ${chip}${failed ? ', last run failed' : ''}`}
    title={open ? 'Back to the conversation' : 'Show schedules'}
    onclick={() => (open = !open)}
  >
    <Icon name="scheduled" size={14} /><span class="txt">{chip}</span>{#if failed}<span class="err-dot" aria-hidden="true"></span>{/if}
  </button>
{/if}

<style>
  .chip { display: inline-flex; flex: none; align-items: center; gap: 6px; height: 24px; padding: 0 var(--sp-2); border: 1px solid transparent; border-radius: var(--radius-s); background: none; color: var(--muted); font-size: var(--text-s); white-space: nowrap; }
  .chip:hover { background: var(--hover); color: var(--fg); }
  .chip[aria-pressed='true'] { background: var(--selected); color: var(--fg); }
  .chip.off { color: var(--faint); }
  .chip .txt { max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 700px) { .chip .txt { display: none; } }
  .err-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--danger); }
</style>
