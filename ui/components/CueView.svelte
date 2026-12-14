<script module lang="ts">
  import type { CueSource } from '../../server/cue-store.ts';

  type Drawer = { pane: 'overview' | 'evidence'; source: CueSource | null; report: boolean; waiting?: 'all' | 'others' };
  /** Commands temporarily cover the user's drawer. A manual choice takes ownership again. */
  export class CueDrawers {
    manual = $state.raw<Drawer>();
    command = $state.raw<Drawer | null>();
    get visible() { return this.command === undefined ? this.manual : this.command; }
    open(drawer?: Drawer, automatic = false) {
      if (!automatic) this.manual = drawer;
      this.command = automatic ? drawer ?? null : undefined;
    }
    clear() { this.command = undefined; }
  }
</script>

<script lang="ts">
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import { answers, needsFullAnswer, ambiguousAnswer, shorthand } from '../../server/cue-options.ts';
  import { onDestroy, onMount, tick } from 'svelte';
  import { api, store, FAKE_PREVIEW, INSTALL_COMMAND } from '../lib/api.ts';
  import { readDraft, saveDraft, type Draft } from '../lib/cue-drafts.ts';
  import { readDiscussionStream, type DiscussionLine as Line } from '../lib/cue-discussion-stream.ts';
  import { call, callStatus, coordinatorReply, dock, endCall, flyFrom, inCall, prewarmVoice, setCoordinatorAsk, startCall, suspendCoordinator, toggleMute } from '../lib/voice.svelte.ts';
  import { navigation, navigationRequest, readQuote, resolveScreenRequest, screenCommand, type ScreenMove } from '../lib/cue-screen.ts';
  import DecisionEvidence from './DecisionEvidence.svelte';
  import CueWorkerControls from './CueWorker.svelte';
  import type { CueWorker } from '../../server/cue-worker.ts';
  import WorkerActions from './WorkerActions.svelte';
  import { CUE_THEMES, cueTheme, cueBar, setCueBar, setCueTheme, cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { CUE_GLYPHS } from '../lib/cue-themes.ts';
  import { puck, loadPuck } from '../lib/puck.svelte.ts';
  import type { CueChange, CueAsk, CueSavedReport } from '../../server/cue-store.ts';
  import type { cueDeck } from '../../server/coordinator-service.ts';
  import { activePriorities, deckRequest, sessionDeck, type DeckChoice } from '../../server/cue-ranking.ts';
  import CuePriorities from './CuePriorities.svelte';
  import { priorityRequest } from '../lib/cue-priority.ts';
  import CueScope from './CueScope.svelte';
  import { deliveryHold, deliveryLabel, receiptFor, receiptQuery, receiptSummary, waitingQuestions, workStatus, type CoordinatorRead } from '../lib/coordinator.ts';
  import { views } from '../lib/views.ts';
  import CueDirections, { type CueSplit } from './CueDirections.svelte';
  import type { CueDirectionView, CuePlan } from '../../server/cue-direction.ts';
  import Icon from './Icon.svelte';
  import { markdown } from '../lib/markdown.ts';
  import AgentModelPicker from './AgentModelPicker.svelte';
  import Composer, { voiceDraftFiles } from './Composer.svelte';
  import type { Attachment } from '../lib/files.ts';
  import LivePuck from './LivePuck.svelte';
  import { sampleOn } from '../lib/sample-data.ts';
  import { pretending } from '../lib/demo-states.ts';

  let { active = true, version = 0, workOpen = false, projectNames = {}, titles = {}, onwork, onpuck }: { active?: boolean; version?: number; workOpen?: boolean; projectNames?: Record<string, string>; titles?: Record<string, string>; onwork: (keyboard: boolean) => void; onpuck: () => void } = $props();
  type Snapshot = Awaited<ReturnType<typeof cueDeck>>;
  let snapshot = $state<Snapshot | null>(null);
  let workRead = $state<CoordinatorRead | null>(null);
  let workError = $state('');
  let error = $state('');
  /** The saved record can't open because part of the install is missing: rerunning the install fixes it, not Try Again. */
  let notInstalled = $state(false);
  let busy = $state(false);
  let selected = $state<string | null>(null);
  const drawers = new CueDrawers();
  const pane = $derived(drawers.visible?.pane ?? null);
  const evidence = $derived(drawers.visible?.source ?? null);
  const showReport = $derived(drawers.visible?.report ?? false);
  let work = $state<CueSource | null>(null);
  let now = $state(Date.now());
  let narrow = $state(matchMedia('(max-width: 850px)').matches);
  let returnFocus: HTMLElement | null = null;
  let side = $state<HTMLElement>();
  let field = $state<HTMLTextAreaElement>();
  let drafts = $state<Record<string, Draft>>({});
  const context = $derived(pane === 'overview' ? null : selected);
  let dockH = $state(150);
  let colsW = $state(0);
  function draftEvidence(id: string | null) {
    const a = id ? asks.find(a => a.id === id) : null;
    return JSON.stringify([snapshot?.generation, id, a?.sources, a?.question, a?.summary, a?.show, a?.blocking, a?.dueAt]);
  }
  let homeFiles = $state<Attachment[]>([]);
  let composer = $state<ReturnType<typeof Composer>>();
  function draft(id: string | null) {
    const saved = drafts[id ?? 'home'];
    return saved?.evidence === draftEvidence(id) ? saved.text : '';
  }
  function previousDrafts(id: string | null) {
    const saved = drafts[id ?? 'home'];
    const previous = saved?.previous ?? [];
    return saved?.text && saved.evidence !== draftEvidence(id) ? [saved.text, ...previous] : previous;
  }
  function edit(id: string | null, text: string, previous = previousDrafts(id), review = id ? drafts[id]?.review : false) {
    if (split && split.ask === id && !split.preserveDraft && !sending && split.text !== text) split = null;
    const key = id ?? 'home';
    // Replacing a selection can emit an empty edit before the new words.
    const next = { evidence: draftEvidence(id), text, previous, review };
    drafts[key] = saveDraft(store, key, drafts[key], next);
  }
  loadPuck();
  function continueWithPuck() {
    const text = draft(null).trim();
    if ((!homeFiles.length && !text) || composer?.busy() || discussing) return;
    const before = store.get('puck:new')?.trim();
    const combined = [before, text].filter(Boolean).join('\n\n');
    if (text) {
      store.set('puck:new', combined);
      if (store.get('puck:new') !== combined) { say('Could not save in Puck. Copy your draft before leaving Cue.'); return; }
    }
    // Puck's own composer picks up files left for a new Puck conversation (Composer, voiceDraftFiles).
    if (homeFiles.length) voiceDraftFiles.set('puck:', [...(voiceDraftFiles.get('puck:') ?? []), ...homeFiles]);
    edit(null, '');
    homeFiles = [];
    onpuck();
  }
  // The prototype's glyphs, with the current theme's replacements.
  const glyph = (n: string) => CUE_THEMES[cueTheme.id].glyphs?.[n] ?? CUE_GLYPHS[n];
  // Controls shown for parity whose function comes later say so, as the prototype's toast does.
  let toast = $state(''); let toastTimer = 0;
  function say(text: string) { toast = text; clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (toast = ''), 7000); }
  const requestFor = (a: CueAsk) => snapshot?.dialogs?.find(d => d.ask === a.id &&
    a.sources.some(s => s.dialog === d.requestId && s.hash === d.hash));
  const sessionKey = (a?: CueAsk | null) => JSON.stringify([snapshot?.generation, a?.id ?? null,
    ...(a ? [a.sources, a.question, a.summary, a.show, a.state, a.blocking, a.dueAt] : []),
    ...(a?.sources.some(s => s.dialog) ? [requestFor(a)?.hash] : [])]);
  const questionFor = (a: CueAsk) => requestFor(a)?.question ?? a.question;
  const askInfo = (a: CueAsk) => ({ id: a.id, project: subject(a.subject)?.project ?? null, title: subject(a.subject)?.title ?? '', question: questionFor(a),
    show: reportFor(a.sources[0])?.text ?? a.show, binding: sessionKey(a), message: a.sources[0].message, revision: a.sources[0].hash });
  function voiceDraft(id: string | null, words: string, key: string) {
    if (gone || !active || work || id !== context || key !== binding || (id && !current)) return;
    const before = draft(id);
    edit(id, before + (before && !/\s$/.test(before) ? ' ' : '') + words);
    typing = true;
  }
  async function talkNow(onAsk: boolean, from?: HTMLElement | null) {
    if (FAKE_PREVIEW || pretending()) return say('Voice is off in this preview.');
    const id = context, initial = binding;
    const selection = () => onAsk ? current : pane === 'overview' ? undefined : ordered[0];
    const initialTarget = selection(), selectedKey = sessionKey(initialTarget);
    await requestVoice('talk', async () => {
      if (gone || !active || work || context !== id) return;
      const reviewing = initialTarget && initialTarget.sources.some(s => s.dialog);
      const refreshed = !reviewing || await refresh();
      const target = selection();
      if (gone || !active || work || context !== id || !snapshot) return;
      if (!refreshed || initial !== binding || selectedKey !== sessionKey(target)) {
        if (reviewing && (!target || target.id === initialTarget.id)) say('Check the current question in the original chat.');
        return;
      }
      if (onAsk && !current) return;
      if (!binding || target && (target.pending || stale(target))) return say('Review the updated evidence before starting Talk.');
      const request = target && requestFor(target);
      if (target?.sources.some(s => s.dialog) && !request) return say('Check the current question in the original chat.');
      if (target && !onAsk) void choose(target, false);
      const ask = target ? askInfo(target) : null;
      const opening = !ask ? 'What would you like to discuss?' : request
        ? [`${ask.title}.`, request.question, request.spokenDetail, 'Answer in the original chat.'].filter(Boolean).join(' ')
        : `${ask.title}. ${ask.question}`;
      return startCall({ kind: 'coordinator', thread: null, title: 'Cue', binding: sessionKey(target), ask, asks: ordered.map(askInfo), opening, onDraft: voiceDraft });
    }, from);
  }
  const coordinator = $derived(inCall() && call.target?.kind === 'coordinator');
  const cueCall = $derived(active && !pane && !work && Boolean(snapshot) && coordinator);
  const homeCall = $derived(cueCall && !selected);
  const deck = $derived(call.target?.asks ?? []);
  let typing = $state(false); // Type Instead: the composer comes back for this call
  $effect(() => { if (!inCall()) typing = false; });
  // After Type Instead on an ask the composer has no call controls, so the corner bar comes back.
  $effect(() => { dock.home = cueCall && !(selected && typing); });
  let gone = false;
  onDestroy(() => { gone = true; suspendCoordinator(); dock.home = false; clearTimeout(toastTimer); });
  $effect(() => {
    if (!coordinator || !call.target) return;
    if (!active || work || !binding) return suspendCoordinator();
    const key = binding, id = context;
    const text = draft(id).trim();
    const command = !!text && isCommand(text);
    const valid = () => !gone && active && !work && binding === key && context === id && coordinator;
    setCoordinatorAsk(id && current ? askInfo(current) : null, {
      binding: key, draft: draft(id), busy: sending || busy || discussing,
      history: timeline.flatMap(entry => 'direction' in entry ? entry.direction.legs.map(leg => ({
        at: entry.at, text: leg.text, label: [deliveryLabel(leg, entry.direction.questionOnly) + ' ' + legSummary({ ...entry.direction, legs: [leg] }),
          entry.direction.corrects && 'Correction', entry.direction.question && entry.direction.question !== current?.question && `Earlier question: ${entry.direction.question}`].filter(Boolean).join(' · '),
      })) : [{ at: entry.at, text: entry.text, label: [speaker(entry), entry.selection].filter(Boolean).join(' · ') }]),
      edit: text => { if (valid()) edit(id, text); },
      notice: asking || discussionError || error || toast || (latest && latest.id === callAnswer ? lastAnswer(latest) : ''),
      move,
      command: command ? () => { if (valid()) localCommand(); } : undefined,
      discuss: !command && canDiscuss ? () => { if (valid()) void discuss('puck'); } : undefined,
      discussDirect: !command && canDiscuss && snapshot?.directAgent ? () => { if (valid()) void discuss('cue'); } : undefined,
      ...(id && current && canDirect && !localOnly(text) ? {
        destination: workName(current.sources[0].thread), correcting: Boolean(correcting), review: drafts[id]?.review,
        ambiguous: ambiguousAnswer(current, asks, text, reports),
        askWorker: !correcting || correctingQuestion ? () => { if (valid()) void direct(true); } : undefined,
        send: (!answered || correcting) && !correctingQuestion ? () => { if (valid()) void direct(); } : undefined,
      } : {}),
    });
    call.target.asks = ordered.map(askInfo);
  });
  const themeIds = Object.keys(CUE_THEMES);
  let strip = $state<HTMLElement>();
  // The bar opens on the current theme: focus its radio and centre it within the strip only, so the page never scrolls sideways.
  $effect(() => { (strip?.querySelector('input:checked') as HTMLElement | null)?.focus({ preventScroll: true }); });
  $effect(() => { const l = strip?.querySelector(`input[value="${cueTheme.id}"]`)?.parentElement; if (strip && l) strip.scrollLeft = l.offsetLeft - (strip.clientWidth - l.offsetWidth) / 2; });
  const closeBar = async () => { setCueBar(false); await tick(); (document.querySelector('#cue-draft, #cue-home') as HTMLElement | null)?.focus({ preventScroll: true }); };
  const stepTheme = (by: number) => setCueTheme(themeIds[(themeIds.indexOf(cueTheme.id) + by + themeIds.length) % themeIds.length]);
  const asks = $derived(snapshot?.record.asks ?? []);
  const current = $derived(asks.find(a => a.id === selected));
  const ranked = $derived(snapshot?.deck ?? []);
  const pressing = (a: CueAsk) => ranked.some(row => row.id === a.id && row.urgent);
  const priorities = $derived(activePriorities(snapshot?.record.priorities ?? [], now));
  const priorityText = $derived(priorities[0]?.text ?? '');
  const top = pressing;
  let choice = $state<DeckChoice | null>(null);
  let callChoice = $state(false);
  $effect(() => { if (!coordinator && callChoice) { choice = null; callChoice = false; } });
  const fullDeck = $derived(ranked.flatMap(row => asks.find(a => a.id === row.id) ?? []));
  const waiting = $derived(drawers.visible?.waiting);
  const waitingRows = $derived(fullDeck.filter(a => subject(a.subject) && (waiting !== 'others' || a.id !== selected)));
  const ordered = $derived(sessionDeck(fullDeck, choice, column, pressing));
  const nextAsk = $derived.by(() => {
    const deck = ordered.filter(a => subject(a.subject));
    const index = deck.findIndex(a => a.id === selected);
    return deck.length && (index < 0 || deck.length > 1) ? deck[(index + 1) % deck.length] : undefined;
  });
  const open = $derived(ordered);
  const cards = $derived(ordered.filter(top).slice(0, 3));
  const rows = $derived(ordered.filter(a => !cards.some(c => c.id === a.id)));
  const done = $derived(asks.filter(a => a.state === 'resolved'));
  // New: an ask that arrived since Cue first showed Home on this computer, in the last day, that he has not opened.
  let opened = $state<string[]>((() => { try { const v = JSON.parse(store.get('cue:opened') ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })());
  // Sample Data keeps no visits, so it shows one 3 hours ago: its newest asks carry the mark until opened.
  const newSince = sampleOn() ? Date.now() - 3 * 3600000 : Number(store.get('cue:new-since')) || (store.set('cue:new-since', String(Date.now())), Date.now());
  const fresh = (a: CueAsk) => !a.touched && a.openedAt > newSince && a.openedAt > now - 86400000 && !opened.includes(a.id);
  const headline = (a: CueAsk) => a.pending ? `Review update: ${a.pending.question}` : questionFor(a);
  const waitingHeadline = (a: CueAsk) => stale(a) ? 'Review updated evidence' : headline(a);
  const markOpened = (id: string) => { if (opened.includes(id)) return; opened = [...opened, id].slice(-300); store.set('cue:opened', JSON.stringify(opened)); };
  const reports = $derived(snapshot?.record.reports ?? []);
  const reportKey = (r: CueSource) => JSON.stringify([r.thread, r.message, r.hash]);
  const reportFor = (src?: CueSource | null) => src && reports.find(r => reportKey(r) === reportKey(src));
  const earlier = $derived(new Set(snapshot?.earlierReports?.map(reportKey)));
  const reportStamp = (r: CueSavedReport) => (earlier.has(reportKey(r)) ? 'Earlier version · ' : '') + stamp(r.at);
  const finished = $derived(reports.filter(r => !r.seen).sort((a,b) => b.at - a.at));
  const openThread = (id: string, space = false) => window.dispatchEvent(new CustomEvent('cue-open', { detail: { id, space } }));
  // Home offers its first ask as the reply (prototype): Tab fills it, Enter opens it.
  const suggestion = $derived(!selected && ordered[0] && subject(ordered[0].subject) ? `Start with ${subject(ordered[0].subject)!.title}` : '');
  const extra = $derived(rows.filter(top));
  const priorityLine = $derived(priorityText || 'Default priority');
  // Relative day words, as in the prototype ("Due Friday", "Open since yesterday"); a full date only beyond a week.
  const day = (t: number) => { const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000); return d === 0 ? 'today' : d === -1 ? 'yesterday' : d === 1 ? 'tomorrow' : Math.abs(d) < 7 ? new Date(t).toLocaleDateString(undefined, { weekday: 'long' }) : new Date(t).toLocaleDateString(); };
  // What waiting costs, when it costs something: the work it blocks, a due date, or an ask left three days or more.
  // A fresh ask says nothing here; its place under Needs You already says it is waiting (metadata audit 2026-12-08).
  const waitText = (a: CueAsk) => a.blocking ? `Blocking ${a.blocking}` : a.dueAt !== null ? `Due ${day(a.dueAt)}` : now - a.openedAt >= 3 * 86400000 ? `Open since ${day(a.openedAt)}` : '';
  // Home's Done rows: a settled ask says how only when it ended without your answer in its work, which is the usual case;
  // an answer given elsewhere names where, and the ask itself quotes it.
  /** Already Handled closes an ask in Cue only (decided 2026-12-09); the work is not told. */
  const HANDLED = 'You marked it handled.';
  const doneNote = (a: CueAsk) => { const o = (a.outcome ?? '').replace(/^Settled:\s*/, '').replace(/\.$/, ''); const elsewhere = /^you answered it in (.+?): "/.exec(o); return /^you replied|^the work replied/.test(o) ? '' : /^You marked it handled/.test(o) ? 'Already handled' : /^its work was archived/.test(o) ? 'Work archived or gone' : elsewhere ? `Answered in ${elsewhere[1]}` : o; };
  const dayWord = (t: number) => { const d = day(t); return d[0].toUpperCase() + d.slice(1); };
  /** A moment on the ask and its evidence, in the same day words and to the minute: "Today, 5:39 AM". */
  const stamp = (t: number) => `${dayWord(t)}, ${new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  /** How a settled ask ended, as a sentence: "You replied in its work." */
  const outcomeText = (a: CueAsk) => { const o = (a.outcome ?? '').replace(/^Settled:\s*/, ''); return o && o[0].toUpperCase() + o.slice(1); };
  // Layout choices come from the theme definition, not its name.
  const look = $derived(CUE_THEMES[cueTheme.id]);
  const greeting = $derived(new Date(now).getHours() < 12 ? 'Good morning' : new Date(now).getHours() < 18 ? 'Good afternoon' : 'Good evening');
  // What's in Play: one column per project, bands by what the person owes, then Amp's loaded work.
  // Columns are keyed by project id when known, so a rename or two same-named projects stay correct.
  const noProject = 'No project listed';
  function column(a: CueAsk) { const p = subject(a.subject)?.project; return p?.id ?? p?.name ?? ''; }
  // Loaded Work rows without a project id join the column of a known project with the same name.
  // Both the current name and the name saved in the Cue record (before a rename) identify the project.
  const namedColumns = $derived(new Map([
    ...(snapshot?.record.subjects ?? []).flatMap(s => 'unavailable' in s || !s.project ? [] : [[s.project.name, s.project.id ?? s.project.name] as [string, string]]),
    ...asks.map(a => [subject(a.subject)?.project?.name ?? '', column(a)] as [string, string]),
  ]));
  const workColumn = (row: { projectId: string | null; projectName: string | null }) => row.projectId ?? namedColumns.get(row.projectName ?? '') ?? row.projectName ?? '';
  const parkedNow = (a: CueAsk) => a.state === 'parked' && !(a.returnAt !== null && a.returnAt <= now);
  const bands = $derived([
    { title: 'Needs You', rows: open, quiet: false },
    { title: 'Parked', rows: asks.filter(parkedNow), quiet: false },
    { title: 'Closed Decisions', rows: done, quiet: true },
  ]);
  const columns = $derived.by(() => {
    const seen = new Map<string, { key: string; name: string; id: string | null }>();
    for (const a of asks) { const p = subject(a.subject)?.project; seen.set(column(a), { key: column(a), name: p?.name ?? noProject, id: p?.id ?? null }); }
    for (const row of workRead?.work ?? []) { const key = workColumn(row); if (!seen.has(key)) seen.set(key, { key, name: (row.projectId && projectNames[row.projectId]) || row.projectName || noProject, id: row.projectId ?? null }); }
    return [...seen.values()];
  });
  // What's in Play keeps one column per project while each gets 160px, so titles wrap to two lines at most; otherwise its bands stack.
  const stacked = $derived(columns.length * 160 + (columns.length - 1) * 20 > colsW);
  function subject(id: string) {
    const s = snapshot?.record.subjects.find(s => s.id === id);
    if (!s || 'unavailable' in s) return null;
    // A project renamed in Work shows its current name; the saved copy is the fallback when it is not loaded.
    const name = s.project?.id ? projectNames[s.project.id] : undefined;
    return s.project && name ? { ...s, project: { ...s.project, name } } : s;
  }
  let homeHeading = $state<HTMLElement>();
  let subjectHeading = $state<HTMLElement>();
  async function goHome() {
    selected = null; work = null; split = null; correcting = null; resetPane();
    await tick(); homeHeading?.focus({ preventScroll: true });
  }
  let readId = 0;
  async function refresh() {
    const id = ++readId;
    try {
      const next = await api<Snapshot>('cue');
      if (gone || id !== readId) return;
      now = Date.now();
      if (outdated || (snapshot && next.generation !== snapshot.generation)) {
        outdated = true;
        turn?.abort();
        throw new Error('This page is out of date. Reload to see the latest; this draft has not been sent.');
      }
      if (!snapshot || next.record.revision >= snapshot.record.revision) {
        const before = current?.sources[0];
        const after = next.record.asks.find(a => a.id === selected)?.sources[0];
        if (before && (!after || reportKey(before) !== reportKey(after))) {
          clearMove();
          const manual = drawers.manual;
          if (manual?.source && reportKey(manual.source) === reportKey(before)) {
            drawers.open(after ? { ...manual, source: after } : undefined);
          }
        }
        const first = !snapshot;
        snapshot = next;
        if (first) void restoreDetails(next);
        if ((move || drawers.command?.pane === 'evidence') && ((selected && !screenAsk) ||
          (evidence && (staleSource(evidence) || (!shownReport && (!current || reportKey(current.sources[0]) !== reportKey(evidence))))))) clearMove();
      }
      drafts.home ??= readDraft(store, 'home', draftEvidence(null));
      if (next.check) sync = next.check;
      error = '';
      await loadDirections();
      return id === readId && snapshot?.record.revision === next.record.revision;
    }
    catch (e: any) {
      if (id !== readId) return;
      directionRead++;
      dirView = null;
      error = failure(e);
      notInstalled = e?.code === 'CUE_NOT_INSTALLED';
    }
  }
  const failure = (e: any) => e instanceof TypeError ? 'Cue could not reach the helper.' : e.message;
  // Direction (docs/intent-and-direction.md, Direction and receipts). Leg states come from the helper's operation journal.
  let dirView = $state<{ enabled: boolean; directions: CueDirectionView[]; workers?: ReturnType<CueWorker['view']> } | null>(null);
  let split = $state<CueSplit | null>(null);
  let correcting = $state<string | null>(null);
  let sending = $state(false);
  let directionRead = 0;
  async function loadDirections() {
    const id = ++directionRead;
    try {
      const view = await api<typeof dirView>('cue/directions');
      if (id === directionRead) dirView = view;
    } catch { if (id === directionRead) { dirView = null; error = 'Delivery status is unavailable. Sending is on hold.'; } }
  }
  const askDirections = $derived(dirView?.directions.filter(d => d.ask === selected) ?? []);
  const correctionTarget = $derived.by(() => {
    const d = askDirections.filter(d => d.legs.some(l => l.state !== 'cancelled')).at(-1);
    if (!d || d.legs.length !== 1 || d.legs[0].state === 'missing' || d.legs[0].review || d.legs[0].archived) return null;
    if (d.questionOnly && reports.some(r => r.ask === d.ask && r.at > d.createdAt)) return null;
    return d.id;
  });
  $effect(() => { if (correcting && correcting !== correctionTarget) correcting = null; });
  const correctingQuestion = $derived(Boolean(askDirections.find(d => d.id === correcting)?.questionOnly));
  // A split is kept per ask with its ID, so a reload or a repeated Send uses the same record and cannot send twice.
  $effect(() => { if (selected) store.set(`cue:split:${selected}`, split && split.ask === selected ? JSON.stringify(split) : null); });
  const workOf = (thread: string) => {
    const row = workRead?.work.find(w => w.id === thread);
    return { title: row?.title || titles[thread] || thread, project: row?.projectName ? { id: row.projectId, name: row.projectName } : null };
  };
  function workName(thread: string) {
    const row = workOf(thread);
    const duplicate = workRead?.work.some(w => w.id !== thread && w.title === row.title) ||
      Object.entries(titles).some(([id, title]) => id !== thread && title === row.title);
    return duplicate ? [row.title, row.project?.name, thread].filter(Boolean).join(' · ') : row.title;
  }
  const legSummary = (d: CueDirectionView) => receiptSummary(d, workName);
  const lastAnswer = (d: CueDirectionView) => `Last answer to ${legSummary(d)}${d.legs.length === 1 ? ` · “${d.text}”` : ''}`;
  const notices = $derived(dirView?.directions.flatMap(d => d.legs.filter(l => l.notice || deliveryHold(l))
    .map(leg => ({ ...d, legs: [leg] }))) ?? []);
  const workerHold = $derived(dirView?.workers?.some(w => w.notice || w.blocksStarts || w.state === 'unconfirmed' || w.state === 'dispatching'));
  const latest = $derived(dirView?.directions.filter(d => !d.questionOnly && d.legs.some(l => l.state !== 'cancelled')).at(-1));
  /**
   * An ask's summary, read as the reading writes it (decided 2026-12-09): "Work recommends: name. why." (or "Puck
   * suggests:" when the report gives none), one "name: line" per option its question names, and "Note: …". Any other
   * line, such as a summary written before or without a model, shows as plain text.
   */
  type SumLine = { kind: 'rec'; by: 'work' | 'puck'; name: string; why: string } | { kind: 'opt' | 'note' | 'text'; name: string; text: string };
  // "macOS installer" and "iPhone app" keep their case.
  const cap = (t: string) => t && /^[a-z][a-z]/.test(t) ? t[0].toUpperCase() + t.slice(1) : t;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const sumLines = (a: CueAsk): SumLine[] => {
    const opts = answers(a.question);
    const lines = a.summary.split('\n').filter(Boolean);
    if (lines.at(-1)?.trim() === a.question) lines.pop();
    return lines.map((l): SumLine => {
      let m = /^(Work recommends|Puck suggests):\s*(.+)$/.exec(l);
      if (m) {
        // The name is one of the question's options when it is ("Node 24.1" before "Node 24"), else up to a full stop.
        // A name already stands out, so bold around it is dropped.
        const rest = m[2].replace(/^\*\*([^*]+)\*\*/, '$1'), by = m[1].startsWith('Work') ? 'work' as const : 'puck' as const;
        const o = [...opts].sort((x, y) => y.length - x.length).find(x => rest.toLowerCase().startsWith(`${x.toLowerCase()}.`) || same(rest, x));
        if (o) return { kind: 'rec', by, name: o, why: rest.slice(o.length + 1).trim() };
        const n = /^(.+?)\.(?:\s+(.*))?$/.exec(rest);
        return { kind: 'rec', by, name: (n?.[1] ?? rest).trim(), why: (n?.[2] ?? '').trim() };
      }
      if ((m = /^Note:\s*(.+)$/.exec(l))) return { kind: 'note', name: 'Note', text: m[1] };
      if ((m = /^(?:\*\*)?([^:*]{1,40})(?:\*\*)?:\s+(.+)$/.exec(l)) && opts.some(o => same(o, m![1]))) return { kind: 'opt', name: m[1].trim(), text: m[2] };
      return { kind: 'text', name: '', text: l };
    });
  };
  const sumGroups = (a: CueAsk) => {
    const out: (SumLine | SumLine[])[] = [];
    for (const l of sumLines(a)) { const last = out.at(-1); if (l.kind === 'opt') Array.isArray(last) ? last.push(l) : out.push([l]); else out.push(l); }
    return out;
  };
  /** The reading marks at most one deciding phrase per line with **…** (decided 2026-12-09). Unpaired marks show as text. */
  const boldParts = (t: string) => { const p = t.split('**'); return p.length % 2 ? p : [t]; };
  const unbold = (t: string) => t.replace(/\*\*/g, '');
  /** The command or code in an ask's shown block, without its fences, for Copy. */
  const codeOf = (t: string) => /^\s*```[^\n]*\n([\s\S]*?)\n\s*```\s*$/.exec(t)?.[1] ?? null;
  let copied = $state(false);
  async function copyShown(t: string) {
    try { await navigator.clipboard.writeText(t); copied = true; setTimeout(() => copied = false, 1500); }
    catch { say("Copy didn't work here; select the text instead."); }
  }
  /** Details can take more of the screen (Clayton's review 2026-12-09); the choice is kept. */
  let wide = $state(store.get('cue:details-wide') === '1');
  $effect(() => { store.set('cue:details-wide', wide ? '1' : null); });
  /** The option the ask recommends, as its question names it, else null. */
  const recommended = (a: CueAsk) => { const r = sumLines(a).find(l => l.kind === 'rec'); return r ? answers(a.question).find(o => same(o, r.name)) ?? null : null; };
  /**
   * The answer buttons the open ask shows now: none once it is settled, held for new evidence, already answered (a reply
   * that went or may still go), or while a correction is being written; Send a Correction covers a change of mind.
   */
  const dialog = $derived((current?.pending?.sources ?? current?.sources)?.find(s => s.dialog));
  const liveDialog = $derived(current && !current.pending && !stale(current) && requestFor(current));
  function openDialog() {
    if (!dialog) return;
    const target = { requestId: dialog.dialog, revision: liveDialog ? liveDialog.revision : undefined };
    window.dispatchEvent(new CustomEvent('cue-open', { detail: { id: dialog.thread, dialog: target } }));
  }
  const canDirect = $derived(current && !dialog && current.state !== 'resolved' && !current.pending && !stale(current) && dirView?.enabled && !split);
  const answered = $derived(askDirections.some(d => !d.questionOnly && d.legs.some(l => l.state !== 'cancelled')));
  const options = $derived(current ? answers(current.question) : []);
  const fullAnswer = $derived(current && (needsFullAnswer(current, asks) || options.some(shorthand)));
  const offered = $derived(current && canDirect && !correcting && !answered ? fullAnswer ? [] : options : null);
  // With a recommendation, it leads as the one filled button and the other options are secondary (Clayton, 2026-12-09).
  const pick = $derived(current && offered?.length ? recommended(current) : null);
  const orderedAnswers = $derived(offered && pick ? [pick, ...offered.filter(o => o !== pick)] : offered);
  /** Explicit actions only. An option sends its visible label, never a discussion draft. */
  async function direct(questionOnly = false, option?: string) {
    if (!snapshot || !current || context !== current.id || !canDirect || sending || busy || discussing || (!questionOnly && answered && !correcting)) return;
    const ask = current.id, corrects = correcting, bound = session, plannedCall = discussionCall;
    const generation = snapshot.generation, revision = snapshot.record.revision;
    const text = option ?? draft(ask);
    if (!text.trim()) return;
    if (questionOnly && !text.trim().endsWith('?')) return say('Write a question for the worker ending in “?”.');
    if (composer?.busy()) return say('Finish or discard the dictation first.');
    sending = true;
    try {
      const plan = await api<CuePlan>('cue/direction/plan', { ask, text, generation, revision });
      if (plannedCall !== discussionCall) return say('The call changed. Nothing was sent.');
      if (gone || bound !== session || !active || context !== ask || work || corrects !== correcting || !canDirect ||
          snapshot?.generation !== generation || snapshot.record.revision !== revision ||
          plan.legs.length !== 1 || plan.legs[0].destination !== current?.sources[0]?.thread || plan.legs[0].text !== text || !plan.evidence ||
          (!option && draft(ask) !== text)) return say('The draft or ask changed. Review it before sending.');
      split = { id: `d-${crypto.randomUUID()}`, ask, text, corrects, generation, revision, why: plan.why, legs: plan.legs, evidence: plan.evidence, questionOnly, preserveDraft: !!option };
      if (!plan.straight || (!option && (drafts[ask]?.review || isCommand(text.trim()) || /^(yes|no|that|this|it|do it|go ahead|same|[a-z])[.!]?$/i.test(text.trim())))) {
        if (coordinator) call.focus = false;
        resetPane();
        sending = false;
        await tick();
        const chips = document.querySelector<HTMLElement>('.handoff:not(.sent) .chips');
        chips?.scrollIntoView({ block: 'nearest' });
        chips?.querySelector<HTMLButtonElement>('.quiet')?.focus({ preventScroll: true });
      } else { sending = false; await commit(); }
    } catch (e: any) {
      if (e.status === 409) await refresh();
      error = `${failure(e)} Nothing was sent.`;
    }
    finally { sending = false; }
  }
  async function commit() {
    if (!split || sending || busy || discussing || context !== split.ask || !current) return;
    const s = split, bound = session, sendingCall = discussionCall;
    if (!s.preserveDraft && s.text !== draft(s.ask)) {
      split = null;
      return say('The draft changed. Review it before sending.');
    }
    if (!snapshot || s.generation !== snapshot.generation || s.revision !== snapshot.record.revision || current.pending || stale(current) || dialog || current.state === 'resolved') {
      split = null;
      await refresh();
      return say('This reply is out of date. Check the ask and your draft before sending.');
    }
    if (!s.evidence || s.legs.length !== 1 || s.legs[0].destination !== current.sources[0].thread || s.legs[0].text !== s.text) return say('Review the current destination and reply first.');
    store.set(`cue:split:${s.ask}`, JSON.stringify(s));
    toast = '';
    sending = true;
    try {
      const { id, ask, text, corrects, legs, generation, revision, evidence, questionOnly } = s;
      dirView = await api('cue/direction', { id, ask, text, corrects, legs, generation, revision, evidence, questionOnly });
      directionRead++;
      store.set(`cue:split:${ask}`, null);
      if (split?.id === id) { split = null; correcting = null; }
      if (!s.preserveDraft && draft(ask) === text) edit(ask, '', previousDrafts(ask), false);
      await refresh();
      if (gone || bound !== session || !active || context !== ask || work || pane) return;
      if (coordinator && sendingCall && sendingCall === discussionCall && !questionOnly && !corrects) {
        callAnswer = id;
        const next = ordered.find(a => a.id !== ask);
        if (next) await choose(next, false); else await goHome();
      } else {
        await tick(); const sentNow = document.querySelector<HTMLElement>(`[data-direction="${CSS.escape(id)}"]`);
        sentNow?.scrollIntoView({ block: 'nearest' }); sentNow?.focus({ preventScroll: true });
      }
    } catch (e: any) {
      if (e.status === 409 && split?.id === s.id) split = null;
      await refresh();
      error = e instanceof TypeError ? 'Delivery is uncertain. Check Earlier Directions before sending another message.' : failure(e);
    } finally { sending = false; }
  }
  async function leg(operation: string, action: 'cancel' | 'dismiss') {
    sending = true;
    try {
      dirView = await api(`cue/direction/legs/${operation}/${action}`, {}); error = '';
      await refresh();
    } catch (e: any) { await refresh(); say(failure(e)); } finally { sending = false; }
    // The pressed button may be gone; focus stays on that leg.
    await tick(); (document.querySelector(`[data-leg="${operation}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  }
  async function reviewDelivery(a: CueAsk, operation: string) {
    if (coordinator) call.focus = false;
    await choose(a, false);
    if (selected !== a.id) return;
    const row = document.querySelector<HTMLElement>(`[data-leg="${CSS.escape(operation)}"]`);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }
  async function correct(id: string) {
    correcting = id;
    typing = true;
    await tick(); field?.focus({ preventScroll: true });
  }
  // The helper owns periodic checks. Cue asks on Home entry or an explicit Try Now.
  let reading = $state(false);
  let checking = false;
  /** waiting: finished work not read yet (the next reading comes after a gap), so the quiet headline is not an all-clear. */
  /** unreachable: the helper didn't answer at all, rather than a check that failed. */
  let sync = $state<{ ok: boolean; at: number; waiting?: boolean; unreachable?: boolean } | null>(null);
  let pendingNow = false;
  /** Try Now skips the batching delay, but still respects reading backoff. */
  async function catchUp(now = false) {
    if (checking) { if (now) { pendingNow = true; reading = true; } return; }
    checking = true;
    if (now) reading = true;
    const slow = setTimeout(() => (reading = true), 1500);
    try {
      const r = await api<{ asks: { revision: boolean }[]; checked: number; first: boolean; waiting?: number; failures?: number }>('cue/catch-up', now ? { now: true } : {});
      // A reading that failed is retried after a longer gap; until one works, the quiet answers between are not success.
      sync = r.failures ? { ok: false, at: Date.now() } : { ok: true, at: Date.now(), waiting: Boolean(r.waiting) };
      const added = r.asks.filter(a => !a.revision).length, revised = r.asks.length - added;
      loadWork();
      await refresh();
      if (!selected && r.asks.length) say(added ? `${added} new ask${added === 1 ? '' : 's'} from your work.` : `Updated ${revised} ask${revised === 1 ? '' : 's'} from your work.`);
    } catch (e: any) {
      sync = { ok: false, at: Date.now(), unreachable: !!e?.unreachable };
    }
    finally {
      clearTimeout(slow); reading = false; checking = false;
      if (pendingNow) { pendingNow = false; await catchUp(true); }
    }
  }
  // Try Now disappears once a check works; focus goes back to Home instead of the page body, or to Try Now again when
  // the check failed again.
  let tryNow = $state<HTMLButtonElement>();
  async function retryCatchUp() {
    await catchUp(true);
    await tick();
    if (!document.activeElement || document.activeElement === document.body) (sync?.ok === false && tryNow ? tryNow : homeHeading)?.focus({ preventScroll: true });
  }
  /** Cue has never checked this account: the first catch-up is under way (GET /api/cue/catch-up), so Home says so. */
  let firstLook = $state(false);
  onMount(() => {
    // Asked just before the first check starts (the helper records that check only when it ends), and never waited on.
    api<{ first?: boolean }>('cue/catch-up').then(r => { if (!sync) firstLook = Boolean(r?.first); }, () => {});
  });
  $effect(() => { if (active && !selected) void catchUp(); });
  async function change(change: CueChange) {
    if (!snapshot || busy) return;
    busy = true;
    try { await api('cue', { generation: snapshot.generation, revision: snapshot.record.revision, change }); await refresh(); return true; }
    catch (e: any) { await refresh(); error = failure(e); }
    finally { busy = false; }
  }
  async function openWork(source: CueSource) {
    work = source; resetPane();
    await tick(); document.getElementById('cue-work-back')?.focus({ preventScroll: true });
  }
  async function choose(a: CueAsk, visit = true) {
    const switched = selected !== a.id;
    if (visit) {
      markOpened(a.id);
      if (!a.touched && !pretending()) void change({ kind: 'opened', id: a.id });
    }
    resetPane();
    selected = a.id; work = null; correcting = null;
    drafts[a.id] ??= readDraft(store, a.id, draftEvidence(a.id));
    try {
      split = JSON.parse(store.get(`cue:split:${a.id}`) ?? 'null');
      if (split && (split.ask !== a.id || !Array.isArray(split.legs) || snapshot?.record.directions.some(d => d.id === split?.id))) split = null;
    } catch { split = null; }
    // Opened by the talk under Talk mode, the page must not take focus from it.
    await tick();
    if (selected !== a.id) return;
    if (switched) subjectHeading?.closest('.subject-scroll')?.scrollTo({ top: 0, behavior: 'instant' });
    if (visit && !call.focus) subjectHeading?.focus({ preventScroll: true });
  }
  let move = $state.raw<ScreenMove>();
  let stageMove: ScreenMove | undefined;
  const screenAsk = $derived(current && subject(current.subject) && !current.pending && !stale(current) ? current : null);
  const shownReport = $derived(reportFor(evidence));
  const chat = $derived(evidence && !showReport ? evidence : drawers.manual?.report ? null : drawers.manual?.source);
  let manualScroll = 0;
  // Restore only a manual inspection, never a command, call or send. The new
  // helper snapshot must still expose the same decision and primary revision.
  const detailsKey = 'cue:reload-details';
  function keepDetails() {
    try {
      sessionStorage.removeItem(detailsKey);
      const drawer = drawers.manual;
      if (!active || !snapshot || (selected && !screenAsk) || !drawer?.source || drawer.pane !== 'evidence' || work || outdated) return;
      const { thread, message, hash } = drawer.source;
      const focused = document.activeElement;
      sessionStorage.setItem(detailsKey, JSON.stringify({ url: location.href, at: Date.now(), generation: snapshot.generation,
        ask: selected, primary: screenAsk && reportKey(screenAsk.sources[0]), source: { thread, message, hash }, report: drawer.report,
        top: drawers.command ? manualScroll : side?.querySelector('.report')?.scrollTop,
        focus: focused === field ? 'draft' : focused?.closest('.sh-wide') ? 'wide' : side?.contains(focused) ? 'side' : 'details' }));
    } catch { /* Reload stays available when session storage is disabled. */ }
  }
  async function restoreDetails(view: Snapshot) {
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(detailsKey) ?? 'null');
      sessionStorage.removeItem(detailsKey);
    } catch { return; }
    if (!saved || !active || saved.generation !== view.generation || saved.url !== location.href ||
        Date.now() - saved.at > 120000 || (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type !== 'reload') return;
    const ask = asks.find(a => a.id === saved.ask);
    if (saved.ask !== null && (!ask || !subject(ask.subject) || ask.pending || stale(ask) || reportKey(ask.sources[0]) !== saved.primary)) return;
    const source = saved.source;
    if (!source || typeof source.thread !== 'string' || typeof source.message !== 'string') return;
    const nested = source.hash === '' && /^T-[\w-]+$/.test(source.thread) && /^[\w-]*$/.test(source.message);
    const report = reportFor(source);
    if (nested ? saved.report || !ask : earlier.has(reportKey(source)) ||
      !(ask && reportKey(source) === saved.primary || report && (!ask || report.ask === ask.id))) return;
    if (ask) await choose(ask, false);
    if (!active || selected !== saved.ask || pane || gone) return;
    const details = subjectHeading?.closest('article')?.querySelector<HTMLButtonElement>('.rest .aux');
    await openPane('evidence', nested ? source : report ?? ask!.sources[0], false, saved.report);
    if (!side || !active || pane !== 'evidence' || selected !== saved.ask) return;
    returnFocus = details ?? homeHeading ?? null;
    if (saved.report && Number.isFinite(saved.top)) side.querySelector('.report')?.scrollTo({ top: saved.top, behavior: 'instant' });
    const focus = narrow || saved.focus === 'side' ? side.querySelector('button') : saved.focus === 'wide' ? side.querySelector('.sh-wide')
      : saved.focus === 'draft' ? field : details;
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
  }
  function viewReport(r: CueSavedReport) {
    void openPane('evidence', r, false, true);
    if (!r.seen) void change({ kind: 'seen', thread: r.thread, message: r.message, hash: r.hash });
  }
  // Details opens on the conversation an ask came from, its message marked.
  async function openPane(next: 'overview' | 'evidence', source: CueSource | null = null, automatic = false, report = false, query?: Drawer['waiting']) {
    if (!automatic || !report) move = undefined;
    if (!pane) returnFocus = document.activeElement as HTMLElement;
    if (automatic && drawers.command === undefined) manualScroll = side?.querySelector('.overview, .report')?.scrollTop ?? 0;
    drawers.open({ pane: next, source: next === 'evidence' ? source : null, report, waiting: query }, automatic);
    await tick();
    if (query && waiting === query) {
      side?.querySelector('.overview')?.scrollTo({ top: 0, behavior: 'instant' });
      field?.focus({ preventScroll: true });
    }
    if (automatic || pane !== next) return;
    // The overview covers the page, so focus moves to the sheet itself (no ring until Tab, as in the Work drawer);
    // narrow evidence also covers the page, so focus moves to its first control.
    if (next === 'overview') side?.focus({ preventScroll: true });
    else if (narrow) side?.querySelector('button')?.focus();
  }
  let priorityEditor = $state<ReturnType<typeof CuePriorities>>();
  let workerEditor = $state<ReturnType<typeof CueWorkerControls>>();
  async function proposeReply(line: Line) {
    const id = context;
    if (!id || !binding || !active || work || !canDirect || answered || correcting || busy || sending || discussing ||
        composer?.busy() || draft(id) || !lines.includes(line) || !line.currentEvidence || (line.role !== 'user' && !line.direct)) return;
    edit(id, line.text, previousDrafts(id), true);
    typing = true;
    await tick();
    if (context === id) field?.focus({ preventScroll: true });
  }
  async function proposePriority(line: Line) {
    if (context || !binding || busy || sending || discussing || pretending() || !priorityRequest(line) || !lines.includes(line)) return;
    const bound = session;
    if (pane !== 'overview' || waiting) await openPane('overview');
    if (bound === session && pane === 'overview' && lines.includes(line)) priorityEditor?.describePriority(line);
  }
  function resetPane() { drawers.open(); move = undefined; }
  function clearMove() {
    const original = drawers.command !== undefined && drawers.manual;
    drawers.clear(); move = undefined;
    if (original) void tick().then(() => {
      if (drawers.visible === original) side?.querySelector('.overview, .report')?.scrollTo({ top: manualScroll, behavior: 'instant' });
    });
  }
  async function closePane() {
    resetPane();
    await tick();
    (returnFocus?.isConnected ? returnFocus : subjectHeading ?? homeHeading)?.focus({ preventScroll: true });
  }
  function matchingProjects(name: string) {
    return columns.filter(c => c.name.toLowerCase() === name.toLowerCase() && fullDeck.some(a => column(a) === c.key));
  }
  function localOnly(text: string) {
    const request = deckRequest(text);
    // “Do the migration first” can be an instruction to this worker, not a project order.
    return screenCommand(text) || !!receiptQuery(text) || (!!request && (request.mode === 'reset' || matchingProjects(request.name).length === 1));
  }
  // Only explicit user commands can move this view. Never interpret an agent's text.
  let commandId = 0;
  async function screen(text: string) {
    const id = ++commandId;
    const origin = composer;
    if (!active || gone || work || !snapshot) return false;
    toast = '';
    const request = navigationRequest(text) ? undefined : deckRequest(text);
    if (request) {
      if (request.mode === 'reset') choice = null;
      else {
        const matches = matchingProjects(request.name);
        if (matches.length !== 1) {
          say(matches.length ? 'Several projects have that name. The order is unchanged.' : 'No open asks match that project.');
          return false;
        }
        if (request.mode === 'waiting') {
          const project = matches[0];
          const rows = fullDeck.filter(a => column(a) === project.key && (!request.others || a.id !== context));
          const count = rows.length;
          say(count ? `${project.name}: ${count} open ${count === 1 ? 'ask' : 'asks'}. ${count > 1 ? 'First: ' : ''}${waitingHeadline(rows[0])}`
            : `No other open asks for ${project.name}.`);
          return true;
        }
        choice = { mode: request.mode, project: matches[0].key, name: matches[0].name };
      }
      callChoice = coordinator && !!choice;
      if (coordinator && ordered[0]) void choose(ordered[0], false);
      else void goHome();
      return true;
    }
    const query = receiptQuery(text);
    if (query) {
      if (!dirView) { say('Delivery status is unavailable.'); return false; }
      const record = receiptFor(query, context, dirView.directions, workOf);
      if (!context && record !== 'ambiguous') {
        const matches = dirView.workers?.filter(w => !query.name || (w.thread &&
          [w.thread, workOf(w.thread).title].some(name => name.toLowerCase() === query.name))) ?? [];
        const worker = matches[0];
        if (query.name && worker && (matches.some(w => w.thread !== worker.thread) || (record && record.legs[0].destination !== worker.thread))) {
          say('Several conversations match. Use the full thread ID.'); return false;
        }
        if (worker && (!record || worker.created > record.createdAt)) {
          const status = worker.state === 'received' ? 'Received' : worker.state === 'cancelled' ? 'Not sent' : 'Delivery uncertain';
          say(`${status} · ${worker.thread ? workName(worker.thread) : 'New private work'} · ${worker.text ?? 'Message text expired'}`);
          return true;
        }
      }
      if (!record || record === 'ambiguous') {
        say(record === 'ambiguous' ? 'Several conversations match. Use the full thread title or ID.' : 'No matching reply in Cue’s records.');
        return false;
      }
      const target = asks.find(a => a.id === record.ask);
      if (!target) { say('This reply is unavailable.'); return false; }
      void reviewDelivery(target, record.legs[0].operation);
      say(legSummary(record));
      return true;
    }
    if (/^clear(?: highlights?)?$/i.test(text)) {
      clearMove();
      return true;
    }
    if (navigationRequest(text) || (suggestion && text === suggestion)) {
      const command = text === suggestion ? 'next' : text;
      const expected = navigation(snapshot, selected, command, choice);
      if (!expected) { say('That drawer or ask is unavailable.'); return false; }
      const { generation, record: { revision } } = snapshot;
      const bound = session, drawer = drawers.visible, mode = call.focus, callId = discussionCall, order = choice;
      const valid = () => id === commandId && composer === origin && !composer?.busy() && active && !gone && !work && bound === session && !outdated &&
        snapshot?.generation === generation && snapshot.record.revision === revision && drawers.visible === drawer &&
        call.focus === mode && discussionCall === callId && choice === order && draft(context).trim() === text;
      try {
        const target = FAKE_PREVIEW || sampleOn() || pretending() ? expected : await api<typeof expected>('cue/screen',
          { generation, revision, ask: selected, choice, text: command });
        if (!valid()) return false;
        if (target.action !== expected.action || target.ask !== expected.ask ||
            (target.action === 'drawer' && (expected.action !== 'drawer' || target.drawer !== expected.drawer || target.waiting !== expected.waiting))) {
          say('The deck changed. Review it again.'); return false;
        }
        if (target.action === 'drawer') {
          if (coordinator) call.focus = false;
          const primary = screenAsk?.sources[0];
          if (target.waiting || waiting || target.drawer !== pane || (target.drawer === 'evidence' && primary &&
              (showReport || !evidence || reportKey(evidence) !== reportKey(primary)))) await openPane(target.drawer, primary, true, false, target.waiting);
        } else {
          if (coordinator && /^show me$/i.test(text)) call.focus = false;
          if (selected !== target.ask) await choose(asks.find(a => a.id === target.ask)!, false);
          else if (pane === 'overview' || (narrow && pane === 'evidence')) {
            if (drawers.command === undefined) manualScroll = side?.querySelector('.overview, .report')?.scrollTop ?? 0;
            drawers.open(undefined, true);
            move = undefined;
          }
        }
      } catch (e) { if (valid()) say(failure(e)); return false; }
      return true;
    }
    if (!screenCommand(text)) return false;
    const onStage = coordinator && call.focus;
    const source = !onStage && pane === 'evidence' ? evidence : current?.sources[0];
    const report = reportFor(source);
    const body = report?.text ?? (current && source && reportKey(current.sources[0]) === reportKey(source) ? current.show : null);
    if (!source || !body || (!onStage && pane === 'overview') || (selected && !screenAsk) || staleSource(source)) {
      say('That target is unavailable or ambiguous. Try a block number or an exact quote.');
      return false;
    }
    const { thread, message, hash } = source;
    const generation = snapshot.generation, revision = snapshot.record.revision;
    const bound = session, drawerAtStart = drawers.visible, callAtStart = discussionCall;
    const reading = readQuote(text);
    if (reading && (!coordinator || !binding)) { say('Start Talk to read a passage aloud.'); return false; }
    const voice = reading && coordinatorReply(context, binding);
    const stageChoice = () => onStage && binding ? call.stageChoices.get(binding) : undefined;
    const initialChoice = stageChoice();
    const valid = () => id === commandId && !gone && active && !work && bound === session && drawerAtStart === drawers.visible &&
      composer === origin && !composer?.busy() && stageChoice() === initialChoice &&
      discussionCall === callAtStart && onStage === (coordinator && call.focus) && draft(context).trim() === text &&
      snapshot?.generation === generation && snapshot.record.revision === revision && !outdated;
    try {
      // In-browser samples have no record on the helper. Never send their commands to a real account.
      const target = sampleOn() || pretending() ? resolveScreenRequest({ text: body, message, revision: hash }, text)
        : await api<ScreenMove>('cue/screen', { generation, revision, ask: context, source: { thread, message, hash }, text });
      if (!valid()) return false;
      if (!target || target.revision !== hash) { say('That target is unavailable or ambiguous.'); return false; }
      const visible = await reveal(target, source, onStage);
      if (!visible) return false;
      if (voice && target.words) voice.speak(target.words, undefined, visible);
    } catch (e) {
      if (valid()) say(failure(e));
      return false;
    }
    return true;
  }
  async function reveal(target: ScreenMove, source: CueSource, onStage: boolean) {
    const id = commandId, bound = session, callAtStart = discussionCall;
    move = target;
    stageMove = onStage ? target : undefined;
    if (!onStage) await openPane('evidence', source, true, true);
    else await tick();
    if (move !== target || id !== commandId) return;
    const article = onStage ? document.querySelector('.talk-mode .visual article[data-screen]')
      : side?.querySelector('.report article[data-screen]');
    const mark = article?.querySelector('mark');
    const visible = () => id === commandId && bound === session && !gone && active && !work &&
      callAtStart === discussionCall && move === target && onStage === (coordinator && call.focus) &&
      !!article?.getClientRects().length && (!target.words || (!!mark?.getClientRects().length && mark.textContent === target.words));
    if (visible()) return () => visible() && (!mark || Array.from(mark.getClientRects()).some(rect =>
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === mark));
    move = undefined;
    say('That part of the report is hidden.');
  }
  async function localCommand() {
    const id = context, text = draft(id).trim();
    if (composer?.busy()) return;
    if (isCommand(text)) { if (await screen(text) && draft(id).trim() === text) edit(id, '', previousDrafts(id), false); }
    else say('Draft kept. Nothing was sent.');
  }
  const isCommand = (text: string) => !!deckRequest(text) || !!receiptQuery(text) || screenCommand(text) || text === suggestion;

  let lines = $state<Line[]>([]);
  const speaker = (line: Line) => line.role === 'user' ? 'You' : FAKE_PREVIEW ? 'Cue · Sample reply' : line.direct === undefined ? 'Earlier discussion' : line.direct ? 'Cue' : 'Cue via Puck';
  // Compose locally. Provider history and speech must never ingest journal entries.
  const timeline = $derived([...lines, ...(context ? askDirections.map(direction => ({ at: direction.createdAt, direction })) : [])]
    .sort((a, b) => a.at - b.at));
  let partial = $state('');
  let outdated = $state(false);
  let asking = $state('');
  const discussing = $derived(!!asking);
  let discussionError = $state('');
  let turn: AbortController | undefined;
  let session = 0;
  const binding = $derived(outdated || !snapshot || (context && (!current || current.pending || stale(current))) ? null : sessionKey(context ? current : null));
  // A reply can depend on an earlier topic from the same call, even on Home.
  const historyAccess = $derived(JSON.stringify([snapshot?.unavailable.asks, snapshot?.staleSources, snapshot?.stalePriorSources, snapshot?.earlierReports, reports.map(reportKey),
    asks.filter(a => a.priorSources?.length).map(a => [a.id, a.priorSources])]));
  // Closing the HTTP request also cancels the helper's in-flight discussion.
  $effect(() => {
    const ask = context;
    void historyAccess;
    const currentSession = ++session;
    lines = []; partial = ''; discussionError = ''; asking = '';
    if (!active || work || !binding) return;
    const load = new AbortController();
    turn = load;
    const path = 'cue/discussion' + (ask ? `?ask=${encodeURIComponent(ask)}` : '');
    void api<Line[]>(path, undefined, undefined, load.signal).then(async history => {
      if (currentSession !== session || load.signal.aborted) return;
      const receipt = document.activeElement?.closest<HTMLElement>('.discussion [data-leg]');
      lines = history;
      await tick();
      if (receipt?.isConnected && currentSession === session && (document.activeElement === document.body || receipt.contains(document.activeElement))) {
        if (document.activeElement === document.body) receipt.focus({ preventScroll: true });
        receipt.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    }, e => { if (!load.signal.aborted) discussionError = failure(e); });
    return () => turn?.abort();
  });
  $effect(() => {
    if (!coordinator) return;
    call.lines = lines.map(l => ({ who: l.role === 'user' ? 'you' : 'puck', text: l.text, at: l.at }));
  });
  let discussionCall: string | undefined;
  let callAnswer = $state<string>();
  $effect(() => {
    if (!coordinator) return;
    const id = discussionCall = crypto.randomUUID();
    return () => {
      turn?.abort();
      if (stageMove && move === stageMove) move = undefined;
      stageMove = undefined;
      discussionCall = undefined;
      callAnswer = undefined;
      void api('cue/discussion/end-call', { call: id }).catch(() => { /* Never reuse the call ID after disconnect. */ });
    };
  });
  const visibleReport = $derived(showReport && !(coordinator && call.focus) ? shownReport : undefined);
  const canDiscuss = $derived((context ? current?.state !== 'resolved' || !!visibleReport : !homeFiles.length) &&
    (!visibleReport || !earlier.has(reportKey(visibleReport))));
  function discussionSelection() {
    const stage = coordinator && call.focus;
    if (!stage && !showReport) return;
    // A Talk chip can replace a target without changing the last screen command.
    const article = document.querySelector<HTMLElement>(stage
      ? '.talk-mode .visual article[data-block]'
      : '.cue .evidence-view.report article[data-screen]');
    const blockId = article?.dataset.block;
    if (!article || !blockId || !article.getClientRects().length || article.closest('[hidden], [inert], [aria-hidden="true"]')) return;
    if (article.dataset.screen && move?.blockId === blockId) return move;
    if (stage && current && article.dataset.picked) return { action: 'show', blockId, revision: current.sources[0].hash };
  }
  async function discuss(provider: 'cue' | 'puck') {
    const ask = context, text = draft(ask), bound = session;
    if (!snapshot || !binding || !text.trim() || composer?.busy() || sending || busy || discussing) return;
    if (isCommand(text.trim())) return localCommand();
    if (!canDiscuss || (provider === 'cue' && !snapshot.directAgent)) return;
    const command = commandId, drawer = drawers.visible, onStage = coordinator && call.focus;
    const priorChoice = call.stageChoices.get(binding), callId = discussionCall;
    const report = visibleReport && { thread: visibleReport.thread, message: visibleReport.message, hash: visibleReport.hash };
    const { speak, playback } = coordinatorReply(ask, binding);
    turn?.abort();
    const request = turn = new AbortController();
    const key = binding;
    const valid = () => bound === session && turn === request && !request.signal.aborted && !gone && active && !work && binding === key && context === ask;
    const sameScreen = () => valid() && !outdated && command === commandId && drawer === drawers.visible &&
      callId === discussionCall && onStage === (coordinator && call.focus) && call.stageChoices.get(key) === priorChoice &&
      (!report || (!!visibleReport && reportKey(visibleReport) === reportKey(report)));
    asking = provider === 'cue' ? 'Asking Cue…' : 'Asking Puck…'; discussionError = ''; toast = '';
    try {
      const screen = coordinator && call.focus ? 'talk' : pane === 'evidence' ? 'details' : pane ?? (ask ? 'ask' : 'home');
      const history = await api<Line[]>('cue/discussion', { id: crypto.randomUUID(), ask, text, provider, screen, call: discussionCall,
        playback: discussionCall ? playback : undefined,
        report, shown: discussionSelection(), generation: snapshot.generation, revision: snapshot.record.revision }, undefined, request.signal,
        (response, check) => readDiscussionStream(response, check, value => {
          if (!valid()) return request.abort();
          partial = value;
        }));
      if (!valid()) return;
      if (!Array.isArray(history) || history.at(-1)?.role !== 'agent') throw new Error('Discussion interrupted. Cue will not retry it.');
      lines = history;
      const unchanged = draft(ask) === text && !composer?.busy();
      if (unchanged) edit(ask, '', previousDrafts(ask), false);
      const last = history.at(-1);
      const source = visibleReport ?? current?.sources[0];
      const citation = last?.citation;
      let visible: (() => boolean) | undefined = citation ? undefined : sameScreen;
      if (provider === 'cue' && last?.direct && citation?.action === 'highlight' && citation.words && source &&
          citation.revision === source.hash && unchanged && sameScreen() && !staleSource(source) &&
          (onStage || !pane || !!report)) visible = await reveal(citation, source, onStage);
      if (valid() && unchanged && last?.role === 'agent' && visible?.()) speak(last.text, last.spoken, visible);
      await tick();
      if (bound === session) document.querySelector('.cue .discussion:not([hidden])')?.lastElementChild?.scrollIntoView({ block: 'nearest' });
    } catch (e: any) { if (valid()) discussionError = failure(e); }
    finally {
      if (bound === session) { partial = ''; asking = ''; }
      if (!gone && !request.signal.aborted) await refresh();
    }
  }
  let workRequest = 0;
  async function loadWork() {
    const id = ++workRequest;
    try {
      const next = await api<CoordinatorRead>('coordinator?workOnly=1');
      if (id !== workRequest) return;
      workRead = next;
      workError = '';
    } catch (e: any) {
      if (id !== workRequest) return;
      workRead = null;
      workError = e.message;
    }
  }
  function matchingAsks(row: CoordinatorRead['work'][number]) {
    if (!row.standalone || !row.finished || row.ownerId !== workRead?.scope.ownerId) return [];
    return asks.filter(a => a.sources.some(s => s.thread === row.id && s.message === row.finished && !staleSource(s)));
  }
  const waitingWork = $derived(workRead ? waitingQuestions(workRead, row => matchingAsks(row).length > 0) : []);
  const stoppedWork = $derived(workRead?.work.some(row => row.standalone && row.ownerId === workRead?.scope.ownerId &&
    row.state === 'error' && Date.parse(row.finishedAt ?? row.updatedAt) >= now - 7 * 86400000 &&
    !asks.some(a => a.sources.some(s => s.thread === row.id && s.stop === (row.finishedAt ?? `error:${row.updatedAt}`)))));
  function staleSource(s: CueSource) {
    return snapshot?.staleSources.some(t => reportKey(t) === reportKey(s) && t.dialog === s.dialog && t.stop === s.stop);
  }
  function stale(a: CueAsk) { return a.sources.some(staleSource); }
  $effect(() => {
    void version;
    if (active) {
      void refresh();
      loadWork();
    }
  });
  onMount(() => {
    // Home is where Talk is: the voice process loads now (about 2 GB for 10 minutes), so a call starts at once
    // (2026-12-09: Clayton's first call took over 20 s). It never starts the first download unasked.
    if (active && !FAKE_PREVIEW && !pretending()) prewarmVoice();
    const media = matchMedia('(max-width: 850px)');
    const resize = () => narrow = media.matches;
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  });
</script>

{#snippet rich(t: string)}{#each boldParts(t) as p, i}{#if i % 2}<b>{p}</b>{:else}{p}{/if}{/each}{/snippet}
{#snippet sum(a: CueAsk)}{@const rec = recommended(a)}
  <!-- In the summary's own order; consecutive option lines form one labelled list, and the note follows on its own. -->
  {#each sumGroups(a) as g}{#if Array.isArray(g)}<dl class="opts">{#each g as l}<dt>{cap(l.name)}{#if rec && same(rec, l.name)}<small><span class="sr">, </span>Recommended</small>{/if}</dt><dd>{@render rich('text' in l ? l.text : '')}</dd>{/each}</dl>
  {:else if g.kind === 'rec'}<p class="rec"><span class="by">{g.by === 'work' ? 'The work recommends' : 'Puck suggests'}</span> <span class="nm">{cap(unbold(g.name))}</span>{#if g.why}{' · '}{@render rich(g.why)}{/if}</p>
  {:else if g.kind === 'note'}<p class="note">Note: {@render rich(g.text)}</p>
  {:else if g.kind !== 'opt'}<p>{@render rich(g.text)}</p>{/if}{/each}
{/snippet}
{#snippet tc(a: CueAsk, lead = false)}{@const s = subject(a.subject)}<button class="tc ask-card" data-ask={a.id} class:lead style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="tc-h"><span class="tc-p">{s?.project?.name ?? noProject}</span><span class="tc-t">{s?.title ?? 'Unavailable Subject'}{#if fresh(a)} <span class="new">New</span>{/if}</span><span class="tc-q">{headline(a)}</span></span>{#if waitText(a)}<span class="tc-b"><span class="tc-w">{waitText(a)}</span></span>{/if}</button>{/snippet}
{#snippet ar(a: CueAsk)}{@const s = subject(a.subject)}<button class="ar ask-row" data-ask={a.id} style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? noProject}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b>{#if fresh(a)} <span class="new">New</span>{/if} · {headline(a)}</span>{#if waitText(a)}<span class="w" class:due={pressing(a)} class:age={!a.blocking && a.dueAt === null}>{waitText(a)}</span>{/if}</button>{/snippet}
{#snippet ur(a: CueAsk)}{@const s = subject(a.subject)}<button class="ur outcome" style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? noProject}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b>{#if doneNote(a)}{' · '}{doneNote(a)}{/if}</span><span class="when">{dayWord(a.updatedAt)}</span></button>{/snippet}
{#snippet puckImage()}<LivePuck src={puck.settings?.avatar.image ?? ''} />{/snippet}
{#snippet wv()}<span class="wv" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
<!-- No Talk while a call is on; its place stays, so Home does not move (Clayton, 2026-12-09). -->
{#snippet talk()}{#if homeCall}{@render homeControls()}{:else}<button class="talk-big" style:visibility={inCall() ? 'hidden' : null} onpointerenter={() => !FAKE_PREVIEW && prewarmVoice()} onclick={e => (composer ? composer.talk(e.currentTarget) : talkNow(false, e.currentTarget))}>{@render wv()}Talk</button>{/if}{/snippet}
<!-- The minimized call, under Home's Puck: what it is doing, then the same controls as Talk mode. -->
{#snippet homeControls()}<div class="home-call" role="group" aria-label="Call with Cue">
  <!-- The state sits on its own line above the controls, in a fixed slot, so they stay centred and never move. -->
  <span class="hc-state" role="status">{callStatus()}</span>
  <span class="hc-row">
  <button class="hc-round" aria-pressed={call.muted} aria-label={call.muted ? 'Unmute' : 'Mute'} title={call.muted ? 'Unmute' : 'Mute'} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} size={18} /></button>
  <button class="hc-pill hc-end" onclick={() => endCall()}><Icon name="hangup" size={16} />End</button>
  <button class="hc-pill" onclick={() => { flyFrom.rect = null; call.focus = true; }}>Open</button></span>
  <!-- What's on deck: a dot per ask, the one the call is on in its project's colour, so he knows more are coming. -->
  <span class="hc-deck" aria-label={deck.length > 1 ? `${deck.findIndex(a => a.id === call.onAsk?.id) + 1 || 'None'} of ${deck.length} on deck` : undefined}>{#if deck.length > 1}{#each deck as a (a.id)}<i class:on={a.id === call.onAsk?.id} style={a.id === call.onAsk?.id ? cueProjectStyle(a.project?.id) : ''}></i>{/each}{/if}</span>
</div>{/snippet}
<!-- On an ask the call takes the composer's place: Puck small, as on Home, over the same controls (Clayton, 2026-12-09). -->
{#snippet askCall()}<div class="ask-call"><span class="dock-puck">{@render puckImage()}</span>{@render homeControls()}<button class="text-btn type-instead" onclick={() => (typing = true)}>Type Instead</button></div>{/snippet}
{#snippet pi(n: string, cls = '')}<svg class="pi {cls}" viewBox="0 0 20 20" aria-hidden="true"><path d={glyph(n)} /></svg>{/snippet}
{#snippet pri()}{#if !choice}<span class="pri">{priorityLine} · <button class="text-btn" onclick={() => openPane('overview')}>Change</button></span>{/if}{/snippet}
{#snippet unopened()}<div class="boot now" role="alert"><h1>Couldn't Open This</h1><p>This part of the page didn't load.</p><div class="actions"><button class="primary" onclick={() => location.reload()}>Reload</button></div></div>{/snippet}
{#snippet pulse()}<span class="pulse small" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
{#snippet unassigned()}
  {#if waitingWork.length}
    <section class="hs waits" aria-label="Questions to check">
      <h2>Waiting for Input</h2>
      <p class="detail">Cue couldn’t confirm who should answer.</p>
      {#each waitingWork as row (row.id)}
        <button class="text-btn delivery-notice" onclick={() => openThread(row.id, row.kind === 'space')}>
          <strong>{row.parentTitle ? `${row.parentTitle} / ` : ''}{workName(row.id)}</strong> · {row.asking} <u>Open in Work</u>
        </button>
      {/each}
    </section>
  {/if}
{/snippet}
<!-- Home's status line, in one place under Talk (Agenda: in the header, under the day) whatever it says, so nothing moves when it changes: getting the saved
     record, a check for updates while one runs (after a check that worked, nothing), a failed check until one works, or
     finished work still to be read. It carries every caveat (README, No false all-clears), so the area below can say
     "You're all set" once a check has answered. -->
{#snippet status()}<div class="status" role="status">{#if !snapshot}<p class="sync">{@render pulse()}Getting your work…</p>
  {:else if reading}<p class="sync">{@render pulse()}Checking your work…</p>
  {:else if snapshot.modelNotice && !sync?.unreachable}<p class="sync failed">{snapshot.modelNotice} <button class="text-btn" bind:this={tryNow} onclick={retryCatchUp}>Try Now</button></p>
  {:else if sync?.ok === false}<p class="sync failed">{sync.unreachable ? "Your work isn't being checked right now." : "Couldn't check your work for anything new."} <button class="text-btn" bind:this={tryNow} onclick={retryCatchUp}>Try Now</button></p>
  {:else if !sync}<p class="sync">{@render pulse()}Checking your work…</p>
  {:else if snapshot.historyGaps}<p class="sync">Some reply histories were unavailable. Cue will check again.</p>
  {:else if sync.waiting}<p class="sync">Some finished work hasn't been checked yet.</p>{/if}
  {#if snapshot?.cleanup}<p class="sync">Cue couldn’t confirm cleanup of {snapshot.cleanup} temporary {snapshot.cleanup === 1 ? 'discussion' : 'discussions'}. Check your Puck chats in Amp.</p>{/if}</div>{/snippet}
<!-- Where the asks would be, when none is open: the first look at a new account's work while it runs, then "You're all set". -->
{#snippet quiet()}{#if choice?.mode === 'only'}<p class="quiet-h">No open asks for {choice.name}</p>
  {:else if stoppedWork}
    <div class="quiet-state"><p class="quiet-h">Work stopped with an error</p><p class="quiet-sub">Open the work to see what happened.</p>
      <button class="text-btn" onclick={() => openPane('overview')}>See What's in Play</button>
    </div>
  {:else if firstLook && !sync}<div class="quiet-state"><p class="quiet-h">Looking through your work</p><p class="quiet-sub">This first look covers the last week and can take a minute. Anything that needs a decision from you shows up here.</p></div>
  {:else if !waitingWork.length && sync?.ok && !sync.waiting && !snapshot?.historyGaps && !snapshot?.modelNotice && !snapshot?.cleanup && !reading && !error && !snapshot?.unavailable.asks.length && !notices.length && dirView && !workerHold}
    <div class="quiet-state">
      {#if workError}<p class="quiet-h">Work status is unavailable</p>
      {:else if !workRead}<p class="quiet-h">Checking work status…</p>
      {:else if finished.length}<p class="quiet-h">No open decisions for you</p><p class="quiet-sub">{finished.length} new {finished.length === 1 ? 'report' : 'reports'} to review</p>
      {:else}<p class="quiet-h">You're all set</p><p class="quiet-sub">When your work needs a decision from you, it shows up here.</p>{/if}
      <button class="text-btn" onclick={() => openPane('overview')}>See What's in Play</button>
    </div>{/if}{/snippet}
{#snippet fr(w: CueSavedReport)}
  {@const row = workRead?.work.find(x => x.id === w.thread)}
  <button class="ur finished" disabled={busy} data-thread={w.thread} style={cueProjectStyle(row?.projectId)} onclick={() => viewReport(w)}>
    <span class="lp">{row?.projectName ?? noProject}</span><span class="t"><b>{workName(w.thread)}</b> · {unbold(w.text.split('<suggested-replies>')[0]).replace(/^#+\s+/, '').slice(0, 120)}</span><span class="when">{reportStamp(w)}</span>
  </button>
{/snippet}
{#snippet directionRow(direction?: CueDirectionView)}
  {#if current}
    <CueDirections {direction} split={direction ? null : split} directions={askDirections} question={current.question} done={current.state === 'resolved'} busy={sending}
      canCorrect={active && !work && context === current.id && canDirect && !busy && !discussing ? correctionTarget : null}
      preview={active && !work && context === current.id && !dialog && screenAsk && dirView?.enabled && snapshot
        ? { generation: snapshot.generation, revision: snapshot.record.revision, ask: current.id, destination: current.sources[0].thread, draft: draft(current.id) } : null}
      pending={busy || discussing} work={thread => ({ ...workOf(thread), title: workName(thread) })} onsend={commit} oncancel={() => { split = null; void tick().then(() => field?.focus({ preventScroll: true })); }} onleg={leg} oncorrect={correct} />
  {/if}
{/snippet}
{#snippet discussion()}
  {#if timeline.length || discussing || discussionError}
    <section class="discussion" aria-label="Discussion" aria-live="polite">
      {#each timeline as line ('direction' in line ? line.direction.id : line)}
        {#if 'direction' in line}
          {@render directionRow(line.direction)}
        {:else}
        <p class="detail">{speaker(line)} · {stamp(line.at)}</p>
        {#if line.selection}<p class="detail">{line.selection}</p>{/if}
        {#if line.role === 'user'}
          <p class="words">{line.text}</p>
          {#if !context && binding && !pretending() && priorityRequest(line) && columns.some(c => c.id)}
            <button type="button" class="text-btn" disabled={busy || sending || discussing || (pane === 'overview' && !priorityEditor?.canDescribePriority())}
              onclick={() => proposePriority(line)}>Use as Priority Draft</button>
          {/if}
        {:else}
          <div class="md">{@html markdown(line.text)}</div>
          {#if !context && binding && !pane && !pretending() && line.direct && workerEditor && line.text.length <= 16000}
            <button type="button" class="text-btn" disabled={busy || sending || discussing || !workerEditor.canDraft()}
              onclick={() => { if (lines.includes(line) && binding && !context) workerEditor?.draft(line.text); }}>Use as Worker Draft</button>
          {/if}
        {/if}
        {#if context && binding && canDirect && !answered && !correcting && !pretending() && line.currentEvidence && (line.role === 'user' || line.direct) && line.text.length <= 16000 && !isCommand(line.text.trim())}
          <button type="button" class="text-btn reply-draft" disabled={busy || sending || discussing || !!draft(context) || composer?.busy()}
            onclick={() => proposeReply(line)}>{line.role === 'user' ? 'Reuse My Words' : 'Use as Reply Draft'}</button>
        {/if}
        {/if}
      {/each}
      {#if discussing}
        <p role="status">{asking}</p>
        {#if partial}<p class="words" aria-live="off">{partial}</p>{/if}
      {/if}
      {#if discussionError}<p role="alert">{discussionError}</p>{/if}
    </section>
  {/if}
{/snippet}
{#snippet doneRows()}{#each done.slice(0, 4) as a (a.id)}{@render ur(a)}{/each}{/snippet}

<svelte:window onpagehide={keepDetails} onkeydown={e => {
  if (!active) return;
  const target = e.target instanceof Element ? e.target : null;
  if (e.key === ' ' && !pane && !selected && !target?.closest('input, textarea, button, select, a, [contenteditable], aside.flyout, dialog')) {
    e.preventDefault();
    if (inCall()) { call.focus = true; return; }
    const big = document.querySelector<HTMLElement>('section.cue .talk-big');
    void (composer ? composer.talk(big) : talkNow(false, big));
  }
  if (e.key !== 'Escape') return;
  if (cueBar.open && !pane) { void closeBar(); return; }
  if (pane && !target?.closest('aside.flyout, .menu, dialog, .matters form, .cue-scope textarea')) {
    e.preventDefault(); void closePane();
  }
}} />
<section class="cue" class:split={pane === 'evidence'} aria-label="Cue" style:--dock-h="{dockH}px">
  <div class="primary" inert={narrow && pane === 'evidence'}>
    {#if error && snapshot}<div class="error" role="alert">{error} <button onclick={refresh}>Try Again</button></div>{/if}
    {#if !snapshot}{#if error && notInstalled}<div class="boot now" role="alert"><h1>Cue Isn't Fully Installed</h1><p>Part of Cue didn't install, so it can't open what it keeps on this computer. Your chats in Amp aren't affected. Run the install command again in Terminal:</p><code class="command">{INSTALL_COMMAND}</code></div>
      {:else if error}<div class="boot now" role="alert"><h1>Couldn't Load Home</h1><p>Cue couldn't open what it keeps on this computer. Your chats in Amp aren't affected. Try again. If it still doesn't load, run the install command again in Terminal: <code>{INSTALL_COMMAND}</code></p><div class="actions"><button class="btn" onclick={refresh}>Try Again</button></div></div>
      <!-- Home's frame shows at once, in the theme's own layout, so nothing moves when the asks arrive; only they wait for the saved record. -->
      {:else}<div class="home-scroll"><div class="stage">
        {#if look.frame === 'board'}<section class="home f-board"><div class="tile b-hero">{@render puckImage()}{@render talk()}{@render status()}</div></section>
        {:else if look.frame === 'slots'}<section class="home f-slots"><div class="hero h-greeting"><div class="greet-main"><p class="greet">{greeting}<small>{new Date(now).toLocaleDateString(undefined, { weekday: 'long' })}</small></p>{@render status()}</div><div class="greet-side">{@render talk()}{@render puckImage()}</div></div></section>
        {:else}<section class="home"><div class="hero">{@render puckImage()}{@render talk()}{@render status()}</div></section>{/if}
      </div></div>{/if}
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
          <header class="hd"><p class="where"><span class="proj">{s.project?.name ?? noProject}</span><span class="eff">{s.title}</span>{#if current.state === 'resolved'}<span class="kind">Decision Closed</span>{:else if current.blocking}<span class="kind">Work is stopped until you answer</span>{:else if current.dueAt !== null}<span class="kind">Due {day(current.dueAt)}</span>{/if}</p>
          <h1 bind:this={subjectHeading} tabindex="-1">{current.pending && current.pending.question !== current.question ? 'Previously: ' : ''}{questionFor(current)}</h1></header>
          <div class="bd">
          {#if liveDialog}
            <div class="body summary dialog-evidence">{liveDialog.detail}</div>
          {:else}<div class="body summary">{@render sum(current)}</div>{/if}
          <!-- One block of the report, exactly as written, when seeing it helps decide (decided 2026-12-09). -->
          {#if current.show}{@const code = codeOf(current.show)}<figure class="shown md">{@html markdown(current.show)}{#if code !== null}<button class="text-btn copy" onclick={() => copyShown(code)}>{copied ? 'Copied' : 'Copy'}</button>{/if}</figure>{/if}
          <!-- A settled ask is read-only: the helper refuses parking or answering it, so the page says how it ended instead. -->
          {#if current.state === 'resolved'}<p class="reason">Closed {day(current.updatedAt)} · {outcomeText(current)}</p>
          {:else}
          {#if current.blocking}<p class="reason">Waiting on this answer: {current.blocking}</p>{/if}
          {#if current.dueAt !== null}<p class="reason">External due date: {stamp(current.dueAt)}</p>{/if}
          {/if}
          {#if current.state !== 'resolved' && (current.pending || stale(current))}<section class="hold" role="status"><p>Evidence changed. Your draft is retained; direction is on hold.</p>{#if current.pending}<p>{unbold(current.pending.summary).replace(/\n+/g, ' ')}</p><button disabled={busy} onclick={() => change({ kind: 'review', id: current.id })}>Review Update</button>{:else}<p>A new source-grounded readout is needed before answering.</p>{/if}</section>{/if}
          <!-- What settles the ask comes first (Clayton's review 2026-12-09): its answers (the options its question names, or
               Yes and No), else Answer, which puts you in the box; then Decide Later and Already Handled. Details only adds to the decision, so it
               is a quiet link at the end. Answering in your own words is the box below. -->
          {#if !dialog && orderedAnswers?.length}
            <p class="choice-effect" id="cue-choice-effect">Choose an answer to send to <b>{workName(current.sources[0].thread)}</b>.{draft(current.id).trim() ? ' Your draft stays here.' : ''}</p>
          {:else if offered && fullAnswer}
            <p class="choice-effect">Write the full instruction so <b>{workName(current.sources[0].thread)}</b> knows which decision you mean.</p>
          {/if}
          <div class="chips actions">
            {#if dialog && current.state !== 'resolved'}<button class="btn answer" onclick={openDialog}>{liveDialog ? 'Answer in Original Chat' : 'Check Original Chat'}</button>
            {:else if offered}
              {#each orderedAnswers ?? [] as o (o)}{@const label = o[0].toUpperCase() + o.slice(1)}
                <button class="btn" class:answer={!pick || o === pick} class:option={pick && o !== pick} disabled={busy || sending || discussing}
                  aria-describedby="cue-choice-effect" title={`Send “${label}” to ${workName(current.sources[0].thread)}${o === pick ? ' (recommended)' : ''}`}
                  onclick={() => direct(false, label)}>{label}</button>
              {:else}<button class="btn answer" onclick={async () => { typing = true; await tick(); field?.focus(); }}>Write an Answer</button>{/each}
            {/if}
            <!-- The quiet actions and Details wrap as one group, so they never split across lines. An ask whose return time
                 has passed is back, so it offers Decide Later again, not Bring Back Now. -->
            <span class="rest">
            {#if !answered && parkedNow(current)}<button class="btn" disabled={busy} onclick={() => change({ kind: 'resume', id: current.id }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Bring Back Now</button>
            {:else if !answered && current.state !== 'resolved'}<button class="btn later" disabled={busy} title="Set it aside until you bring it back; the work is not told" onclick={() => change({ kind: 'park', id: current.id, until: null }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Decide Later</button>{/if}
            {#if current.state !== 'resolved' && !current.pending && !stale(current)}<button class="btn later" disabled={busy} title="Close it in Cue: you answered it elsewhere, already did it, or it no longer applies. The work is not told." onclick={() => change({ kind: 'resolve', id: current.id, outcome: HANDLED }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Already Handled</button>{/if}
            <span class="spacer"></span>
            {#if current.sources[0]}<button class="text-btn aux" onclick={() => openPane('evidence', current.sources[0])}>Details</button>{/if}</span>
          </div>
          {#if !answered && parkedNow(current)}<p class="reason">Parked{current.returnAt ? ` until ${stamp(current.returnAt)}` : ' until you bring it back'} · Still unresolved</p>{/if}
          {#if split}{@render directionRow()}{/if}
          {#each reports.filter(r => r.ask === current.id) as r (reportKey(r))}
            <p><button class="text-btn" disabled={busy} onclick={() => viewReport(r)}>Report from {r.title} · {reportStamp(r)}{r.seen ? '' : ' · New'}</button></p>
          {/each}
          {#if pane !== 'overview'}{@render discussion()}{/if}
          </div></div>
          {#if nextAsk}{@const n = nextAsk}{@const ns = subject(n.subject)!}<div class="nx-row"><button class="nx-under" onclick={() => choose(n)}>Next<i class="sq" style={cueProjectStyle(ns.project?.id)}></i><b>{ns.title}</b></button></div>{/if}
          {#if latest && latest.ask !== current.id}{@const previous = asks.find(a => a.id === latest?.ask)}
            {#if previous}<button class="text-btn last-reply" onclick={() => choose(previous)}>{lastAnswer(latest)}</button>{/if}
          {/if}
        </article>
      {:else}<article class="subject"><button class="home-link" onclick={goHome}>‹ Home</button><h1>This subject is unavailable</h1><p>The saved history has not been replaced. Recover source access, then refresh.</p></article>{/if}
      </div>
    {:else}
      <div class="home-scroll" class:filtered={!!choice} inert={pane === 'overview'}><div class="stage"><h1 class="visually-hidden" bind:this={homeHeading} tabindex="-1">Cue</h1>
      {#if choice}
        {@const hidden = fullDeck.filter(a => !ordered.includes(a))}
        <p role="status" class="detail">{choice.name} {choice.mode === 'only' ? `only · ${hidden.length} hidden (${hidden.filter(pressing).length} urgent)` : 'first within each urgency level'} · <button class="text-btn" onclick={() => { choice = null; field?.focus(); }}>Reset Order and Filter</button></p>
      {/if}
      {#if snapshot.unavailable.asks.length}<p role="status">Some asks are unavailable. Check access in Work.</p>{/if}
      {#if workRead && !workError && dirView?.enabled && dirView.workers && !outdated}
        {#key workRead.scope.ownerId}<CueWorkerControls bind:this={workerEditor} read={workRead} receipts={dirView.workers} reload={loadDirections} {openThread} />{/key}
      {:else if workerHold}
        <p role="status">Worker delivery is uncertain. Check Work before trying again to avoid a duplicate.</p>
      {/if}
      {#each notices as d (d.legs[0].operation)}{@const a = asks.find(a => a.id === d.ask)}
        {@const leg = d.legs[0]}
        {#if a}
          <button class="text-btn delivery-notice" onclick={() => reviewDelivery(a, leg.operation)}>
            {legSummary(d)} · {a.question}<br />
            “{leg.text.length > 80 ? leg.text.slice(0, 80) + '…' : leg.text}”
            {#if leg.notice} Sending again could create a duplicate. {/if}
            <u>Review Delivery</u>
          </button>
        {/if}
      {/each}
      {#if look.frame === 'board'}
        <section class="home f-board"><div class="tile b-hero">{@render puckImage()}{@render talk()}{@render status()}{#if open.length}{@render pri()}{/if}</div>
          {#if !open.length && (sync || firstLook)}<div class="tile b-quiet">{@render quiet()}</div>{/if}
          {#each cards as a (a.id)}{@render tc(a)}{/each}
          {#if rows.length}<div class="tile b-asks needs"><h2>{cards.length ? 'Any Time' : 'Needs You'}</h2>{#if extra.length}<p class="also">{extra.length} more for now</p>{/if}<div class="ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if finished.length}<div class="tile b-done since"><h2>Finished Since You Looked</h2>{#each finished as w (reportKey(w))}{@render fr(w)}{/each}</div>{/if}
          {#if done.length}<div class="tile b-done done"><h2>Closed Decisions</h2>{@render doneRows()}</div>{/if}
        </section>
      {:else if look.frame === 'slots'}
        <section class="home f-slots">
          <div class="hero h-greeting"><div class="greet-main"><p class="greet">{greeting}<small>{new Date(now).toLocaleDateString(undefined, { weekday: 'long' })} · {@render pri()}</small></p>{@render status()}</div><div class="greet-side">{@render talk()}{@render puckImage()}</div></div>
          {#if !open.length}<div class="needs">{@render quiet()}</div>{/if}
          {#if open.some(top)}<div class="slot now needs"><h3>Now</h3><div class="items pressing">{#each ordered.filter(top) as a (a.id)}{#if cards.includes(a)}{@render tc(a)}{:else}{@render ar(a)}{/if}{/each}</div></div>{/if}
          {#if open.some(a => !top(a))}<div class="slot"><h3>Any Time</h3><div class="items ask-rows">{#each ordered.filter(a => !top(a)) as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if finished.length}<div class="slot since"><h3>Finished Since You Looked</h3><div class="items">{#each finished as w (reportKey(w))}{@render fr(w)}{/each}</div></div>{/if}
          {#if done.length}<div class="slot done"><h3>Closed Decisions</h3><div class="items">{@render doneRows()}</div></div>{/if}
        </section>
      {:else}
        <section class="home">
          <div class="hero" class:hasWork={open.length > 0 || finished.length > 0 || waitingWork.length > 0}>{@render puckImage()}{@render talk()}{@render status()}</div>
          {#if !open.length}<section class="quiet-home">{@render quiet()}</section>{/if}
          {#if open.length}<section class="hs needs"><h2><span>Needs You</span>{@render pri()}</h2>
            {#if look.pressing === 'spotlight' && cards.length}<div class="spot pressing">{@render tc(cards[0], true)}{#if cards.length > 1}<div class="spot-side">{#each cards.slice(1) as a (a.id)}{@render tc(a)}{/each}</div>{/if}</div>
            {:else if cards.length}<div class="tcards pressing">{#each cards as a (a.id)}{@render tc(a)}{/each}</div>{/if}
            {#if extra.length}<p class="also">{extra.length} more for now</p>{/if}
            {#if rows.length}<div class="asks ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div>{/if}
          </section>{/if}
          {#if finished.length}<section class="hs since"><h2><span>Finished Since You Looked</span></h2>{#each finished as w (reportKey(w))}{@render fr(w)}{/each}</section>{/if}
          {#if done.length}<section class="hs done"><h2><span>Closed Decisions</span></h2>{@render doneRows()}</section>{/if}
        </section>
      {/if}
      {#if !waiting}{@render unassigned()}{/if}
      {#if latest}{@const prior = asks.find(a => a.id === latest?.ask)}
        {#if prior}<button class="text-btn last-reply" onclick={() => choose(prior)}>{lastAnswer(latest)}</button>{/if}
      {/if}
      {#if pane !== 'overview'}{@render discussion()}{/if}
      </div></div>
    {/if}
    <footer class="dock" hidden={Boolean(work)} bind:offsetHeight={dockH}>
      <div class="deck"><button class="work-toggle" aria-label="Work" title="Work (⌘B)" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}><svg viewBox="0 0 24 24" class="pi" aria-hidden="true"><path d={glyph('menu')} /></svg></button><button class="play" aria-expanded={pane === 'overview'} onclick={() => pane === 'overview' ? closePane() : openPane('overview')}>{@render pi('up')}What's in Play</button></div>
      {#if cueCall && !typing}
        {#if selected}{@render askCall()}{:else}<div class="ask-call"><button class="text-btn type-instead" onclick={() => (typing = true)}>Type Instead</button></div>{/if}
      {:else if snapshot && (!selected || (current && subject(current.subject)))}
        <!-- A recording and its setter belong to exactly one ask, even across A → B → A. -->
        {#each [{ id: context, key: binding }] as entry (JSON.stringify([entry.id, entry.key, active, !!work]))}
        {@const id = entry.id}
        {@const onAsk = id !== null}
        {@const value = draft(id)}
        {@const prior = previousDrafts(id)}
        {#if drafts[id ?? 'home']?.unsaved && !sampleOn()}<p class="sync" role="alert">Draft change not saved on this device. <button class="text-btn" onclick={() => edit(id, value, prior)}>Retry Save</button></p>{/if}
        {#if binding && prior.length}<p class="sync">A previous draft needs review. <button class="text-btn" onclick={() => edit(id, [value, prior[0]].filter(Boolean).join('\n\n'), prior.slice(1), true)}>{value ? 'Append Draft' : 'Restore Draft'}</button> <button class="text-btn" onclick={() => edit(id, value, prior.slice(1))}>Discard Previous</button></p>{/if}
        {@const locked = sending || busy || discussing || !value.trim()}
        {@const destination = onAsk && current ? workName(current.sources[0].thread) : ''}
        <Composer bind:this={composer} bind:field
          bind:text={() => value, (v) => { if (active && !work && context === id && entry.key === binding) edit(id, v); }}
          bind:files={() => (onAsk ? [] : homeFiles), (f) => { if (!onAsk) homeFiles = f; }}
          attach={!onAsk} fieldId={onAsk ? 'cue-draft' : 'cue-home'} fieldLabel={onAsk ? dialog ? 'Discuss with Cue' : `Reply about ${subject(current!.subject)?.title}` : 'Reply, ask or direct'}
          placeholder={onAsk ? dialog ? 'Discuss with Cue' : correcting ? 'Correct your direction' : `Reply about ${destination}` : 'Ask Cue a question or type a screen command'}
          suggestion={pane ? '' : suggestion} screenCommand={!!value.trim() && isCommand(value.trim())} label="Run Command · No Send" title="Enter runs a screen command only. Choose Discuss or a named destination for a message."
          disabled={locked} onsubmit={localCommand}
          ontalk={from => talkNow(onAsk, from)}
          onkey={(e) => { if (e.key === 'Escape' && onAsk && correcting) { e.preventDefault(); e.stopPropagation(); correcting = null; } }}
          menu={onAsk && current?.state !== 'resolved' ? askMenu : undefined}>
          {#snippet extra()}
            {#if !onAsk && (homeFiles.length || value.trim())}
              <AgentModelPicker kind="puck" />
              <button type="button" class="text-btn" disabled={discussing} onclick={continueWithPuck}>{store.get('puck:new')?.trim() ? 'Append to Puck draft' : 'Move draft to Puck'}</button>
            {/if}
            {#if onAsk || !homeFiles.length}
              {#if canDiscuss && !isCommand(value.trim())}
                {#if snapshot?.directAgent}<button type="button" class="text-btn" disabled={locked || !binding} onclick={() => discuss('cue')}>Cue · No Tools</button>{/if}
                <button type="button" class="text-btn" disabled={locked || !binding} onclick={() => discuss('puck')}>{snapshot?.directAgent ? 'Puck · Can Act' : 'Discuss with Cue via Puck'}</button>
              {/if}
              {#if onAsk && canDirect && !localOnly(value.trim())}
                <WorkerActions {destination} draft={value} {locked} correcting={!!correcting} review={drafts[id]?.review}
                  ambiguous={!!current && ambiguousAnswer(current, asks, value, reports)}
                  ask={!correcting || correctingQuestion ? () => direct(true) : undefined}
                  answer={(!answered || correcting) && !correctingQuestion ? () => direct() : undefined} />
              {/if}
            {/if}
            {#if value.trim() && !inCall()}<button type="button" class="text-btn" onclick={e => composer?.talk(e.currentTarget)}>Talk</button>{/if}
          {/snippet}
        </Composer>
        {#if value.trim() && !isCommand(value.trim()) && canDiscuss}
          <p class="discussion-risk">{#if visibleReport}Discussing the report from {workName(visibleReport.thread)}.{' '}{/if}{#if FAKE_PREVIEW}Sample replies only. Nothing leaves this preview.{:else}{#if snapshot?.directAgent}Cue and Puck have separate discussion histories.{' '}{/if}Discussion sends no worker message through Cue. Puck can use tools and act outside Cue without asking first.{/if}</p>
        {/if}
        {/each}
        {#snippet askMenu(close: () => void)}
          {#if !answered}
          <button class="citem" onclick={() => { close(); change({ kind: 'park', id: current!.id, until: null }); }}>Park Until You Bring It Back</button>
          <button class="citem" onclick={() => { close(); const t = new Date(now); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); change({ kind: 'park', id: current!.id, until: t.getTime() }); }}>Park Until Tomorrow Morning</button>
          {/if}
          {#if current!.sources[0]}<button class="citem" onclick={() => { close(); openPane('evidence', current!.sources[0]); }}>Open Source Conversation</button>{/if}
        {/snippet}
      {/if}
      {#if cueBar.open}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div class="themebar" role="group" aria-label="Theme" onkeydown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); stepTheme(e.key === 'ArrowLeft' ? -1 : 1); } }}>
        <div class="tb-seg" role="radiogroup" aria-label="Appearance">{#each [['auto', 'Auto', 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4'], ['light', 'Light', 'M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41'], ['dark', 'Dark', 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z']] as [v, label, d]}<label title={label}><input type="radio" name="cue-appearance" value={v} aria-label={label} checked={cueTheme.appearance === v} onchange={() => setCueTheme(cueTheme.id, v)} /><svg class="tb-i" viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg></label>{/each}</div>
        <button type="button" class="tb-step" aria-label="Previous theme" onclick={() => stepTheme(-1)}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" /></svg></button>
        <div class="tb-strip" role="radiogroup" aria-label="Theme" bind:this={strip}>{#each Object.entries(CUE_THEMES) as [id, t]}<label><input type="radio" name="cue-theme" value={id} checked={cueTheme.id === id} onchange={() => setCueTheme(id)} />{t.name}</label>{/each}</div>
        <button type="button" class="tb-step next" aria-label="Next theme" onclick={() => stepTheme(1)}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5" /></svg></button>
        <button type="button" class="tb-done" aria-label="Done" title="Done" onclick={closeBar}><svg class="tb-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></button>
      </div>{/if}
    </footer>
  </div>
  {#if toast}<div class="toast" role="status">{toast}</div>{/if}
  <!-- What's in Play covers Cue's content area from the top (the prototype's #over); the rail stays beside it, and the dock
       and its input stay live above it for comments. -->
  {#if pane}<aside bind:this={side} class="side" class:over={pane === 'overview'} class:wide={wide && pane === 'evidence' && !narrow} style={pane === 'evidence' && current ? cueProjectStyle(subject(current.subject)?.project?.id) : undefined} aria-label={pane === 'overview' ? "What's in Play" : 'Details'} tabindex="-1">
    {#if pane === 'overview'}<div class="overview">
      <!-- The prototype's map: Current Priorities, then one column per project, bands by what is yours, running, completed and parked. -->
      <div class="sheet-head"><h2>What's in Play</h2><span class="spacer"></span><button class="sh-x" aria-label="Close" title="Close" onclick={closePane}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg></button></div>
      {#if waiting}
        <section class="waiting-results" aria-label="Open decisions">
          <p class="band" role="status">{waiting === 'others' ? 'Other open decisions' : 'Open decisions'} · {waitingRows.length} across all projects in Cue</p>
          {#if choice}<p class="detail">Home and Next still use {choice.name} {choice.mode === 'only' ? 'only' : 'first'}.</p>{/if}
          {#if workError}<p role="status">Work status is unavailable: {workError}</p>{:else if !workRead}<p>Checking work status…</p>{/if}
          {#if sync?.ok === false || snapshot?.historyGaps || snapshot?.modelNotice || sync?.waiting || !sync || reading}
            <p role="status">Cue hasn’t checked all recent work. More questions may be waiting.</p>
          {/if}
          {#if outdated || snapshot?.unavailable.asks.length}<p>Some decisions may be missing. Check access in Work.</p>{/if}
          {#each waitingRows as a (a.id)}
            {@const s = subject(a.subject)!}
            <button class="orow" style={cueProjectStyle(s.project?.id)} onclick={() => choose(a)}>
              <em>{s.project?.name ?? noProject} · {s.title}</em>
              <b>{waitingHeadline(a)}</b>
              {#if !a.pending && !stale(a) && waitText(a)}<small>{waitText(a)}</small>{/if}
            </button>
          {:else}<p>No {waiting === 'others' ? 'other ' : ''}open decisions in Cue.</p>{/each}
          {@render unassigned()}
          <button class="text-btn" onclick={async () => { clearMove(); await tick(); field?.focus({ preventScroll: true }); }}>Clear Results</button>
        </section>
      {/if}
      {@render discussion()}
      <div hidden={!!waiting}>
      <section class="matters"><h2 class="band">Current Priorities</h2>
        <CuePriorities bind:this={priorityEditor} {priorities} {columns} {change} {busy} {now} editable={!!snapshot && !pretending()}
          assistance={snapshot?.assistance?.priority && !pretending() ? { generation: snapshot.generation, revision: snapshot.record.revision } : undefined} />
      </section>
      {#if workRead && !workError}{#key workRead.scope.ownerId}<CueScope read={workRead} />{/key}{/if}
      <!-- Stacked, each band wraps its projects in named groups. -->
      <div class="cols" class:stack={stacked} style="--cols:{columns.length}" bind:clientWidth={colsW}>
        <!-- Stacked, the projects' columns wrap down the page, so every project stays listed here and each name jumps to its first group. -->
        {#if stacked}<nav class="legend" aria-label="Projects">{#each columns as c (c.key)}<button class="lg mk" style={cueProjectStyle(c.id)} onclick={() => side?.querySelector(`.cell[data-key="${CSS.escape(c.key)}"]:has(.orow)`)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>{c.name}</button>{/each}</nav>{/if}
        {#each columns as c (c.key)}<h3 style={cueProjectStyle(c.id)}><span class="mk">{c.name}</span></h3>{/each}
        {#snippet orow(a: CueAsk)}{@const st = subject(a.subject)}{@const rank = open.indexOf(a)}
          <button class="orow overview-row" data-ask={a.id} style={cueProjectStyle(st?.project?.id)} onclick={() => choose(a)}>
            {#if a.id === selected}<em>On now</em>{/if}
            <b>{rank >= 0 ? `${rank + 1}. ` : ''}{st?.title ?? 'Unavailable Subject'}</b>
            {#if rank >= 0}<small>{headline(a)}</small>{/if}
            <small class="detail">{a.state === 'resolved' ? outcomeText(a) : parkedNow(a) ? `Parked${a.returnAt ? ` until ${stamp(a.returnAt)}` : ''} · Unresolved` : a.blocking ? a.blocking : waitText(a)}</small>
          </button>
        {/snippet}
        {#if open.length}<h4 class="band">Needs You</h4>{#each columns as c (c.key)}<div class="cell" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each open.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if workRead?.work.length}<h4 class="band">In Progress</h4>{#each columns as c (c.key)}<div class="cell run" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each workRead.work.filter(row => workColumn(row) === c.key) as row (row.id)}
          {@const status = workStatus(row)}
          <div class="orow work-row" style={cueProjectStyle(c.id)}>
            <em class:failed={row.state === 'error'}>{status.label}</em><b>{row.title}</b>{#if status.detail}<small>{status.detail}</small>{/if}
            {#if row.state === 'error'}
              <button class="text-btn" onclick={() => openThread(row.id, row.kind === 'space')}>Open in Work</button>
            {:else if row.asking}
              {@const matches = matchingAsks(row)}
              {#if !matches.length}<small>Cue couldn’t confirm who should answer.</small>{/if}
              {#if matches.length === 1 && matches[0].state === 'open'}
                <button class="text-btn" onclick={() => choose(matches[0])}>Open Ask</button>
              {:else}
                <button class="text-btn" onclick={() => openThread(row.id, row.kind === 'space')}>Open in Work</button>
              {/if}
            {/if}
          </div>
        {/each}</div>{/each}{/if}
        {#if done.length}<h4 class="band">Closed Decisions</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each done.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if dirView?.directions.length}<h4 class="band">Earlier Directions</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each [...dirView.directions].reverse().filter(d => { const a = asks.find(a => a.id === d.ask); return a && column(a) === c.key; }) as d (d.id)}{@const a = asks.find(a => a.id === d.ask)!}<button class="orow direction-row" style={cueProjectStyle(subject(a.subject)?.project?.id)} onclick={() => choose(a)}><b>{subject(a.subject)?.title ?? 'Unavailable Subject'}</b><small class="detail">“{d.text}” · {legSummary(d)}</small></button>{/each}</div>{/each}{/if}
        {#if asks.some(parkedNow)}<h4 class="band">Parked</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each asks.filter(parkedNow).filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
      </div>
      {#if reports.some(r => r.seen)}
        <details class="saved-reports">
          <summary>Earlier Reports</summary>
          {#each reports.filter(r => r.seen).reverse().sort((a,b) => b.at - a.at) as r (reportKey(r))}
            {@render fr(r)}
          {/each}
        </details>
      {/if}
      {#if workError}<p role="status" class="cov">Work status is unavailable: {workError}. Saved asks remain separate.</p>{/if}
      {#if workRead}<p class="cov detail">In Progress comes from Amp: {workRead.coverage.loaded} {workRead.coverage.loaded === 1 ? 'conversation' : 'conversations'} loaded · Limit {workRead.coverage.limit} · Partial account view · Observed {new Date(workRead.observedAt).toLocaleTimeString()} · <button class="text-btn" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}>Browse in Work</button></p>{/if}
      {#if snapshot?.unavailable.subjects.length}<p role="status" class="cov">{snapshot.unavailable.subjects.length} saved subjects are unavailable under current source access. Their private history remains stored.</p>{/if}
      </div>
    </div>
    {:else}{@const es = showReport && shownReport ? workOf(shownReport.thread) : current ? subject(current.subject) : null}<header class="sheet-head" style={cueProjectStyle(es?.project?.id)}>{#if narrow}<button class="sh-back" onclick={closePane}>‹ Back to {current ? subject(current.subject)?.title : 'Home'}</button>{/if}<span class="spacer"></span>{#if !narrow}<button class="text-btn sh-wide" aria-pressed={wide} onclick={() => wide = !wide}>{wide ? 'Collapse' : 'Expand'}</button>{/if}<button class="sh-x" aria-label={narrow ? 'Close Details' : 'Close'} onclick={closePane}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg></button></header>
      <!-- Details is the conversation the ask came from, its message marked (decided 2026-12-09: a summary tab repeated the
           card). One line above it says what the card does not: which work asked, what started that work, and when. -->
      <p class="crumb" style={cueProjectStyle(es?.project?.id)}><span class="mk">{es?.project?.name ?? noProject}</span>{es?.title ?? ''}</p><h2>Details</h2>
      {#if current?.sources[0] && evidence && !showReport}{@const src = current.sources[0]}{@const by = workRead?.work.find(x => x.id === src.thread)?.startedBy}{@const starter = by ? workRead?.work.find(x => x.id === by) : null}{@const space = by ? (starter?.title ?? titles[by] ?? null) : null}
        <!-- The line names the work that asked, even after a thread link in the transcript opened another chat here. -->
        <p class="asked">Asked by <b>{titles[src.thread] ?? workName(src.thread)}</b>{#if space}{' · '}started from {space}{/if}{' · '}{stamp(current.openedAt)}</p>
        <p class="asked-links">{#if evidence.thread !== src.thread}<button class="text-btn" onclick={() => openPane('evidence', src)}>‹ Back to the ask's chat</button>{:else}<button class="text-btn" onclick={() => openWork(src)}>Open the whole chat</button>{/if}{#if by && space}<button class="text-btn" onclick={() => window.dispatchEvent(new CustomEvent('cue-open', { detail: { id: by, space: starter?.kind === 'space' } }))}>Open {space}</button>{/if}</p>
        {#if current.pending || stale(current)}<p class="ev-changed" role="status">The work reported something new. Answers are on hold until you review it.{#if current.pending?.sources[0] && reportKey(current.pending.sources[0]) !== reportKey(evidence)} <button class="text-btn" onclick={() => openPane('evidence', current.pending!.sources[0])}>Show the new message</button>{/if}</p>{/if}
      {/if}{/if}
    {#if pane === 'evidence' && evidence}
      {@const source = evidence}
      {@const body = shownReport?.text ?? (current && reportKey(current.sources[0]) === reportKey(source) ? current.show : null)}
      {#if body}
        {@const related = shownReport?.ask && asks.find(a => a.id === shownReport?.ask)}
        <div class="asked-links">
          {#if related && related.id !== selected}<button class="text-btn" onclick={() => choose(related)}>Open Related Decision</button>{/if}
          {#if showReport}<button class="text-btn" onclick={() => openPane('evidence', source)}>Source conversation</button>
          {:else}<button class="text-btn" disabled={busy} onclick={() => shownReport ? viewReport(shownReport) : openPane('evidence', source, false, true)}>View Report</button>{/if}
        </div>
      {/if}
      {#if showReport && body}
        <div class="evidence-view report">
          {#if shownReport}<p class="detail">{workName(shownReport.thread)} · {reportStamp(shownReport)}</p>{/if}
          <DecisionEvidence text={body} message={source.message} revision={source.hash} {move} onmanual={() => commandId++}
            assistance={snapshot?.assistance?.evidence && shownReport && !earlier.has(reportKey(source)) && !pretending()
              ? { generation: snapshot.generation, revision: snapshot.record.revision, source: { thread: source.thread, message: source.message, hash: source.hash } } : undefined} />
        </div>
      {:else if showReport}
        <p role="status">This report is no longer available.</p>
      {/if}
    {/if}
    <!-- Keep the user's transcript mounted at their scroll position under a temporary report. -->
    {#if chat}
      <div class="evidence-view" hidden={pane !== 'evidence' || showReport}>{#key reportKey(chat)}{#await views.chat() then { default: ChatView }}<ChatView id={chat.thread} readOnly sourceMessage={chat.message || undefined} active={active && pane === 'evidence' && !showReport} onopenthread={(thread, _title, message) => openPane('evidence', { thread, message: message ?? '', hash: '' })} />{:catch}{@render unopened()}{/await}{/key}</div>
    {/if}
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
  /* The prototype's sheet is a block box whose margins collapse; this flex column does not, so the head keeps none. */
  .side .sheet-head { margin-bottom:0; align-items:center; }
  .side.wide { width:min(62vw, 1000px); }
  .sh-wide { margin-right:8px; font-size:13px; color:var(--mute); }
  .sh-wide:hover { color:var(--ink); }
  .shown { position:relative; margin:20px 0 0; max-height:420px; overflow:auto; font-size:14px; }
  .shown :global(img) { max-width:100%; height:auto; }
  .shown :global(pre) { margin:0; }
  .shown .copy { position:absolute; top:6px; right:8px; font-size:12px; }
  /* The source line already names the conversation; the transcript's own title would repeat it. */
  .evidence-view :global(.chat > header) { display:none; }
  @media (max-width:650px) { .side:not(.over) { padding:18px 16px 0; } }
  .evidence-view :global(.chat .transcript) { padding-inline:0; }
  .side > h2 { margin:10px 0 2px; font:500 20px/1.5 var(--cue-display); letter-spacing:-.01em; }
  @keyframes sheet-in { from { transform:translateX(20px); } }
  .evidence-view,.work-view { flex:1; min-height:0; }
  .report { overflow:auto; padding:8px; }
  .discussion, .last-reply { margin-top:20px; overflow-wrap:anywhere; }
  .text-btn.delivery-notice { display:block; margin-bottom:12px; white-space:normal; text-align:left; overflow-wrap:anywhere; }
  .delivery-notice u { white-space:nowrap; }
  .waits { margin-top: var(--sp-4); }
  .waits .detail { margin-bottom: var(--sp-2); }
  .text-btn.last-reply { white-space:pre-wrap; text-align:left; max-width:100%; max-height:6em; overflow:auto; }
  .discussion .detail { margin:12px 0 4px; }
  .words { white-space:pre-wrap; margin:0; }
  .choice-effect { margin:18px 0 0; color:var(--muted); font-size:var(--text-s); overflow-wrap:anywhere; }
  .choice-effect + .chips.actions { margin-top:8px; }
  @media (prefers-reduced-motion: reduce) { .side { animation:none; } }
  /* An ask's summary is lines, one idea each (the recommendation, then one line per option): one block each. */
  .summary > p { margin: 0; }
  .summary > * + * { margin-top: 8px; }
  .summary { container-type: inline-size; }
  .dialog-evidence { white-space:pre-wrap; overflow-wrap:anywhere; }
  .rec .by { color: var(--mute); }
  .summary b { color: var(--ink); font-weight: 600; }
  .actions .rest { flex: 1 1 auto; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .asked { margin: 4px 0 8px; font-size: 13px; color: var(--mute); }
  .asked b { color: var(--ink); font-weight: 500; }
  .asked-links { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0 0 10px; font-size: 13px; }
  .asked-links .text-btn { padding: 0; color: var(--ink); text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 40%, transparent); text-underline-offset: 3px; }
  .asked-links .text-btn:hover { text-decoration-color: currentColor; }
  .rec .nm { color: var(--ink); }
  /* Options: a label column and one short line each, so they scan as a list and read as one line aloud. */
  /* The choices get the most room: the eye goes from the question straight to them; the recommendation and note sit close. */
  .summary > .opts { margin: 20px 0; }
  .opts { display: grid; grid-template-columns: minmax(0, max-content) 1fr; gap: 12px 16px; }
  .opts:first-child { margin-top: 0; }
  .opts:last-child { margin-bottom: 0; }
  .note { color: var(--mute); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .opts dt { color: var(--ink); max-width: 14em; }
  .opts dt small { display: block; font-size: 12px; color: var(--mute); }
  .opts dd { margin: 0; }
  @container (max-width: 480px) { .opts { grid-template-columns: 1fr; gap: 0 } .opts dd { margin-bottom: 8px } }
  .ev-changed { margin:12px 0 0; padding:8px 12px; border-left:3px solid var(--alert); background:color-mix(in srgb,var(--alert) 8%,transparent); }
  .work-view { display:flex; flex-direction:column; }
  .work-heading { display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between; align-items:center; padding:12px 20px; font-size:12px; overflow-wrap:anywhere; }
  .error { margin:12px 24px; padding:12px; border:1px solid var(--rule-strong); }
  :global([data-cue-panel='rule']) .side { border-color:var(--fg); }
  :global([data-cue-panel='page']) .side { border-color:var(--fg); background:var(--bg); }
  :global([data-cue-panel='serif']) .side:not(.over) h2 { font-style:italic; font-weight:400; }
  .visually-hidden { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
  .cue { position:relative; }
  .side.over:focus { outline:none; }
  .side.over { position:absolute; inset:0; z-index:3; width:auto; min-width:0; padding:0; border:0; background:var(--bg); animation:over-in .24s ease-out; }
  /* The list scrolls only above the deck, so no row sits under the What's in Play button or the composer. */
  .side.over .overview { flex:1; min-height:0; overflow:auto; margin-bottom:calc(var(--dock-h) - 36px); padding:22px 36px 28px; mask-image:linear-gradient(var(--fg) calc(100% - 28px),transparent); }
  .side.over .overview > * { max-width:1240px; margin-inline:auto; }
  .waiting-results { overflow-wrap:anywhere; }
  .waiting-results .text-btn { margin-top:12px; }
  @keyframes over-in { from { opacity:0; transform:translateY(-14px); } }
  @media (prefers-reduced-motion:reduce) { .side.over { animation:none; } }
  @media(max-width:850px) { .side.over .overview { padding:16px 16px 28px; } }
  /* The prototype's surface: the page scrolls under a dock that keeps the reply box at the bottom. */
  .primary { position:relative; }
  /* 52px above the stage is the prototype's space for its project flag (#main padding-top). */
  .home-scroll,.subject-scroll { flex:1; min-height:0; overflow:auto; padding:clamp(12px, 5vh, 52px) 20px 0; margin-bottom:calc(var(--dock-h) - 32px); scroll-padding-bottom:16px; }
  .stage,.subject { max-width:var(--measure); margin:0 auto; padding-bottom:20px; overflow-wrap:anywhere; }
  .saved-reports { margin-top:16px; }
  .saved-reports summary { cursor:pointer; }
  @media (max-height:850px) {
    .home .hero.hasWork :global(.puck) { max-height:10vh; }
  }
  .h-greeting .greet { margin:0; }
  .greet-side { display:flex; align-items:center; gap:14px; }
  .hold { margin:16px 0 0; }
  .error { position:relative; z-index:5; }
  .dock { position:absolute; left:0; right:0; bottom:0; z-index:4; padding:44px 20px 14px; background:linear-gradient(transparent,color-mix(in srgb,var(--bg) 80%,transparent) 45%,var(--bg) 78%); pointer-events:none; }
  .dock[hidden] { display:none; }
  .dock > :global(*) { pointer-events:auto; max-width:var(--measure); margin-inline:auto; }
  .discussion-risk { margin-block:6px 0; font-size:var(--small, 13px); color:var(--mute); }
  .deck { display:flex; justify-content:center; align-items:center; gap:6px; margin-bottom:8px; font-size:13px; color:var(--mute); }
  /* The theme bar stays neutral whatever theme it shows, so it reads as a tool laid over the page. */
  .themebar { display:flex; align-items:center; gap:4px; max-width:560px; margin-top:18px; padding:4px; border-radius:10px; background:var(--tb-bg); color:var(--tb-ink); font:13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif; letter-spacing:0; text-transform:none; box-shadow:0 8px 24px color-mix(in srgb,var(--cue-shade) 20%,transparent); animation:tb-in .18s ease-out; }
  @keyframes tb-in { from { opacity:0; transform:translateY(6px); } }
  .themebar input { position:absolute; opacity:0; pointer-events:none; }
  .tb-seg { display:flex; flex:none; padding:2px; border-radius:8px; background:var(--tb-fill); }
  .tb-seg label,.tb-strip label { position:relative; display:flex; align-items:center; height:28px; padding:0 10px; border-radius:6px; cursor:pointer; white-space:nowrap; color:var(--tb-mute); }
  .tb-seg label:has(input:checked),.tb-strip label:has(input:checked) { background:var(--tb-on); color:var(--tb-onInk); }
  .tb-strip { position:relative; flex:1; min-width:0; display:flex; gap:2px; overflow-x:auto; scroll-snap-type:x mandatory; scrollbar-width:none; mask-image:linear-gradient(90deg,transparent,var(--tb-ink) 14px,var(--tb-ink) calc(100% - 14px),transparent); padding-inline:8px; scroll-padding-inline:8px; }
  .tb-strip label { scroll-snap-align:center; }
  .tb-step :global(svg) { stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .tb-step:hover { background:var(--tb-fill); }
  .themebar label:has(input:focus-visible),.themebar button:focus-visible { outline:2px solid var(--tb-ink); outline-offset:-2px; }
  .themebar button { flex:none; height:30px; padding:0; border:0; border-radius:8px; background:none; color:var(--tb-mute); font:inherit; }
  .themebar button:hover:not(:disabled),.tb-seg label:hover,.tb-strip label:hover { color:var(--tb-ink); }
  .tb-step { display:grid; place-items:center; width:28px; }
  /* Appearance and Done are icons (monitor for Auto, sun, moon, check); only the theme names are words. */
  .tb-i { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .tb-i path { vector-effect:non-scaling-stroke; }
  .tb-seg label { padding:0 8px; }
  .themebar .tb-done { display:grid; place-items:center; width:36px; background:var(--tb-fill); color:var(--tb-ink); }
  @media (max-width:640px) { .themebar { flex-wrap:wrap; } .tb-done { order:1; margin-left:auto; } .tb-step { display:none; } .tb-strip { order:2; flex-basis:100%; } }
  @media (max-width:850px) { .cue.split .side { width:100%; min-width:0; } .cue.split .primary { display:none; } .home-scroll,.subject-scroll { padding-inline:14px; } .dock { padding:44px 14px 12px; } }
  @media (max-width:540px) {
    .home-scroll,.subject-scroll { padding-top:12px; }
    .filtered .home .hero :global(img.puck) { display:none; }
    .filtered .home .hero { gap:6px; }
    .filtered .home .hero .talk-big { height:44px; font-size:16px; }
    .home .hero :global(img.puck) { max-height:86px; }
    .subject .thing .hd,.subject .thing .bd { padding:14px; }
    .subject .hd h1 { font-size:21px; }
    .subject .hd .where { margin-bottom:8px; }
  }
  .home-call { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .hc-state { height: 24px; line-height: 24px; color: var(--muted); font-size: 17px; white-space: nowrap; }
  .hc-row { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .hc-round { width: 44px; height: 44px; padding: 0; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
  .hc-round[aria-pressed='true'] { background: var(--accent-fill); color: var(--on-accent); }
  .hc-pill { height: 44px; padding: 0 18px; border-radius: 22px; display: inline-flex; align-items: center; gap: 8px; }
  .hc-deck { display: flex; justify-content: center; gap: 6px; height: 8px; }
  .hc-deck i { width: 6px; height: 6px; margin-top: 1px; border-radius: 3px; background: var(--rule-strong); opacity: .5; }
  .hc-deck i.on { width: 8px; height: 8px; margin-top: 0; border-radius: 4px; background: var(--project); opacity: 1; }
  .ask-call { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .dock-puck { display: block; height: 76px; }
  .dock-puck :global(.live-puck), .dock-puck :global(.live-puck-body) { height: 100%; width: fit-content; }
  .dock-puck :global(img.puck) { height: 100%; width: auto; display: block; }
  .type-instead { font-size: 13px; }
  .hc-end { background: var(--danger-fill); color: var(--on-fill); border-color: transparent; }
  .hc-end:hover { background: var(--danger-fill-hover); }
</style>
