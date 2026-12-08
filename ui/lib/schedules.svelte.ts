import { api, store } from './api.ts';

/** A schedule from Amp's `listAutomations`, as `/api/automations` returns it; `prompt` only from `/api/automations/<id>`. */
export type Automation = {
  id: string; title: string; schedule: string | null; enabled: boolean; disabledReason: string | null;
  nextRunAt: string | null; lastRunAt: string | null; lastRunError: string | null;
  threadId: string | null; threadTitle: string | null; spaceId: string | null; prompt?: string;
};

/**
 * Amp's schedules, shown on the chat or Space they wake (docs/build-plan.md, "Schedules on their work"). One list for
 * the whole page, read on first use and every minute after, so sidebar markers and headers agree.
 */
export const schedules = $state<{ list: Automation[] | null; error: string | null }>({ list: null, error: null });

/** The person's own time zone adds nothing to a label: "Weekdays, 6:00 AM America/Denver" reads "Weekdays, 6:00 AM". */
const ownZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneSrc = ownZone?.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// Only the whole zone name, bare or in parentheses, with an optional "in" before it: never part of "UTC+2" or "Etc/UTC".
const zoneRe = zoneSrc ? new RegExp(`\\s*(?:in\\s+)?(?:\\(${zoneSrc}\\)|(?<![\\w/+-])${zoneSrc}(?![\\w/+:-]))`, 'g') : null;
const withoutOwnZone = (label: string) => (zoneRe ? label.replace(zoneRe, '').replace(/\s+,/g, ',').trim() : label);
const local = (a: Automation): Automation => (a.schedule ? { ...a, schedule: withoutOwnZone(a.schedule) } : a);

/** A read that started before the latest change or purge is dropped, so it cannot undo a just-made pause. */
let generation = 0;
export async function loadSchedules() {
  const g = ++generation;
  try {
    const list = (await api<Automation[]>('automations')).map(local);
    if (g !== generation) return;
    schedules.list = list;
    schedules.error = null;
    store.set('schedules:last', JSON.stringify(list));
  } catch (e: any) {
    if (g !== generation) return;
    // Amp has no other sign of a schedule on a thread: the last list that loaded (kept for this account, like drafts)
    // still marks the work that has schedules, and `error` says it may be out of date.
    if (!schedules.list) try { const last = JSON.parse(store.get('schedules:last') ?? 'null'); if (Array.isArray(last)) schedules.list = last; } catch { /* Nothing kept. */ }
    schedules.error = e.message;
  }
}
/** App reads on load and every minute while access holds (App.svelte); it purges on refused access. */
export function purgeSchedules() {
  generation++;
  schedules.list = null;
  schedules.error = null;
}

/** Schedules that wake this thread; for a Space, also those that wake a thread inside it. Active first, soonest next. */
export function schedulesOn(id: string, space = false): Automation[] {
  return (schedules.list ?? [])
    .filter((a) => a.threadId === id || (space && a.spaceId === id))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? '9').localeCompare(b.nextRunAt ?? '9'));
}

/** Paused by the user, or a one-time schedule that has run; null while active. */
export const stateOf = (a: Automation) => (a.enabled ? null : a.disabledReason === 'schedule-exhausted' ? 'Ended' : 'Paused');

/** Replaces one schedule with Amp's answer, or drops it after a delete. */
export function putSchedule(id: string, a: Automation | null) {
  generation++;
  if (!schedules.list) return;
  schedules.list = a ? schedules.list.map((x) => (x.id === id ? local({ ...x, ...a }) : x)) : schedules.list.filter((x) => x.id !== id);
}

/** "Tue 5:00 PM" within 6 days either way, else "Dec 2, 10:00 AM", so a weekday never means last week. */
export function nextRun(iso: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  const soon = Math.abs(d.getTime() - Date.now()) < 6 * 864e5;
  return d.toLocaleString(undefined, soon ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
