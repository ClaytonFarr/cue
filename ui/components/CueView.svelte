<script lang="ts">
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import { onDestroy, onMount, tick } from 'svelte';
  import { api, store, FAKE_PREVIEW, BROWSER_SPEECH } from '../lib/api.ts';
  import { createDictation, dictation } from '../lib/dictation.svelte.ts';
  import { createBrowserDictation, browserDictation } from '../lib/browser-speech.svelte.ts';
  import { inCall, startCall } from '../lib/voice.svelte.ts';
  import { CUE_THEMES, cueTheme, cueBar, setCueBar, setCueTheme, cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { CUE_GLYPHS } from '../lib/cue-themes.ts';
  import puckArt from '../assets/puck.webp';
  import { puck, loadPuck } from '../lib/puck.svelte.ts';
  import type { CueChange, CueAsk, CueSource } from '../../server/cue-store.ts';
  import type { CueService } from '../../server/cue-service.ts';
  import type { CoordinatorRead } from '../lib/coordinator.ts';
  import { views } from '../lib/views.ts';
  import CueDirections, { type CueSplit } from './CueDirections.svelte';
  import type { CueDirectionView } from '../../server/cue-direction.ts';
  import Icon from './Icon.svelte';
  import PuckModelPicker from './PuckModelPicker.svelte';

  let { active = true, version = 0, workOpen = false, projectNames = {}, titles = {}, onwork, onpuck }: { active?: boolean; version?: number; workOpen?: boolean; projectNames?: Record<string, string>; titles?: Record<string, string>; onwork: (keyboard: boolean) => void; onpuck: () => void } = $props();
  type Snapshot = Awaited<ReturnType<CueService['read']>>;
  let snapshot = $state<Snapshot | null>(null);
  let workRead = $state<CoordinatorRead | null>(null);
  let workError = $state('');
  let error = $state('');
  let busy = $state(false);
  let selected = $state<string | null>(null);
  let pane = $state<'overview' | 'evidence' | null>(null);
  let evidence = $state<CueSource | null>(null);
  let work = $state<CueSource | null>(null);
  let now = $state(Date.now());
  let narrow = $state(matchMedia('(max-width: 850px)').matches);
  let returnFocus: HTMLElement | null = null;
  let side = $state<HTMLElement>();
  let field = $state<HTMLTextAreaElement>();
  let drafts = $state<Record<string, string>>({});
  // Home's input is a Puck draft: Continue hands it to Puck's own composer, which starts the conversation.
  let dockH = $state(150);
  let colsW = $state(0);
  let homeDraft = $state(store.get('compose:cue:home') ?? '');
  $effect(() => store.set('compose:cue:home', homeDraft));
  loadPuck();
  function continueWithPuck(e: SubmitEvent) {
    e.preventDefault();
    const text = homeDraft.trim();
    if (!text) return;
    if (recording.busy || recording.canRetry) return say('Finish or discard the dictation first.');
    if (suggestion && text === suggestion) { homeDraft = ''; void choose(ordered[0]); return; }
    const before = store.get('puck:new')?.trim();
    store.set('puck:new', before ? `${before}\n\n${text}` : text);
    homeDraft = '';
    onpuck();
  }
  // The prototype's glyphs, with the current theme's replacements.
  const glyph = (n: string) => CUE_THEMES[cueTheme.id].glyphs?.[n] ?? CUE_GLYPHS[n];
  // Controls shown for parity whose function comes later say so, as the prototype's toast does.
  let toast = $state(''); let toastTimer = 0;
  function say(text: string) { toast = text; clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (toast = ''), 7000); }
  // Voice uses the same services as Puck's composer: Mac dictation and calls in the app, local browser dictation and calls
  // on the orb's development server (docs/voice-input-design.md), and none in the fixture preview.
  let dictating: string | null = null;
  const recording = (BROWSER_SPEECH ? createBrowserDictation : createDictation)((words) => {
    const add = (t: string) => t + (t && !/\s$/.test(t) ? ' ' : '') + words;
    if (dictating) { drafts[dictating] = add(drafts[dictating] ?? ''); store.set(`compose:cue:${dictating}`, drafts[dictating]); }
    else homeDraft = add(homeDraft);
    void tick().then(() => field?.focus({ preventScroll: true }));
  });
  onDestroy(() => recording.destroy());
  $effect(() => { const m = recording.error || recording.message; if (m) say(m); });
  async function dictate() {
    if (FAKE_PREVIEW) return say('Voice is off in this preview. In the app, the mic adds your words to this draft.');
    if (inCall()) return say('The call is using the microphone.');
    if (recording.recording) return recording.stop();
    if (recording.canRetry) return recording.retry();
    if (recording.busy) return;
    if (dictation.active || browserDictation.active) return say('Another dictation is using the microphone.');
    dictating = selected && current && pane !== 'overview' ? current.id : null;
    await requestVoice('dictate', () => recording.start());
  }
  async function talkNow(onAsk: boolean) {
    if (onAsk) return say('Talking about one ask comes with direction. Talk on Home calls Puck.');
    if (FAKE_PREVIEW) return say('Voice is off in this preview. In the app, Talk starts a call with Puck.');
    if (recording.busy) await recording.stop();
    if (recording.error || dictation.active || browserDictation.active) return;
    // The call shows in the floating call bar, which opens its Puck conversation; Cue stays where it is.
    await requestVoice('talk', () => startCall({ kind: 'puck', thread: null, title: 'Puck' }));
  }
  let more = $state<HTMLElement>();
  const themeIds = Object.keys(CUE_THEMES);
  let strip = $state<HTMLElement>();
  // The bar opens on the current theme: focus its radio and centre it within the strip only, so the page never scrolls sideways.
  $effect(() => { (strip?.querySelector('input:checked') as HTMLElement | null)?.focus({ preventScroll: true }); });
  $effect(() => { const l = strip?.querySelector(`input[value="${cueTheme.id}"]`)?.parentElement; if (strip && l) strip.scrollLeft = l.offsetLeft - (strip.clientWidth - l.offsetWidth) / 2; });
  const closeBar = async () => { setCueBar(false); await tick(); (document.querySelector('#cue-draft, #cue-home') as HTMLElement | null)?.focus({ preventScroll: true }); };
  const stepTheme = (by: number) => setCueTheme(themeIds[(themeIds.indexOf(cueTheme.id) + by + themeIds.length) % themeIds.length]);
  const asks = $derived(snapshot?.record.asks ?? []);
  const current = $derived(asks.find(a => a.id === selected));
  const open = $derived(asks.filter(a => a.state === 'open' || (a.state === 'parked' && a.returnAt !== null && a.returnAt <= now)));
  const pressing = (a: CueAsk) => Boolean(a.blocking || (a.dueAt !== null && a.dueAt <= now + 3 * 86400000));
  const ordered = $derived([...open.filter(pressing), ...open.filter(a => !pressing(a))]);
  const cards = $derived(ordered.filter(pressing).slice(0, 3));
  const rows = $derived(ordered.filter(a => !cards.some(c => c.id === a.id)));
  const done = $derived(asks.filter(a => a.state === 'resolved'));
  // Home offers its first ask as the reply (prototype): Tab fills it, Enter opens it.
  const suggestion = $derived(!selected && ordered[0] && subject(ordered[0].subject) ? `Start with ${subject(ordered[0].subject)!.title}` : '');
  const extra = $derived(rows.filter(pressing));
  const priorityLine = $derived(snapshot?.record.priorities.filter(p => p.retiredAt === null && (p.expiresAt === null || p.expiresAt > now)).at(-1)?.text ?? 'Default priority');
  // Relative day words, as in the prototype ("Due Friday", "Open since yesterday"); a full date only beyond a week.
  const day = (t: number) => { const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000); return d === 0 ? 'today' : d === -1 ? 'yesterday' : d === 1 ? 'tomorrow' : Math.abs(d) < 7 ? new Date(t).toLocaleDateString(undefined, { weekday: 'long' }) : new Date(t).toLocaleDateString(); };
  const waitText = (a: CueAsk) => a.blocking ? `Blocking ${a.blocking}` : a.dueAt !== null ? `Due ${day(a.dueAt)}` : `Open since ${day(a.openedAt)}`;
  // Layout choices come from the theme definition, not its name.
  const look = $derived(CUE_THEMES[cueTheme.id]);
  const greeting = $derived(new Date(now).getHours() < 12 ? 'Good morning' : new Date(now).getHours() < 18 ? 'Good afternoon' : 'Good evening');
  // What's in Play: one column per project, bands by what the person owes, then Amp's loaded work.
  // Columns are keyed by project id when known, so a rename or two same-named projects stay correct.
  const column = (a: CueAsk) => { const p = subject(a.subject)?.project; return p?.id ?? p?.name ?? 'Personal'; };
  // Loaded Work rows without a project id join the column of a known project with the same name.
  // Both the current name and the name saved in the Cue record (before a rename) identify the project.
  const namedColumns = $derived(new Map([
    ...(snapshot?.record.subjects ?? []).flatMap(s => 'unavailable' in s || !s.project ? [] : [[s.project.name, s.project.id ?? s.project.name] as [string, string]]),
    ...asks.map(a => [subject(a.subject)?.project?.name ?? 'Personal', column(a)] as [string, string]),
  ]));
  const workColumn = (row: { projectId: string | null; projectName: string | null }) => row.projectId ?? namedColumns.get(row.projectName ?? 'Personal') ?? row.projectName ?? 'Personal';
  const parkedNow = (a: CueAsk) => a.state === 'parked' && !(a.returnAt !== null && a.returnAt <= now);
  const bands = $derived([
    { title: 'Needs You', rows: open, quiet: false },
    { title: 'Parked', rows: asks.filter(parkedNow), quiet: false },
    { title: 'Completed', rows: done, quiet: true },
  ]);
  const columns = $derived.by(() => {
    const seen = new Map<string, { key: string; name: string; id: string | null }>();
    for (const a of asks) { const p = subject(a.subject)?.project; seen.set(column(a), { key: column(a), name: p?.name ?? 'Personal', id: p?.id ?? null }); }
    for (const row of workRead?.work ?? []) { const key = workColumn(row); if (!seen.has(key)) seen.set(key, { key, name: (row.projectId && projectNames[row.projectId]) || row.projectName || 'Personal', id: row.projectId ?? null }); }
    return [...seen.values()];
  });
  function subject(id: string) {
    const s = snapshot?.record.subjects.find(s => s.id === id);
    if (!s || 'unavailable' in s) return null;
    // A project renamed in Work shows its current name; the saved copy is the fallback when it is not loaded.
    const name = s.project?.id ? projectNames[s.project.id] : undefined;
    return s.project && name ? { ...s, project: { ...s.project, name } } : s;
  }
  let homeHeading = $state<HTMLElement>();
  let subjectHeading = $state<HTMLElement>();
  async function goHome() { selected = null; work = null; split = null; correcting = null; await tick(); homeHeading?.focus({ preventScroll: true }); }
  async function refresh() {
    try {
      const next = await api<Snapshot>('cue');
      if (snapshot && next.generation !== snapshot.generation) { error = 'This page is out of date. Reload to see the latest; this draft has not been sent.'; return; }
      if (!snapshot || next.record.revision >= snapshot.record.revision) snapshot = next;
      if (!arrived) { await loadDirections(); arrived = true; arrive(); } else void loadDirections();
      error = '';
    }
    catch (e: any) { error = failure(e); }
  }
  const failure = (e: any) => e instanceof TypeError ? 'Cue could not reach the helper.' : e.message;
  // Direction (docs/intent-and-direction.md, Direction and receipts). Leg states come from the helper's operation journal.
  let dirView = $state<{ enabled: boolean; directions: CueDirectionView[] } | null>(null);
  let split = $state<CueSplit | null>(null);
  let correcting = $state<string | null>(null);
  let sending = $state(false);
  const loadDirections = () => api<typeof dirView>('cue/directions').then(v => { dirView = v; }, () => {});
  const askDirections = $derived(dirView?.directions.filter(d => d.ask === selected) ?? []);
  // A split is kept per ask with its ID, so a reload or a repeated Send uses the same record and cannot send twice.
  $effect(() => { if (selected) store.set(`cue:split:${selected}`, split && split.ask === selected ? JSON.stringify(split) : null); });
  const workOf = (thread: string) => {
    const a = asks.find(a => a.state !== 'resolved' && a.sources[0]?.thread === thread) ?? asks.find(a => a.sources[0]?.thread === thread);
    const s = a ? subject(a.subject) : null;
    return { title: s?.title || titles[thread] || 'This work', project: s?.project ?? null };
  };
  const workName = (thread: string) => workOf(thread).title;
  const legSummary = (d: CueDirectionView) => {
    const n = (s: string) => d.legs.filter(l => l.state === s).length, all = d.legs.length;
    if (n('received') === all) return all === 1 ? 'Received' : 'All received';
    return [n('received') && `${n('received')} received`, n('unconfirmed') && `${n('unconfirmed')} not confirmed`, (n('reserved') + n('dispatching')) && `${n('reserved') + n('dispatching')} sending or waiting`, n('cancelled') && `${n('cancelled')} not sent`].filter(Boolean).join(' · ');
  };
  /** Sends the draft as written to the work that asked; `several` first shows it going to every piece of work with an open ask. */
  async function direct(several = false) {
    if (!current || sending) return;
    const text = (drafts[current.id] ?? '').trim();
    if (!text) return several ? say('Write the direction first, then choose Send to More Work.') : undefined;
    if (!dirView?.enabled) return say('Sending direction is not enabled here yet. Your draft is kept.');
    if (recording.busy || recording.canRetry) return say('Finish or discard the dictation first.');
    if (split) return say('Send or discard the split above first. Your draft is kept.');
    sending = true;
    try {
      const plan = await api<{ legs: CueSplit['legs']; why: string | null; straight: boolean }>('cue/direction/plan', { ask: current.id, text, ...(several ? { several } : {}) });
      split = { id: `d-${crypto.randomUUID()}`, ask: current.id, text, corrects: correcting, why: plan.why, legs: plan.legs };
      error = '';
      // The split's Send must be visible above the dock; focus stays in the composer with the draft.
      if (!plan.straight) { toast = ''; await tick(); document.querySelector('.handoff:not(.sent) .chips')?.scrollIntoView({ block: 'nearest' }); }
      if (plan.straight) { sending = false; await commit(); }
    } catch (e: any) { error = `${failure(e)} Nothing was sent.`; }
    finally { sending = false; }
  }
  async function commit() {
    if (!split || sending) return;
    const s = split;
    sending = true;
    try {
      dirView = await api('cue/direction', { id: s.id, ask: s.ask, text: s.text, corrects: s.corrects, legs: s.legs.map(l => ({ destination: l.destination, text: l.text })) });
      split = null; correcting = null; error = '';
      drafts[s.ask] = ''; store.set(`compose:cue:${s.ask}`, null);
      await tick(); const sentNow = document.querySelector(`[data-direction="${s.id}"]`) as HTMLElement | null;
      sentNow?.scrollIntoView({ block: 'nearest' }); sentNow?.focus({ preventScroll: true });
      const mine = dirView?.directions.find(d => d.id === s.id)?.legs ?? [];
      const waiting = mine.filter(l => l.state === 'reserved' && (l.held || l.review));
      say(waiting.length ? `${waiting.map(l => workName(l.destination)).join(' and ')} waits behind your earlier direction; it goes once that one is received.`
        : s.legs.length === 1 ? `Sent to ${workName(s.legs[0].destination)}.` : `Sent to ${s.legs.length} pieces of work, each with its own receipt.`);
    } catch (e: any) {
      // The split keeps its ID: if the first try did arrive, sending again finds the same record and sends nothing new.
      error = e instanceof TypeError ? 'Cue could not reach the helper, so it is not known whether this was sent. Send again checks first and cannot send twice.' : failure(e);
      // A split made before the evidence changed cannot be reused; the draft stays for a fresh split.
      if (e.status === 409 && /fresh split/.test(e.message)) split = null;
    } finally { sending = false; }
  }
  async function leg(operation: string, action: 'check' | 'cancel' | 'abandon') {
    sending = true;
    try {
      dirView = await api(`cue/direction/legs/${operation}/${action}`, {}); error = '';
      const now = dirView?.directions.flatMap(d => d.legs).find(l => l.operation === operation);
      if (action === 'check') say(now?.state === 'received' ? 'Received.' : now?.look === 'absent' ? 'Not in that work. You can mark it not sent.' : 'Still not confirmed. Nothing was sent again.');
      if (action === 'abandon') say(now?.state === 'cancelled' ? 'Marked not sent. Later direction to this work can go.' : now?.state === 'received' ? 'It had arrived after all: Received.' : 'Not marked: Cue could not confirm it is absent. Nothing was sent.');
    } catch (e: any) { error = failure(e); } finally { sending = false; }
    // The pressed button may be gone; focus stays on that leg.
    await tick(); (document.querySelector(`[data-leg="${operation}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  }
  async function correct(id: string) {
    correcting = id;
    await tick(); field?.focus({ preventScroll: true });
  }
  // Coming back (prototype "Come Back Tomorrow"): one line, written once per arrival from what changed since the page was
  // last visible, so it never shifts while the person reads. Nothing changed and the same day: no line at all.
  let awayNote = $state('');
  // Read at arrival, not at load: the stored time is scoped to the verified account, known only after the first reply.
  let seenAt: number | null = null;
  function arrive() {
    const prior = seenAt ?? (Number(store.get('cue:seen')) || null);
    seenAt = Date.now();
    store.set('cue:seen', String(seenAt));
    if (!prior || !snapshot) return;
    const name = (a: CueAsk) => subject(a.subject)?.title ?? 'An ask';
    const back = asks.filter(a => a.state === 'parked' && a.returnAt !== null && a.returnAt > prior && a.returnAt <= seenAt!);
    const fresh = open.filter(a => a.openedAt > prior && !back.includes(a));
    const otherDay = new Date(prior).toDateString() !== new Date(seenAt).toDateString();
    const older = otherDay ? open.filter(a => a.openedAt <= prior && !back.includes(a)) : [];
    const landed = [...new Set((dirView?.directions ?? []).flatMap(d => d.legs.filter(l => l.state === 'received' && (l.updated ?? 0) > prior).map(l => workName(l.destination))))];
    const list = (xs: string[]) => xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
    const parts = [
      back.length > 3 ? `${back.length} parked asks came back as you asked.` : back.length ? `${list(back.map(name))} came back as you asked.` : '',
      fresh.length ? `${fresh.length === 1 ? `${name(fresh[0])} is new` : `${fresh.length} new asks`} since you were last here.` : '',
      older.length ? `${older.length} still open from ${new Date(prior).toDateString() === new Date(seenAt - 86400000).toDateString() ? 'yesterday' : 'before'}.` : '',
      landed.length ? `${list(landed)} received your direction.` : '',
    ].filter(Boolean);
    if (parts.length) awayNote = parts.join(' ');
  }
  let arrived = false;
  onMount(() => {
    const mark = () => { if (document.visibilityState === 'visible') { seenAt = Date.now(); store.set('cue:seen', String(seenAt)); } };
    const tick15 = setInterval(mark, 15000);
    const vis = () => { if (document.visibilityState === 'visible' && arrived) arrive(); else if (document.visibilityState === 'hidden') store.set('cue:seen', String(Date.now())); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(tick15); document.removeEventListener('visibilitychange', vis); };
  });
  // While a leg is sending, follow it closely; otherwise the 15-second refresh is enough.
  $effect(() => {
    if (!dirView?.directions.some(d => d.legs.some(l => l.state === 'dispatching' || (l.state === 'reserved' && !l.held && !l.review && !l.archived)))) return;
    const t = setInterval(() => void loadDirections(), 1500);
    return () => clearInterval(t);
  });
  // Catch-up runs automatically (docs/amp-routes.md, Cue catch-up): the helper checks Amp's thread list without a
  // model call and reads only work that finished since its last look. "Catching up" shows only while a check takes
  // long enough to notice. Home says when it last checked, and when a check fails it says so and keeps saying it
  // until one succeeds: an all-clear counts only after a successful check (README, No false all-clears).
  let reading = $state(false);
  let checking = false;
  let sync = $state<{ ok: boolean; at: number; empty: boolean } | null>(null);
  const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  async function catchUp() {
    if (checking) return;
    checking = true;
    const slow = setTimeout(() => (reading = true), 1500);
    try {
      const r = await api<{ asks: { revision: boolean }[]; checked: number; first: boolean }>('cue/catch-up', {});
      sync = { ok: true, at: Date.now(), empty: r.checked === 0 };
      const added = r.asks.filter(a => !a.revision).length, revised = r.asks.length - added;
      if (r.asks.length) { await refresh(); say(added ? `${added} new ask${added === 1 ? '' : 's'} from your work.` : `Updated ${revised} ask${revised === 1 ? '' : 's'} from your work.`); }
    } catch (e: any) { if (e.status !== 403) sync = { ok: false, at: Date.now(), empty: sync?.empty ?? false }; }
    finally { clearTimeout(slow); reading = false; checking = false; }
  }
  // Try Now disappears once a check works; focus goes back to Home instead of the page body.
  async function retryCatchUp() {
    await catchUp();
    await tick();
    if (!document.activeElement || document.activeElement === document.body) homeHeading?.focus({ preventScroll: true });
  }
  onMount(() => {
    void catchUp();
    const every = setInterval(() => { if (active && document.visibilityState === 'visible') void catchUp(); }, 180_000);
    const back = () => { if (active && document.visibilityState === 'visible') void catchUp(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(every); document.removeEventListener('visibilitychange', back); };
  });
  async function change(change: CueChange) {
    if (!snapshot || busy) return;
    busy = true;
    try { snapshot = await api<Snapshot>('cue', { generation: snapshot.generation, revision: snapshot.record.revision, change }); error = ''; }
    catch (e: any) { error = failure(e); }
    finally { busy = false; }
  }
  async function openWork(source: CueSource) {
    work = source; pane = null;
    await tick(); document.getElementById('cue-work-back')?.focus({ preventScroll: true });
  }
  async function choose(a: CueAsk) {
    selected = a.id; work = null; pane = null; correcting = null;
    drafts[a.id] ??= store.get(`compose:cue:${a.id}`) ?? '';
    try { split = JSON.parse(store.get(`cue:split:${a.id}`) ?? 'null'); } catch { split = null; }
    await tick(); subjectHeading?.focus({ preventScroll: true });
  }
  // Evidence opens on its summary (evidence = null); a source's transcript is one step deeper in the same sheet.
  async function openPane(next: 'overview' | 'evidence', source?: CueSource | null) {
    if (!pane) returnFocus = document.activeElement as HTMLElement;
    pane = next;
    if (source !== undefined) evidence = source;
    await tick();
    // The overview covers the page, so focus moves into it; narrow evidence also covers the page.
    if (narrow || next === 'overview') side?.querySelector('button')?.focus();
  }
  let sourceOpener: string | null = null;
  async function showSource(source: CueSource) {
    sourceOpener = `${source.thread}:${source.message}`;
    evidence = source;
    await tick(); (side?.querySelector('.ev-back') as HTMLElement | null)?.focus({ preventScroll: true });
  }
  async function backToSummary() {
    evidence = null;
    await tick();
    (side?.querySelector(`[data-source="${sourceOpener}"]`) as HTMLElement | null ?? side?.querySelector('button') as HTMLElement | null)?.focus({ preventScroll: true });
  }
  async function closePane() {
    pane = null;
    await tick();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }
  function stale(a: CueAsk) { return a.sources.some(s => snapshot?.staleSources.some(t => JSON.stringify(s) === JSON.stringify(t))); }
  $effect(() => {
    void version;
    if (active) {
      void refresh();
      api<CoordinatorRead>('coordinator').then(next => { workRead = next; workError = ''; }, e => workError = e.message);
    }
  });
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); if (active) void refresh(); }, 15000);
    const media = matchMedia('(max-width: 850px)');
    const resize = () => narrow = media.matches;
    media.addEventListener('change', resize);
    return () => { clearInterval(timer); media.removeEventListener('change', resize); };
  });
</script>

{#snippet tc(a: CueAsk, lead = false)}{@const s = subject(a.subject)}<button class="tc ask-card" data-ask={a.id} class:lead style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="tc-h"><span class="tc-p">{s?.project?.name ?? 'Personal'}</span><span class="tc-t">{s?.title ?? 'Unavailable Subject'}</span><span class="tc-q">{a.question}</span></span><span class="tc-b"><span class="tc-w">{waitText(a)}</span></span></button>{/snippet}
{#snippet ar(a: CueAsk)}{@const s = subject(a.subject)}<button class="ar ask-row" data-ask={a.id} style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? 'Personal'}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b> · {a.question}</span><span class="w" class:due={pressing(a)}>{waitText(a)}</span></button>{/snippet}
{#snippet ur(a: CueAsk)}{@const s = subject(a.subject)}<button class="ur outcome" style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? 'Personal'}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b> · {a.outcome}</span><span class="when">{new Date(a.updatedAt).toLocaleDateString()}</span></button>{/snippet}
{#snippet puckImage()}<img class="puck" src={puck.settings?.avatar.image || puckArt} alt="" onerror={e => { const img = e.currentTarget as HTMLImageElement; if (!img.src.endsWith(puckArt)) img.src = puckArt; }} />{/snippet}
{#snippet wv()}<span class="wv" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
{#snippet talk()}<button class="talk-big" onclick={() => talkNow(false)}>{@render wv()}Talk</button>{/snippet}
{#snippet pi(n: string, cls = '')}<svg class="pi {cls}" viewBox="0 0 20 20" aria-hidden="true"><path d={glyph(n)} /></svg>{/snippet}
{#snippet pri()}<span class="pri">{priorityLine} · <button class="text-btn" onclick={() => openPane('overview')}>Change</button></span>{/snippet}
{#snippet unopened()}<div class="boot now" role="alert"><h1>Couldn't open this</h1><p>Cue couldn't load this part of the page.</p><div class="actions"><button class="primary" onclick={() => location.reload()}>Reload</button></div></div>{/snippet}
{#snippet pulse()}<span class="pulse small" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
<!-- Home's headline when nothing is open. "Nothing needs you" only after a check succeeded; before the first one it is
     catching up; a new account with no work yet gets the zero state. -->
{#snippet quietText()}<div class="quiet-state">{#if !sync}<p class="quiet-h">Catching up on your work…</p>
  {:else if sync.ok && sync.empty && !asks.length}<p class="quiet-h">You're all set.</p><p class="quiet-sub">When your work needs a decision from you, it shows up here. Talk, or type below, to start something.</p>
  {:else if sync.ok}<p class="quiet-h">Nothing needs you right now.</p>
  {:else}<p class="quiet-h">Nothing saved needs you.</p>{/if}{#if sync}{@render syncLine()}{/if}</div>{/snippet}
<!-- What the last check covered. Quiet when it worked; plain and persistent when it did not. -->
{#snippet syncLine()}{#if reading}<p class="sync">{@render pulse()}Catching up on your work…</p>
  {:else if sync && !sync.ok}<p class="sync failed" role="status">Couldn't check for new work at {clock(sync.at)}. Trying again in a few minutes. <button class="text-btn" onclick={retryCatchUp}>Try Now</button></p>
  {:else if sync && !(sync.empty && !asks.length)}<p class="sync">Checked your work at {clock(sync.at)}</p>{/if}{/snippet}
{#snippet doneRows()}{#each done.slice(0, 4) as a (a.id)}{@render ur(a)}{/each}{/snippet}

<svelte:window onkeydown={e => { if (active && e.key === ' ' && !pane && !selected && !(e.target instanceof Element && e.target.closest('input, textarea, button, select, a, [contenteditable], aside.flyout, dialog'))) { e.preventDefault(); void talkNow(false); return; } if (active && cueBar.open && !pane && e.key === 'Escape') { void closeBar(); return; } if (active && pane && e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('aside.flyout, .menu, dialog'))) { e.preventDefault(); void closePane(); } }} />
<section class="cue" class:split={pane === 'evidence'} aria-label="Cue" style:--dock-h="{dockH}px">
  <div class="primary" inert={narrow && pane === 'evidence'}>
    {#if error && snapshot}<div class="error" role="alert">{error} <button onclick={refresh}>Try Again</button></div>{/if}
    {#if !snapshot}{#if error}<div class="boot now" role="alert"><h1>Couldn't open your saved work</h1><p>Your asks and drafts are still saved. Try again in a moment.</p><div class="actions"><button class="btn" onclick={refresh}>Try Again</button></div></div>
      {:else}<div class="boot soon" role="status"><span class="pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><h1>Opening Cue</h1></div>{/if}
    {:else if selected}
      {#if work && current}<div class="work-view" inert={pane === 'overview'}><div class="work-heading"><button id="cue-work-back" onclick={async () => { work = null; await tick(); field?.focus({ preventScroll: true }); }}>← Back to {subject(current.subject)?.title ?? 'Cue'}</button><span>Replying in {titles[work.thread] ?? 'this conversation'} · Separate Draft</span></div>
        {#key work.thread}{#await views.chat() then { default: ChatView }}<ChatView id={work.thread} sourceMessage={work.message} active={active && !pane} onopenthread={(thread, _title, message) => openPane('evidence', { thread, message: message ?? '', hash: '' })} />{:catch}{@render unopened()}{/await}{/key}
      </div>{/if}
      <div class="subject-scroll" hidden={Boolean(work)} inert={pane === 'overview'}>
      {#if current && subject(current.subject)}
        {@const s = subject(current.subject)!}
        <article class="subject" style={cueProjectStyle(s.project?.id)}>
          <button class="home-link" onclick={goHome}>‹ Home</button>
          <div class="thing ask">
          <header class="hd"><p class="where"><span class="proj">{s.project?.name ?? 'Personal'}</span><span class="eff">{s.title}</span>{#if current.blocking}<span class="kind">Work is stopped until you answer</span>{:else if current.dueAt !== null}<span class="kind">Due {day(current.dueAt)}</span>{/if}</p>
          <h1 bind:this={subjectHeading} tabindex="-1">{current.question}</h1></header>
          <div class="bd">
          <p class="body summary">{current.summary}</p>
          {#if current.blocking}<p class="reason">Waiting on this answer: {current.blocking}</p>{/if}
          {#if current.dueAt !== null}<p class="reason">External due date: {new Date(current.dueAt).toLocaleString()}</p>{/if}
          {#if current.pending || stale(current)}<section class="hold" role="status"><p>Evidence changed. Your draft is retained; direction is on hold.</p>{#if current.pending}<p>{current.pending.summary}</p><button disabled={busy} onclick={() => change({ kind: 'review', id: current.id })}>Review Update</button>{:else}<p>A new source-grounded readout is needed before answering.</p>{/if}</section>{/if}
          <div class="chips actions">
            <button class="btn quiet" disabled={busy} title="Park until you bring it back" onclick={() => change({ kind: 'park', id: current.id, until: null }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Not now</button>
            {#if current.state === 'parked'}<button class="btn" disabled={busy} onclick={() => change({ kind: 'resume', id: current.id }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Bring Back Now</button>{/if}
            <span class="spacer"></span><button class="text-btn" onclick={() => say('Correcting an ask comes with direction. Until then, say what is wrong in Puck.')}>Not Right?</button>
            <button class="text-btn" onclick={() => openPane('evidence', null)}>See Evidence</button>
            {#if current.sources[0]}<button class="text-btn" onclick={() => openWork(current.sources[0])}>Open Work</button>{/if}
          </div>
          {#if current.state === 'parked'}<p class="reason">Parked{current.returnAt ? ` until ${new Date(current.returnAt).toLocaleString()}` : ' until you bring it back'} · Still unresolved</p>{/if}
          <CueDirections bind:split directions={askDirections} question={current.question} busy={sending} work={workOf} onsend={commit} oncancel={() => { split = null; void tick().then(() => field?.focus({ preventScroll: true })); }} onleg={leg} oncorrect={correct} />
          </div></div>
          {#if ordered.find(a => a.id !== current.id && subject(a.subject))}{@const n = ordered.find(a => a.id !== current.id && subject(a.subject))!}{@const ns = subject(n.subject)!}<button class="nx-under" onclick={() => choose(n)}>Next<i class="sq" style={cueProjectStyle(ns.project?.id)}></i><b>{ns.title}</b></button>{/if}
        </article>
      {:else}<article class="subject"><button class="home-link" onclick={goHome}>‹ Home</button><h1>This subject is unavailable</h1><p>The saved history has not been replaced. Recover source access, then refresh.</p></article>{/if}
      </div>
    {:else}
      <div class="home-scroll" inert={pane === 'overview'}><div class="stage"><h1 class="visually-hidden" bind:this={homeHeading} tabindex="-1">Cue</h1>
      {#if awayNote}<p class="cue-note away" role="status">{awayNote} <button class="text-btn" onclick={async () => { awayNote = ''; await tick(); homeHeading?.focus({ preventScroll: true }); }}>Got It</button></p>{/if}
      {#if look.frame === 'board'}
        <section class="home f-board"><div class="tile b-hero">{@render puckImage()}{@render talk()}{#if open.length}{@render pri()}{@render syncLine()}{:else}{@render quietText()}{/if}</div>
          {#each cards as a (a.id)}{@render tc(a)}{/each}
          {#if rows.length}<div class="tile b-asks needs"><h2>{cards.length ? 'Any Time' : 'Needs You'}</h2>{#if extra.length}<p class="also">{extra.length} more blocking or due soon</p>{/if}<div class="ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if done.length}<div class="tile b-done done"><h2>Done</h2>{@render doneRows()}</div>{/if}
        </section>
      {:else if look.frame === 'slots'}
        <section class="home f-slots">
          <div class="hero h-greeting"><p class="greet">{greeting}<small>{new Date(now).toLocaleDateString(undefined, { weekday: 'long' })} · {@render pri()}</small></p><div class="greet-side">{@render talk()}{@render puckImage()}</div></div>
          {#if !open.length}<div class="needs">{@render quietText()}</div>{:else}{@render syncLine()}{/if}
          {#if open.some(pressing)}<div class="slot now needs"><h3>Now</h3><div class="items pressing">{#each ordered.filter(pressing) as a (a.id)}{#if cards.includes(a)}{@render tc(a)}{:else}{@render ar(a)}{/if}{/each}</div></div>{/if}
          {#if open.some(a => !pressing(a))}<div class="slot"><h3>Any Time</h3><div class="items ask-rows">{#each ordered.filter(a => !pressing(a)) as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if done.length}<div class="slot done"><h3>Done</h3><div class="items">{@render doneRows()}</div></div>{/if}
        </section>
      {:else}
        <section class="home">
          <div class="hero">{@render puckImage()}{@render talk()}{#if !open.length}{@render quietText()}{:else}{@render syncLine()}{/if}</div>
          {#if open.length}<section class="hs needs"><h2><span>Needs You</span>{@render pri()}</h2>
            {#if look.pressing === 'spotlight' && cards.length}<div class="spot pressing">{@render tc(cards[0], true)}{#if cards.length > 1}<div class="spot-side">{#each cards.slice(1) as a (a.id)}{@render tc(a)}{/each}</div>{/if}</div>
            {:else if cards.length}<div class="tcards pressing">{#each cards as a (a.id)}{@render tc(a)}{/each}</div>{/if}
            {#if extra.length}<p class="also">{extra.length} more blocking or due soon</p>{/if}
            {#if rows.length}<div class="asks ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div>{/if}
          </section>{/if}
          {#if done.length}<section class="hs done"><h2><span>Done</span></h2>{@render doneRows()}</section>{/if}
        </section>
      {/if}
      </div></div>
    {/if}
    <footer class="dock" hidden={Boolean(work)} bind:offsetHeight={dockH}>
      <div class="deck"><button class="work-toggle" aria-label="Work" title="Work (⌘B)" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}><svg viewBox="0 0 24 24" class="pi" aria-hidden="true"><path d={glyph('menu')} /></svg></button><button class="play" aria-expanded={pane === 'overview'} onclick={() => pane === 'overview' ? closePane() : openPane('overview')}>{@render pi('up')}What's in Play</button></div>
      {#if snapshot && (!selected || (current && subject(current.subject)))}
        <!-- While What's in Play is open the box is a Puck draft, as on Home: what changed there goes to Puck, never to a work thread. -->
        {@const onAsk = Boolean(selected && current) && pane !== 'overview'}
        {@const value = onAsk ? drafts[current!.id] ?? '' : homeDraft}
        <form class="box" onsubmit={e => { e.preventDefault(); if (onAsk) void direct(); else continueWithPuck(e); }}>
          <button type="button" class="ib plus" aria-label="More actions" popovertarget="cue-more">{@render pi('plus')}</button>
          <!-- Text from this form goes to Puck, so this is Puck's model menu (Amp's setting; changing it opens Amp's settings page). -->
          <div class="mslot">{#if puck.settings?.model}<PuckModelPicker />{:else}<button type="button" class="cmodel" aria-label="Model: Auto" onclick={() => say("Puck's model is loading.")}>Auto{@render pi('down')}</button>{/if}</div>
          <label class="field"><span class="visually-hidden">{onAsk ? `Reply about ${subject(current!.subject)?.title}` : 'Reply, ask or direct'}</span><textarea id={onAsk ? 'cue-draft' : 'cue-home'} class="in" wrap="off" class:sug={!value && !onAsk && suggestion && pane !== 'overview'} rows="1" bind:this={field} {value}
            placeholder={pane === 'overview' ? 'What changed? For example “Finance before Product today”' : onAsk ? (correcting ? 'Correct your direction' : `Reply about ${subject(current!.subject)?.title}`) : suggestion || 'Ask or give direction'}
            oninput={e => { const v = e.currentTarget.value; if (onAsk) { drafts[current!.id] = v; store.set(`compose:cue:${current!.id}`, v); } else homeDraft = v; }}
            onkeydown={e => {
              if (e.key === 'Tab' && !e.shiftKey && !onAsk && pane !== 'overview' && !e.currentTarget.value && suggestion) { e.preventDefault(); homeDraft = suggestion; return; }
              if (e.key === 'Escape' && (recording.busy || recording.canRetry)) { e.preventDefault(); e.stopPropagation(); recording.cancel(); return; }
              if (e.key === 'Escape' && onAsk && correcting) { e.preventDefault(); e.stopPropagation(); correcting = null; return; }
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
            }}></textarea>{#if !value && !onAsk && suggestion && pane !== 'overview'}<kbd aria-hidden="true">Tab</kbd>{/if}</label>
          <button type="button" class="ib micb" class:on={recording.recording} aria-label={recording.recording ? 'Stop dictating' : recording.canRetry ? 'Retry dictation' : 'Dictate'} title={recording.recording ? 'Stop dictating' : recording.showTranscribing ? 'Transcribing…' : recording.readiness === 'starting' ? 'Getting ready · loading the speech models' : 'Dictate'} aria-pressed={recording.recording} aria-busy={recording.busy && !recording.recording} disabled={inCall()} onclick={dictate}>{@render pi('mic')}</button>
          {#if value.trim()}<button type="submit" class="ib go send" disabled={sending} aria-label={onAsk ? (dirView?.enabled ? 'Send direction' : 'Send (not enabled here yet)') : 'Send to Puck'} title={onAsk ? (dirView?.enabled ? 'Send direction' : 'Sending direction is not enabled here yet') : 'Send to Puck'}>{@render pi('send', 'i-send')}</button>
          {:else}<button type="button" class="ib go" aria-label={onAsk ? 'Talk about this' : 'Talk'} title={onAsk ? 'Talk about this' : 'Talk'} onclick={() => talkNow(onAsk)}><svg class="pi i-talk" viewBox="0 0 20 20" aria-hidden="true"><path d={glyph('talk')} /></svg></button>{/if}
        </form>
        <div id="cue-more" class="more" popover bind:this={more} onbeforetoggle={e => { if (e.newState !== 'open' || !more) return; const b = more.parentElement?.querySelector('.plus')?.getBoundingClientRect(); if (b) { more.style.left = `${b.left}px`; more.style.bottom = `${innerHeight - b.top + 10}px`; } }}>
          {#if onAsk}<button class="mi" onclick={() => { more?.hidePopover(); change({ kind: 'park', id: current!.id, until: null }); }}>Park Until You Bring It Back</button>
            <button class="mi" onclick={() => { more?.hidePopover(); const t = new Date(now); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); change({ kind: 'park', id: current!.id, until: t.getTime() }); }}>Park Until Tomorrow Morning</button>
            {#if current!.sources[0]}<button class="mi" onclick={() => { more?.hidePopover(); openPane('evidence', current!.sources[0]); }}>Open Source Conversation</button>{/if}
            <button class="mi" onclick={() => { more?.hidePopover(); void direct(true); }}>Send to More Work</button>{/if}
          <button class="mi" onclick={() => { more?.hidePopover(); say('Attaching files is not connected yet.'); }}>Attach a File</button>
        </div>
      {/if}
      {#if cueBar.open}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div class="themebar" role="group" aria-label="Theme" onkeydown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); stepTheme(e.key === 'ArrowLeft' ? -1 : 1); } }}>
        <div class="tb-seg" role="radiogroup" aria-label="Appearance">{#each [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']] as [v, label]}<label><input type="radio" name="cue-appearance" value={v} checked={cueTheme.appearance === v} onchange={() => setCueTheme(cueTheme.id, v)} />{label}</label>{/each}</div>
        <button type="button" class="tb-step" aria-label="Previous theme" onclick={() => stepTheme(-1)}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" /></svg></button>
        <div class="tb-strip" role="radiogroup" aria-label="Theme" bind:this={strip}>{#each Object.entries(CUE_THEMES) as [id, t]}<label><input type="radio" name="cue-theme" value={id} checked={cueTheme.id === id} onchange={() => setCueTheme(id)} />{t.name}</label>{/each}</div>
        <button type="button" class="tb-step next" aria-label="Next theme" onclick={() => stepTheme(1)}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5" /></svg></button>
        <button type="button" class="tb-done" onclick={closeBar}>Done</button>
      </div>{/if}
    </footer>
  </div>
  {#if toast}<div class="toast" role="status">{toast}</div>{/if}
  <!-- What's in Play covers Cue's content area from the top (the prototype's #over); the rail stays beside it, and the dock
       and its input stay live above it for comments. -->
  {#if pane}<aside bind:this={side} class="side" class:over={pane === 'overview'} style={pane === 'evidence' && current ? cueProjectStyle(subject(current.subject)?.project?.id) : undefined} aria-label={pane === 'overview' ? "What's in Play" : 'Evidence'} tabindex="-1">
    {#if pane === 'overview'}<div class="overview">
      <!-- The prototype's map: Current Priorities, then one column per project, bands by what is yours, running, completed and parked. -->
      <div class="sheet-head"><h2>What's in Play</h2><span class="spacer"></span><button class="btn" onclick={closePane}>Close</button></div>
      <section class="matters"><div class="matters-head"><h2>Current Priorities</h2><button class="text-btn" onclick={() => say('Changing priorities from Cue comes with direction. Until then they come from the saved record.')}>Change</button></div>
        {#if snapshot?.record.priorities.length}<ul class="priority-list">{#each snapshot.record.priorities as p}{@const off = p.retiredAt !== null || (p.expiresAt !== null && p.expiresAt <= now)}<li class:off><b>{p.text}</b><small>{[p.origin === 'user' ? 'You said' : 'Assumed', off && 'Not active now'].filter(Boolean).join(' · ')}</small></li>{/each}</ul>
        {:else}<p class="none">Default priority: work that is blocked first, then what waiting costs.</p>{/if}
      </section>
      <!-- One column per project while each gets 130px, as in the prototype; otherwise each band wraps its projects, each named. -->
      <div class="cols" class:stack={columns.length * 130 + (columns.length - 1) * 20 > colsW} style="--cols:{columns.length}" bind:clientWidth={colsW}>
        {#each columns as c (c.key)}<h3 style={cueProjectStyle(c.id)}><span class="mk">{c.name}</span></h3>{/each}
        {#snippet orow(a: CueAsk)}{@const st = subject(a.subject)}<button class="orow overview-row" data-ask={a.id} style={cueProjectStyle(st?.project?.id)} onclick={() => choose(a)}>{#if a.id === selected}<em>On now</em>{/if}<b>{st?.title ?? 'Unavailable Subject'}</b><small class="detail">{a.state === 'resolved' ? a.outcome : parkedNow(a) ? `Parked${a.returnAt ? ` until ${new Date(a.returnAt).toLocaleString()}` : ''} · Unresolved` : a.blocking ? a.blocking : a.dueAt !== null ? `Due ${day(a.dueAt)}` : `Open since ${day(a.openedAt)}`}</small></button>{/snippet}
        {#if open.length}<h4 class="band">Needs You</h4>{#each columns as c (c.key)}<div class="cell" data-project={c.name} style={cueProjectStyle(c.id)}>{#each open.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if workRead?.work.length}<h4 class="band">In Progress</h4>{#each columns as c (c.key)}<div class="cell run" data-project={c.name} style={cueProjectStyle(c.id)}>{#each workRead.work.filter(row => workColumn(row) === c.key) as row (row.id)}<div class="orow work-row" style={cueProjectStyle(c.id)}><em class:failed={row.state === 'error'}>{row.waitingOnInput ? 'Waiting for input' : row.state ? row.state[0].toUpperCase() + row.state.slice(1) : 'State unknown'}</em><b>{row.title}</b>{#if row.status}<small>{row.status}</small>{/if}</div>{/each}</div>{/each}{/if}
        {#if done.length}<h4 class="band">Completed</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} style={cueProjectStyle(c.id)}>{#each done.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if dirView?.directions.length}<h4 class="band">Earlier Directions</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} style={cueProjectStyle(c.id)}>{#each [...dirView.directions].reverse().filter(d => { const a = asks.find(a => a.id === d.ask); return a && column(a) === c.key; }) as d (d.id)}{@const a = asks.find(a => a.id === d.ask)!}<button class="orow direction-row" style={cueProjectStyle(subject(a.subject)?.project?.id)} onclick={() => choose(a)}><b>{subject(a.subject)?.title ?? 'Unavailable Subject'}</b><small class="detail">“{d.text}” · {legSummary(d)}</small></button>{/each}</div>{/each}{/if}
        {#if asks.some(parkedNow)}<h4 class="band">Parked</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} style={cueProjectStyle(c.id)}>{#each asks.filter(parkedNow).filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
      </div>
      {#if workError}<p role="status" class="cov">Work status is unavailable: {workError}. Saved asks remain separate.</p>{/if}
      {#if workRead}<p class="cov detail">In Progress comes from Amp: {workRead.coverage.loaded} conversations loaded · Limit {workRead.coverage.limit} · Partial account view · Observed {new Date(workRead.observedAt).toLocaleTimeString()} · <button class="text-btn work-toggle" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}>Browse in Work</button></p>{/if}
      {#if snapshot?.unavailable.subjects.length}<p role="status" class="cov">{snapshot.unavailable.subjects.length} saved subjects are unavailable under current source access. Their private history remains stored.</p>{/if}
    </div>
    {:else}{@const es = current ? subject(current.subject) : null}<header class="sheet-head" style={cueProjectStyle(es?.project?.id)}>{#if narrow}<button class="sh-back" onclick={closePane}>‹ Back to {es?.title ?? 'Home'}</button>{/if}<span class="spacer"></span><button class="sh-x" aria-label={narrow ? 'Close Evidence' : 'Close'} onclick={closePane}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg></button></header>
      <p class="crumb" style={cueProjectStyle(es?.project?.id)}><span class="mk">{es?.project?.name ?? 'Personal'}</span>{es?.title ?? ''}</p><h2>Evidence</h2>
      {#if !evidence && current}<div class="ev-summary">
        {#if current.pending || stale(current)}<p class="ev-changed" role="status">The work reported something new. Answers are on hold until you review it.{#if current.pending} {current.pending.summary}{/if}</p>{/if}
        <p class="ev-body">{current.summary}</p>
        <dl class="ev">
          <dt>Question</dt><dd>{current.question}</dd>
          {#if current.blocking}<dt>Waiting on it</dt><dd>{current.blocking}</dd>{/if}
          {#if current.dueAt !== null}<dt>External due date</dt><dd>{new Date(current.dueAt).toLocaleString()}</dd>{/if}
          <dt>Open since</dt><dd>{new Date(current.openedAt).toLocaleString()}</dd>
        </dl>
        <h3>Sources</h3>
        <ul class="ev-sources">{#each [...current.sources, ...(current.pending?.sources ?? [])] as s (`${s.thread}:${s.message}`)}<li><button class="text-btn ev-source" data-source="{s.thread}:{s.message}" onclick={() => showSource(s)}>{titles[s.thread] ?? workName(s.thread)} · Exact source message</button>{#if current.pending?.sources.includes(s)}<small>New, not yet reviewed</small>{/if}</li>{/each}</ul>
        {#if askDirections.length}<h3>{es?.title ?? 'This subject'}, so far</h3>
          <ol class="ev-log">{#each askDirections as d (d.id)}<li><time>{new Date(d.createdAt).toLocaleString()}</time>“{d.text}” · {legSummary(d)}</li>{/each}</ol>{/if}
        {#if current.sources[0]}<p><button class="text-btn" onclick={() => openWork(current.sources[0])}>Open Work</button></p>{/if}
      </div>{/if}{/if}
    {#if pane === 'evidence' && evidence}{#if current}<button class="text-btn ev-back" onclick={backToSummary}>‹ Evidence</button>{/if}<div class="source-heading"><span>{titles[evidence.thread] ?? 'Source conversation'}{evidence.message ? ' · Exact source message' : ''}</span><button class="text-btn" onclick={() => openWork(evidence!)}>Open Work</button></div><div class="evidence-view">{#key `${evidence.thread}:${evidence.message}`}{#await views.chat() then { default: ChatView }}<ChatView id={evidence.thread} readOnly sourceMessage={evidence.message || undefined} active={active} onopenthread={(thread, _title, message) => evidence = { thread, message: message ?? '', hash: '' }} oninspect={message => evidence = { ...evidence!, message }} />{:catch}{@render unopened()}{/await}{/key}</div>{/if}
  </aside>{/if}
</section>

<style>
  .cue { height:100%; display:flex; min-width:0; }
  .primary { flex:1; min-width:0; display:flex; flex-direction:column; }
  .identity { font-size:12px; color:var(--muted); overflow-wrap:anywhere; }
  .project { font-weight:inherit; color:inherit; }
  .project::before { content:''; display:inline-block; width:7px; height:7px; margin-right:6px; background:var(--project); border-radius:2px; }
  .subject-scroll { overflow:auto; flex:1; }
  .subject-scroll[hidden] { display:none; }
  h1[tabindex='-1']:focus { outline:none; }
  h1[tabindex='-1']:focus-visible { outline:2px solid var(--fg); outline-offset:4px; }
  .reason { color:var(--muted); }
  .hold { border-left:3px solid var(--fg); padding:2px 18px; background:var(--bg-subtle); }
  .detail { color:var(--muted); font-size:12px; }
  /* Evidence is the prototype's #sheet: a fixed-width paper beside the ask, marked by the project's colour. */
  .side { flex:none; width:clamp(310px,34vw,510px); min-width:0; display:flex; flex-direction:column; padding:22px 26px 0; border-left:3px solid var(--project,var(--line)); background:var(--panel); animation:sheet-in .22s ease-out; }
  .side .source-heading { flex-wrap:nowrap; padding:10px 0 12px; border-bottom:1px solid var(--line); font-size:13px; color:var(--mute); }
  .side .source-heading > span { min-width:0; }
  .side .source-heading > button { flex:none; }
  /* The prototype's sheet is a block box whose margins collapse; this flex column does not, so the head keeps none. */
  .side .sheet-head { margin-bottom:0; }
  /* The source line already names the conversation; the transcript's own title would repeat it. */
  .evidence-view :global(.chat > header) { display:none; }
  @media (max-width:650px) { .side:not(.over) { padding:18px 16px 0; } }
  .evidence-view :global(.chat .transcript) { padding-inline:0; }
  .side > h2 { margin:10px 0 2px; font:500 20px/1.5 var(--cue-display); letter-spacing:-.01em; }
  @keyframes sheet-in { from { transform:translateX(20px); } }
  .evidence-view,.work-view { flex:1; min-height:0; }
  .ev-summary { flex:1; min-height:0; overflow:auto; padding-bottom:20px; font-size:14px; }
  .ev-summary h3 { margin:20px 0 4px; font-size:13px; font-weight:400; color:var(--mute); }
  .ev-body { margin:8px 0 0; font-size:15px; overflow-wrap:anywhere; }
  .ev-changed { margin:12px 0 0; padding:8px 12px; border-left:3px solid var(--alert); background:color-mix(in srgb,var(--alert) 8%,transparent); }
  .ev { display:grid; grid-template-columns:minmax(0,38%) minmax(0,1fr); margin:14px 0 0; }
  .ev dt,.ev dd { margin:0; padding:7px 0; border-top:1px solid var(--line); overflow-wrap:anywhere; }
  .ev dt { padding-right:12px; color:var(--mute); }
  .ev-sources,.ev-log { list-style:none; margin:0; padding:0; }
  .ev-sources li,.ev-log li { padding:6px 0; border-top:1px solid var(--line); overflow-wrap:anywhere; }
  .ev-sources .text-btn { white-space:normal; text-align:left; color:var(--ink); }
  .ev-sources small,.ev-log time { display:block; font-size:12px; color:var(--mute); }
  .ev-back { align-self:flex-start; margin-top:10px; }
  .work-view { display:flex; flex-direction:column; }
  .work-heading,.source-heading { display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between; align-items:center; padding:12px 20px; font-size:12px; overflow-wrap:anywhere; }
  .error { margin:12px 24px; padding:12px; border:1px solid var(--rule-strong); }
  :global([data-cue-panel='rule']) .side { border-color:var(--fg); }
  :global([data-cue-panel='page']) .side { border-color:var(--fg); background:var(--bg); }
  :global([data-cue-panel='serif']) .side:not(.over) h2 { font-style:italic; font-weight:400; }
  .visually-hidden { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
  .cue { position:relative; }
  .side.over { position:absolute; inset:0; z-index:3; width:auto; min-width:0; padding:0; border:0; background:var(--bg); animation:over-in .24s ease-out; }
  /* The list scrolls only above the deck, so no row sits under the What's in Play button or the composer. */
  .side.over .overview { flex:1; min-height:0; overflow:auto; margin-bottom:calc(var(--dock-h) - 36px); padding:22px 36px 28px; mask-image:linear-gradient(var(--fg) calc(100% - 28px),transparent); }
  .side.over .overview > * { max-width:1240px; margin-inline:auto; }
  @keyframes over-in { from { opacity:0; transform:translateY(-14px); } }
  @media (prefers-reduced-motion:reduce) { .side.over { animation:none; } }
  @media(max-width:850px) { .side.over .overview { padding:16px 16px 28px; } }
  /* The prototype's surface: the page scrolls under a dock that keeps the reply box at the bottom. */
  .primary { position:relative; }
  /* 52px above the stage is the prototype's space for its project flag (#main padding-top). */
  .home-scroll,.subject-scroll { flex:1; min-height:0; overflow:auto; padding:52px 20px calc(var(--dock-h) + 8px); scroll-padding-bottom:calc(var(--dock-h) + 8px); }
  .stage,.subject { max-width:var(--measure); margin:0 auto; overflow-wrap:anywhere; }
  .h-greeting .greet { margin:0; }
  .greet-side { display:flex; align-items:center; gap:14px; }
  .hold { margin:16px 0 0; }
  .error { position:relative; z-index:5; }
  .dock { position:absolute; left:0; right:0; bottom:0; z-index:4; padding:44px 20px 14px; background:linear-gradient(transparent,color-mix(in srgb,var(--bg) 80%,transparent) 45%,var(--bg) 78%); pointer-events:none; }
  .dock[hidden] { display:none; }
  .dock > * { pointer-events:auto; max-width:var(--measure); margin-inline:auto; }
  .deck { display:flex; justify-content:center; align-items:center; gap:6px; margin-bottom:8px; font-size:13px; color:var(--mute); }
  /* The theme bar stays neutral whatever theme it shows, so it reads as a tool laid over the page. */
  .themebar { display:flex; align-items:center; gap:6px; margin-top:10px; padding:6px; border-radius:12px; background:var(--tb-bg); color:var(--tb-ink); font:13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif; letter-spacing:0; text-transform:none; box-shadow:0 8px 24px color-mix(in srgb,var(--cue-shade) 20%,transparent); animation:tb-in .18s ease-out; }
  @keyframes tb-in { from { opacity:0; transform:translateY(6px); } }
  .themebar input { position:absolute; opacity:0; pointer-events:none; }
  .tb-seg { display:flex; flex:none; padding:2px; border-radius:8px; background:var(--tb-fill); }
  .tb-seg label,.tb-strip label { position:relative; display:flex; align-items:center; height:30px; padding:0 11px; border-radius:6px; cursor:pointer; white-space:nowrap; color:var(--tb-mute); }
  .tb-seg label:has(input:checked),.tb-strip label:has(input:checked) { background:var(--tb-on); color:var(--tb-onInk); }
  .tb-strip { position:relative; flex:1; min-width:0; display:flex; gap:2px; overflow-x:auto; scroll-snap-type:x mandatory; scrollbar-width:none; mask-image:linear-gradient(90deg,transparent,var(--tb-ink) 14px,var(--tb-ink) calc(100% - 14px),transparent); padding-inline:8px; scroll-padding-inline:8px; }
  .tb-strip label { scroll-snap-align:center; }
  .tb-step :global(svg) { stroke-width:2.4; stroke-linecap:round; stroke-linejoin:round; }
  .tb-step:hover { background:var(--tb-fill); }
  .themebar label:has(input:focus-visible),.themebar button:focus-visible { outline:2px solid var(--tb-ink); outline-offset:-2px; }
  .themebar button { flex:none; height:34px; padding:0; border:0; border-radius:8px; background:none; color:var(--tb-mute); font:inherit; }
  .themebar button:hover:not(:disabled),.tb-seg label:hover,.tb-strip label:hover { color:var(--tb-ink); }
  .tb-step { display:grid; place-items:center; width:34px; }
  .themebar .tb-done { padding:0 14px; background:var(--tb-fill); color:var(--tb-ink); }
  @media (max-width:640px) { .themebar { flex-wrap:wrap; } .tb-done { order:1; margin-left:auto; } .tb-step { display:none; } .tb-strip { order:2; flex-basis:100%; } }
  @media (max-width:850px) { .cue.split .side { width:100%; min-width:0; } .cue.split .primary { display:none; } .home-scroll,.subject-scroll { padding-inline:14px; } .dock { padding:44px 14px 12px; } }
</style>
