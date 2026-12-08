<script lang="ts" module>
  // Shared Scheduled and Boxes helpers. Their lists show in Work and on the Boxes page; this file renders nothing.
  /** An automation from Amp's `listAutomations`, as `/api/automations` returns it. Read only. */
  export type Automation = {
    id: string; title: string; schedule: string | null; enabled: boolean; disabledReason: string | null;
    nextRunAt: string | null; lastRunAt: string | null; lastRunError: string | null; threadId: string | null; threadTitle: string | null;
  };
  /** A box from `amp boxes list`, reduced by the server to known fields (no box exists yet to read its full shape). */
  export type Box = { id: string | null; name: string | null; namespace: string | null };
  export const boxName = (b: Box) => (b.namespace && b.name ? `${b.namespace}/${b.name}` : (b.name ?? b.id ?? 'Box'));
  /** Active first by next run (none last), then Paused and Ended. */
  export const activeOf = (list: Automation[]) => list.filter((a) => a.enabled).sort((a, b) => (a.nextRunAt ?? '9').localeCompare(b.nextRunAt ?? '9'));
  /** Paused by the user, or a one-time schedule that has run. */
  export const stateLabel = (a: Automation) => (a.enabled ? null : a.disabledReason === 'schedule-exhausted' ? 'Ended' : 'Paused');
</script>
