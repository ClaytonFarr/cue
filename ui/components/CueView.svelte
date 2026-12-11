<script lang="ts">
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import { onDestroy, onMount, tick } from 'svelte';
  import { api, store, FAKE_PREVIEW, BROWSER_SPEECH, INSTALL_COMMAND } from '../lib/api.ts';
  import { call, callStatus, dock, endCall, flyFrom, inCall, prewarmVoice, setFocusHost, startCall, toggleMute } from '../lib/voice.svelte.ts';
  import { talkDeck, talkOpening } from '../lib/talk-opening.ts';
  import { CUE_THEMES, cueTheme, cueBar, setCueBar, setCueTheme, cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { CUE_GLYPHS } from '../lib/cue-themes.ts';
  import { puck, loadPuck } from '../lib/puck.svelte.ts';
  import type { CueChange, CueAsk, CueSource } from '../../server/cue-store.ts';
  import type { CueService } from '../../server/cue-service.ts';
  import type { CoordinatorRead } from '../lib/coordinator.ts';
  import { views } from '../lib/views.ts';
  import CueDirections, { type CueSplit } from './CueDirections.svelte';
  import type { CueDirectionView } from '../../server/cue-direction.ts';
  import Icon from './Icon.svelte';
  import { markdown } from '../lib/markdown.ts';
  import AgentModelPicker from './AgentModelPicker.svelte';
  import Composer, { voiceDraftFiles } from './Composer.svelte';
  import type { Attachment } from '../lib/files.ts';
  import LivePuck from './LivePuck.svelte';
  import { cueCheckEvery } from '../lib/cue-check.ts';
  import { sampleOn } from '../lib/sample-data.ts';

  let { active = true, version = 0, workOpen = false, projectNames = {}, titles = {}, onwork, onpuck }: { active?: boolean; version?: number; workOpen?: boolean; projectNames?: Record<string, string>; titles?: Record<string, string>; onwork: (keyboard: boolean) => void; onpuck: () => void } = $props();
  type Snapshot = Awaited<ReturnType<CueService['read']>>;
  let snapshot = $state<Snapshot | null>(null);
  let workRead = $state<CoordinatorRead | null>(null);
  let workError = $state('');
  let error = $state('');
  /** The saved record can't open because part of the install is missing: rerunning the install fixes it, not Try Again. */
  let notInstalled = $state(false);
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
  let homeFiles = $state<Attachment[]>([]);
  let composer = $state<ReturnType<typeof Composer>>();
  $effect(() => store.set('compose:cue:home', homeDraft));
  loadPuck();
  function continueWithPuck() {
    const text = homeDraft.trim();
    if (!text) return;
    if (suggestion && text === suggestion && !homeFiles.length) { homeDraft = ''; void choose(ordered[0]); return; }
    const before = store.get('puck:new')?.trim();
    store.set('puck:new', before ? `${before}\n\n${text}` : text);
    // Puck's own composer picks up files left for a new Puck conversation (Composer, voiceDraftFiles).
    if (homeFiles.length) voiceDraftFiles.set('puck:', [...(voiceDraftFiles.get('puck:') ?? []), ...homeFiles]);
    homeDraft = '';
    homeFiles = [];
    onpuck();
  }
  // The prototype's glyphs, with the current theme's replacements.
  const glyph = (n: string) => CUE_THEMES[cueTheme.id].glyphs?.[n] ?? CUE_GLYPHS[n];
  // Controls shown for parity whose function comes later say so, as the prototype's toast does.
  let toast = $state(''); let toastTimer = 0;
  function say(text: string) { toast = text; clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (toast = ''), 7000); }
  // Voice is the shared composer's (docs/voice-input-design.md): its mic, and Talk, which calls Puck from Home.
  async function talkNow(onAsk: boolean, from?: HTMLElement | null) {
    if (onAsk) return say('Talking about one ask comes with direction. Talk on Home calls Puck.');
    if (FAKE_PREVIEW) return say('Voice is off in this preview. In the app, Talk starts a call with Puck.');
    // The call shows in the floating call bar, which opens its Puck conversation; Cue stays where it is.
    // Puck opens with what is on deck, in Home's order (Clayton, 2026-12-09); Cue writes it, so it comes at once.
    const working = (workRead?.work ?? []).filter(w => w.kind === 'chat' && w.model !== 'puck' && !w.archived && w.state && !['idle', 'error'].includes(w.state)).length;
    // Before Home has read the asks it cannot say what is on deck: that call opens as any other.
    const deck = ordered.map(a => ({ project: subject(a.subject)?.project?.name ?? null, title: subject(a.subject)?.title ?? '', question: a.question }));
    const opening = snapshot ? talkOpening(deck, working) : undefined;
    await requestVoice('talk', () => startCall({ kind: 'puck', thread: null, title: 'Puck', opening, deck: snapshot ? talkDeck(deck) || undefined : undefined,
      asks: snapshot ? ordered.slice(0, 10).map(a => ({ id: a.id, project: subject(a.subject)?.project ?? null, title: subject(a.subject)?.title ?? '', question: a.question, show: a.show })) : undefined }), from);
  }
  // A minimized Puck call lives in Cue itself (Clayton, 2026-12-09): on Home under Home's Puck, where Talk was; on an
  // ask in place of the composer, with Puck. The corner bar is for other pages, and for Cue while a pane covers it.
  const puckCall = $derived(inCall() && call.target?.kind === 'puck');
  const cueCall = $derived(active && !pane && Boolean(snapshot) && puckCall);
  const homeCall = $derived(cueCall && !selected);
  const deck = $derived(call.target?.asks ?? []);
  let typing = $state(false); // Type Instead: the composer comes back for this call
  $effect(() => { if (!inCall()) typing = false; });
  // After Type Instead on an ask the composer has no call controls, so the corner bar comes back.
  $effect(() => { dock.home = cueCall && !(selected && typing); });
  onDestroy(() => { dock.home = false; setFocusHost(null); });
  // One state (Clayton, 2026-12-09: the header showed a feature while he was back on Home): in Cue the call is on the
  // page he is on, Home or an ask, and the talk moves it by opening that ask, as if he clicked it.
  const askInfo = (a: CueAsk) => ({ id: a.id, project: subject(a.subject)?.project ?? null, title: subject(a.subject)?.title ?? '', question: a.question, show: a.show });
  $effect(() => { if (active && puckCall) call.onAsk = current ? askInfo(current) : null; });
  let pendingAsk = $state<string | null>(null);
  $effect(() => { const a = snapshot && pendingAsk ? asks.find(x => x.id === pendingAsk) : undefined; if (snapshot) pendingAsk = null; if (a && active && inCall()) void choose(a); });
  $effect(() => {
    if (!active) return void setFocusHost(null);
    // Not while a pane is open or a reply is being written: the talk then leaves the page, and the header, as they are.
    setFocusHost((ask) => {
      // Before Home has read its asks, the move waits for them.
      if (!snapshot) return void (pendingAsk = ask.id ?? null);
      const a = ask.id ? asks.find(x => x.id === ask.id) : undefined;
      if (!a || pane || (selected && drafts[selected]?.trim()) || (typing && (homeDraft.trim() || document.activeElement === field)) || a.id === selected) return;
      void choose(a);
    });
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
  const open = $derived(asks.filter(a => a.state === 'open' || (a.state === 'parked' && a.returnAt !== null && a.returnAt <= now)));
  const pressing = (a: CueAsk) => Boolean(a.blocking || (a.dueAt !== null && a.dueAt <= now + 3 * 86400000));
  const priorityText = $derived(snapshot?.record.priorities.filter(p => p.retiredAt === null && (p.expiresAt === null || p.expiresAt > now)).at(-1)?.text ?? '');
  // Ranking (decided 2026-12-08), with no model: work he favours (a project his current priority names, earlier names
  // first, or work he pinned in Amp), then a due date within 3 days, soonest first, then blocking work, longest waiting
  // first, then the rest, newest first. A new ask takes its place by the same rule; the open subject never changes.
  const favour = (a: CueAsk) => {
    const name = subject(a.subject)?.project?.name;
    const at = name ? priorityText.search(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')) : -1;
    if (at >= 0) return at;
    return workRead?.work.some(w => w.id === a.sources[0]?.thread && w.pinned) ? priorityText.length : -1;
  };
  const tier = (a: CueAsk) => favour(a) >= 0 ? 0 : a.dueAt !== null && a.dueAt <= now + 3 * 86400000 ? 1 : a.blocking ? 2 : 3;
  const rank = (a: CueAsk, b: CueAsk) => tier(a) - tier(b)
    || (tier(a) === 0 ? favour(a) - favour(b) : tier(a) === 1 ? a.dueAt! - b.dueAt! : tier(a) === 2 ? a.openedAt - b.openedAt : b.openedAt - a.openedAt)
    || a.id.localeCompare(b.id);
  const top = (a: CueAsk) => tier(a) < 3;
  const ordered = $derived([...open].sort(rank));
  const cards = $derived(ordered.filter(top).slice(0, 3));
  const rows = $derived(ordered.filter(a => !cards.some(c => c.id === a.id)));
  const done = $derived(asks.filter(a => a.state === 'resolved'));
  // New: an ask that arrived since Cue first showed Home on this computer, in the last day, that he has not opened.
  let opened = $state<string[]>((() => { try { const v = JSON.parse(store.get('cue:opened') ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })());
  // Sample Data keeps no visits, so it shows one 3 hours ago: its newest asks carry the mark until opened.
  const newSince = sampleOn() ? Date.now() - 3 * 3600000 : Number(store.get('cue:new-since')) || (store.set('cue:new-since', String(Date.now())), Date.now());
  const fresh = (a: CueAsk) => a.openedAt > newSince && a.openedAt > now - 86400000 && !opened.includes(a.id);
  const markOpened = (id: string) => { if (opened.includes(id)) return; opened = [...opened, id].slice(-300); store.set('cue:opened', JSON.stringify(opened)); };
  // Finished since you looked (decided 2026-12-08), with no model: his work that finished in the last day, that he has
  // not opened since (Amp's unread), that asks nothing (no flag, no open ask) and that no other thread started (it
  // reports there). A line leaves when he opens the work or after a day.
  const asked = $derived(new Set(asks.filter(a => a.state !== 'resolved').map(a => a.sources[0]?.thread)));
  const finished = $derived((workRead?.work ?? []).filter(w => w.kind === 'chat' && w.model !== 'puck' && !w.archived && w.unread === true
    && w.state === 'idle' && !w.asking && !w.startedBy && !asked.has(w.id) && w.finishedAt && Date.parse(w.finishedAt) > now - 86400000)
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!)));
  const openThread = (id: string) => window.dispatchEvent(new CustomEvent('cue-open', { detail: { id } }));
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
  async function goHome() { selected = null; work = null; split = null; correcting = null; await tick(); homeHeading?.focus({ preventScroll: true }); }
  async function refresh() {
    try {
      const next = await api<Snapshot>('cue');
      if (snapshot && next.generation !== snapshot.generation) { error = 'This page is out of date. Reload to see the latest; this draft has not been sent.'; return; }
      if (!snapshot || next.record.revision >= snapshot.record.revision) snapshot = next;
      void loadDirections();
      error = '';
    }
    catch (e: any) { error = failure(e); notInstalled = e?.code === 'CUE_NOT_INSTALLED'; }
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
    const a = asks.find(a => a.state !== 'resolved' && a.sources[0]?.thread === thread) ?? asks.filter(a => a.sources[0]?.thread === thread).at(-1);
    const s = a ? subject(a.subject) : null;
    return { title: s?.title || titles[thread] || 'This work', project: s?.project ?? null };
  };
  const workName = (thread: string) => workOf(thread).title;
  const legSummary = (d: CueDirectionView) => {
    const n = (s: string) => d.legs.filter(l => l.state === s).length, all = d.legs.length;
    if (n('received') === all) return all === 1 ? 'Received' : 'All received';
    return [n('received') && `${n('received')} received`, n('unconfirmed') && `${n('unconfirmed')} not confirmed`, (n('reserved') + n('dispatching')) && `${n('reserved') + n('dispatching')} sending or waiting`, n('cancelled') && `${n('cancelled')} not sent`].filter(Boolean).join(' · ');
  };
  /**
   * The options a question names, such as "D, A or C?", "Light or dark?" or "Next round: small agencies or solo
   * freelancers?": 2 to 4 short options joined by "or", else none. Without a lead-in ("Next round: ") each option is at
   * most two words, so a sentence such as "Ship it now or later?" is not split into answers; an option that reads as a
   * clause ("should I merge") means the question is not a list.
   */
  const choices = (q: string) => {
    const m = q.trim().match(/^(?:([^:?]*):\s+)?([^:?]+)\?$/);
    if (!m || !/\sor\s/.test(m[2])) return [];
    const parts = [...new Map(m[2].split(/\s*,\s*(?:or\s+)?|\s+or\s+/).map(p => p.trim().replace(/[.!]$/, '')).filter(Boolean).map(p => [p.toLowerCase(), p] as const)).values()];
    const words = m[1] ? 4 : 2;
    if (parts.length < 2 || parts.length > 4 || parts.some(p => p.split(/\s+/).length > words || p.length > 28 || /^(not|neither|both|either)$/i.test(p)
      || /^(should|shall|do|does|did|can|could|would|will|is|are|was|were|want|who|what|which|where|when|why|how)\b/i.test(p))) return [];
    return parts;
  };
  /**
   * The answers an ask offers as buttons: the options its question names, else Yes and No when its last sentence is a
   * yes/no question (no "or", and no who/what/which/where/when/why/how anywhere in it), else none.
   */
  const answers = (q: string) => {
    const opts = choices(q);
    if (opts.length) return opts;
    const last = q.trim().split(/(?<=[.!?])\s+/).at(-1) ?? '';
    return last.endsWith('?') && !/\sor\s/i.test(last) && !/\b(who|whom|whose|what|which|where|when|why|how)\b/i.test(last) ? ['Yes', 'No'] : [];
  };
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
    return a.summary.split('\n').filter(Boolean).map((l): SumLine => {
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
  const offered = $derived(!current || current.state === 'resolved' || current.pending || stale(current) || correcting
    || askDirections.some(d => d.legs.some(l => l.state !== 'cancelled')) ? null : answers(current.question));
  // With a recommendation, it leads as the one filled button and the other options are secondary (Clayton, 2026-12-09).
  const pick = $derived(current ? recommended(current) : null);
  const orderedAnswers = $derived(offered && pick ? [pick, ...offered.filter(o => o !== pick)] : offered);
  /** An answer button sends its option to the work that asked, as a reply; words already in the box go with it, after it. */
  function answer(option: string) {
    if (!current) return;
    const draft = (drafts[current.id] ?? '').trim();
    void direct(false, draft ? `${option}\n\n${draft}` : option);
  }
  /** Sends the draft as written to the work that asked; `several` first shows it going to every piece of work with an open ask. */
  async function direct(several = false, typed?: string) {
    if (!current || sending) return;
    // An answer button passes its words; they never enter the box, so a refused answer can't ride along with a later one.
    const text = typed ?? (drafts[current.id] ?? '').trim();
    if (!text) return several ? say('Write the direction first, then choose Send to More Work.') : undefined;
    if (!dirView?.enabled) return say('Sending direction is not enabled here yet. Your draft is kept.');
    if (composer?.busy()) return say('Finish or discard the dictation first.');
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
      // A reply to one piece of work shows its own status where it was sent, so it needs no toast.
      if (waiting.length) say(`${waiting.map(l => workName(l.destination)).join(' and ')} waits behind your earlier direction; it goes once that one is received.`);
      else if (s.legs.length > 1) say(`Sent to ${s.legs.length} pieces of work, each with its own receipt.`);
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
  // While a leg is sending, follow it closely; otherwise the 15-second refresh is enough.
  $effect(() => {
    if (!dirView?.directions.some(d => d.legs.some(l => l.state === 'dispatching' || (l.state === 'reserved' && !l.held && !l.review && !l.archived)))) return;
    const t = setInterval(() => void loadDirections(), 1500);
    return () => clearInterval(t);
  });
  // Catch-up runs automatically (docs/amp-routes.md, Cue catch-up): the helper checks Amp's thread list without a
  // model call and reads only work that finished since its last look, every minute while Cue is open. "Checking for
  // updates" shows only while a check takes long enough to notice; a check that worked leaves no line, since one
  // runs every minute. A failed check says so until one succeeds: an all-clear counts only after a successful check
  // (README, No false all-clears).
  let reading = $state(false);
  let checking = false;
  /** waiting: finished work not read yet (the next reading comes after a gap), so the quiet headline is not an all-clear. */
  /** unreachable: the helper didn't answer at all, rather than a check that failed. */
  let sync = $state<{ ok: boolean; at: number; waiting?: boolean; unreachable?: boolean } | null>(null);
  // The helper unreachable or erring for a moment (such as while it starts, or its restart right after sign-in) is not a
  // failed check: one retry timer at a time, every 5 s, and the line changes only after 3 misses in a row. Before the
  // first answer it says it is checking, never all clear (no false all-clears). Try Now shows a miss at once.
  let retry = 0, misses = 0, pendingNow = false, gone = false;
  /** now: Try Now, which shows the check at once and reads even inside the longer gap after a failure. */
  async function catchUp(now = false) {
    if (checking) { if (now) { pendingNow = true; reading = true; } return; }
    checking = true;
    clearTimeout(retry);
    if (now) reading = true;
    const slow = setTimeout(() => (reading = true), 1500);
    try {
      const r = await api<{ asks: { revision: boolean }[]; checked: number; first: boolean; waiting?: number; failures?: number }>('cue/catch-up', now ? { now: true } : {});
      // A reading that failed is retried after a longer gap; until one works, the quiet answers between are not success.
      misses = 0;
      sync = r.failures ? { ok: false, at: Date.now() } : { ok: true, at: Date.now(), waiting: Boolean(r.waiting) };
      const added = r.asks.filter(a => !a.revision).length, revised = r.asks.length - added;
      loadWork();
      if (r.asks.length) { await refresh(); say(added ? `${added} new ask${added === 1 ? '' : 's'} from your work.` : `Updated ${revised} ask${revised === 1 ? '' : 's'} from your work.`); }
    } catch (e: any) {
      if (e?.status !== 403) {
        if (++misses >= 3 || now) sync = { ok: false, at: Date.now(), ...(e?.unreachable ? { unreachable: true } : {}) };
        // An error that keeps coming back waits for the regular check; an unreachable helper is tried every 5 s.
        if (!gone && (e?.unreachable || misses < 3)) retry = window.setTimeout(() => { if (!gone && active && document.visibilityState === 'visible') void catchUp(); }, 5000);
      }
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
    void catchUp();
    // The interval is a setting (Settings, Cue); a change applies at once.
    let every = 0;
    const start = () => { clearInterval(every); every = window.setInterval(() => { if (active && document.visibilityState === 'visible') void catchUp(); }, cueCheckEvery()); };
    start();
    const back = () => { if (active && document.visibilityState === 'visible') void catchUp(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('cue-check-every', start);
    return () => { gone = true; clearInterval(every); clearTimeout(retry); document.removeEventListener('visibilitychange', back); window.removeEventListener('cue-check-every', start); };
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
    markOpened(a.id);
    selected = a.id; work = null; pane = null; correcting = null;
    drafts[a.id] ??= store.get(`compose:cue:${a.id}`) ?? '';
    try { split = JSON.parse(store.get(`cue:split:${a.id}`) ?? 'null'); } catch { split = null; }
    // Opened by the talk under Talk mode, the page must not take focus from it.
    await tick(); if (!call.focus) subjectHeading?.focus({ preventScroll: true });
  }
  // Details opens on the conversation an ask came from, its message marked.
  async function openPane(next: 'overview' | 'evidence', source?: CueSource | null) {
    if (!pane) returnFocus = document.activeElement as HTMLElement;
    pane = next;
    if (source !== undefined) evidence = source;
    await tick();
    // The overview covers the page, so focus moves into it; narrow evidence also covers the page.
    // The overview covers the page, so focus moves to the sheet itself (no ring until Tab, as in the Work drawer);
    // narrow evidence also covers the page, so focus moves to its first control.
    if (next === 'overview') side?.focus({ preventScroll: true });
    else if (narrow) side?.querySelector('button')?.focus();
  }
  async function closePane() {
    pane = null;
    await tick();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }
  function loadWork() { api<CoordinatorRead>('coordinator').then(next => { workRead = next; workError = ''; }, e => workError = e.message); }
  function stale(a: CueAsk) { return a.sources.some(s => snapshot?.staleSources.some(t => JSON.stringify(s) === JSON.stringify(t))); }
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
    if (!FAKE_PREVIEW) prewarmVoice();
    const timer = setInterval(() => { now = Date.now(); if (active) void refresh(); }, 15000);
    const media = matchMedia('(max-width: 850px)');
    const resize = () => narrow = media.matches;
    media.addEventListener('change', resize);
    return () => { clearInterval(timer); media.removeEventListener('change', resize); };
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
{#snippet tc(a: CueAsk, lead = false)}{@const s = subject(a.subject)}<button class="tc ask-card" data-ask={a.id} class:lead style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="tc-h"><span class="tc-p">{s?.project?.name ?? 'Personal'}</span><span class="tc-t">{s?.title ?? 'Unavailable Subject'}{#if fresh(a)} <span class="new">New</span>{/if}</span><span class="tc-q">{a.question}</span></span>{#if waitText(a)}<span class="tc-b"><span class="tc-w">{waitText(a)}</span></span>{/if}</button>{/snippet}
{#snippet ar(a: CueAsk)}{@const s = subject(a.subject)}<button class="ar ask-row" data-ask={a.id} style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? 'Personal'}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b>{#if fresh(a)} <span class="new">New</span>{/if} · {a.question}</span>{#if waitText(a)}<span class="w" class:due={pressing(a)} class:age={!a.blocking && a.dueAt === null}>{waitText(a)}</span>{/if}</button>{/snippet}
{#snippet ur(a: CueAsk)}{@const s = subject(a.subject)}<button class="ur outcome" style={cueProjectStyle(s?.project?.id)} onclick={() => choose(a)}><span class="lp">{s?.project?.name ?? 'Personal'}</span><span class="t"><b>{s?.title ?? 'Unavailable Subject'}</b>{#if doneNote(a)}{' · '}{doneNote(a)}{/if}</span><span class="when">{dayWord(a.updatedAt)}</span></button>{/snippet}
{#snippet puckImage()}<LivePuck src={puck.settings?.avatar.image ?? ''} />{/snippet}
{#snippet wv()}<span class="wv" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
<!-- No Talk while a call is on; its place stays, so Home does not move (Clayton, 2026-12-09). -->
{#snippet talk()}{#if homeCall}{@render homeControls()}{:else}<button class="talk-big" style:visibility={inCall() ? 'hidden' : null} onpointerenter={() => !FAKE_PREVIEW && prewarmVoice()} onclick={e => (composer ? composer.talk(e.currentTarget) : talkNow(false, e.currentTarget))}>{@render wv()}Talk</button>{/if}{/snippet}
<!-- The minimized call, under Home's Puck: what it is doing, then the same controls as Talk mode. -->
{#snippet homeControls()}<div class="home-call" aria-label="Call with Puck">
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
{#snippet pri()}<span class="pri">{priorityLine} · <button class="text-btn" onclick={() => openPane('overview')}>Change</button></span>{/snippet}
{#snippet unopened()}<div class="boot now" role="alert"><h1>Couldn't Open This</h1><p>This part of the page didn't load.</p><div class="actions"><button class="primary" onclick={() => location.reload()}>Reload</button></div></div>{/snippet}
{#snippet pulse()}<span class="pulse small" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
<!-- Home's status line, in one place under Talk (Agenda: in the header, under the day) whatever it says, so nothing moves when it changes: getting the saved
     record, a check for updates while one runs (after a check that worked, nothing), a failed check until one works, or
     finished work still to be read. It carries every caveat (README, No false all-clears), so the area below can say
     "You're all set" once a check has answered. -->
{#snippet status()}<div class="status" role="status">{#if !snapshot}<p class="sync">{@render pulse()}Getting your work…</p>
  {:else if reading}<p class="sync">{@render pulse()}Checking your work…</p>
  {:else if sync?.ok === false}<p class="sync failed">{sync.unreachable ? "Your work isn't being checked right now." : "Couldn't check your work for anything new."} <button class="text-btn" bind:this={tryNow} onclick={retryCatchUp}>Try Now</button></p>
  {:else if !sync}<p class="sync">{@render pulse()}Checking your work…</p>
  {:else if sync.waiting}<p class="sync">Some finished work hasn't been checked yet.</p>{/if}</div>{/snippet}
<!-- Where the asks would be, when none is open: the first look at a new account's work while it runs, then "You're all set". -->
{#snippet quiet()}{#if firstLook && !sync}<div class="quiet-state"><p class="quiet-h">Looking through your work</p><p class="quiet-sub">This first look covers the last week and can take a minute. Anything that needs a decision from you shows up here.</p></div>
  {:else if sync}<div class="quiet-state"><p class="quiet-h">You're all set</p><p class="quiet-sub">When your work needs a decision from you, it shows up here. Talk, or type below, to start something.</p><button class="text-btn" onclick={() => openPane('overview')}>See What's in Play</button></div>{/if}{/snippet}
{#snippet fr(w: (typeof finished)[number])}<button class="ur finished" data-thread={w.id} style={cueProjectStyle(w.projectId)} onclick={() => openThread(w.id)}><span class="lp">{w.projectName ?? 'Personal'}</span><span class="t"><b>{w.title}</b>{#if w.status}{` · ${w.status}`}{/if}</span><span class="when">{w.commits ? `${w.commits} commit${w.commits === 1 ? '' : 's'}` : new Date(w.finishedAt!).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span></button>{/snippet}
{#snippet doneRows()}{#each done.slice(0, 4) as a (a.id)}{@render ur(a)}{/each}{/snippet}

<svelte:window onkeydown={e => { if (active && e.key === ' ' && !pane && !selected && !(e.target instanceof Element && e.target.closest('input, textarea, button, select, a, [contenteditable], aside.flyout, dialog'))) { e.preventDefault(); if (inCall()) { call.focus = true; return; } const big = document.querySelector<HTMLElement>('section.cue .talk-big'); void (composer ? composer.talk(big) : talkNow(false, big)); return; } if (active && cueBar.open && !pane && e.key === 'Escape') { void closeBar(); return; } if (active && pane && e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('aside.flyout, .menu, dialog'))) { e.preventDefault(); void closePane(); } }} />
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
          <header class="hd"><p class="where"><span class="proj">{s.project?.name ?? 'Personal'}</span><span class="eff">{s.title}</span>{#if current.state === 'resolved'}<span class="kind">Done</span>{:else if current.blocking}<span class="kind">Work is stopped until you answer</span>{:else if current.dueAt !== null}<span class="kind">Due {day(current.dueAt)}</span>{/if}</p>
          <h1 bind:this={subjectHeading} tabindex="-1">{current.question}</h1></header>
          <div class="bd">
          <div class="body summary">{@render sum(current)}</div>
          <!-- One block of the report, exactly as written, when seeing it helps decide (decided 2026-12-09). -->
          {#if current.show}{@const code = codeOf(current.show)}<figure class="shown md">{@html markdown(current.show)}{#if code !== null}<button class="text-btn copy" onclick={() => copyShown(code)}>{copied ? 'Copied' : 'Copy'}</button>{/if}</figure>{/if}
          <!-- A settled ask is read-only: the helper refuses parking or answering it, so the page says how it ended instead. -->
          {#if current.state === 'resolved'}<p class="reason">Done {day(current.updatedAt)} · {outcomeText(current)}</p>
          {:else}
          {#if current.blocking}<p class="reason">Waiting on this answer: {current.blocking}</p>{/if}
          {#if current.dueAt !== null}<p class="reason">External due date: {stamp(current.dueAt)}</p>{/if}
          {/if}
          {#if current.state !== 'resolved' && (current.pending || stale(current))}<section class="hold" role="status"><p>Evidence changed. Your draft is retained; direction is on hold.</p>{#if current.pending}<p>{unbold(current.pending.summary).replace(/\n+/g, ' ')}</p><button disabled={busy} onclick={() => change({ kind: 'review', id: current.id })}>Review Update</button>{:else}<p>A new source-grounded readout is needed before answering.</p>{/if}</section>{/if}
          <!-- What settles the ask comes first (Clayton's review 2026-12-09): its answers (the options its question names, or
               Yes and No), else Answer, which puts you in the box; then Decide Later and Already Handled. Details only adds to the decision, so it
               is a quiet link at the end. Answering in your own words is the box below. -->
          <div class="chips actions">
            {#if offered}
              {#each orderedAnswers ?? [] as o (o)}<button class="btn" class:answer={!pick || o === pick} class:option={pick && o !== pick} disabled={sending} title={`Answer “${o}” to ${workName(current.sources[0]?.thread ?? '')}${o === pick ? ' (recommended)' : ''}${drafts[current.id]?.trim() ? ', with what you wrote below' : ''}`} onclick={() => answer(o)}>{o[0].toUpperCase() + o.slice(1)}</button>
              {:else}<button class="btn answer" onclick={() => field?.focus()}>Answer</button>{/each}
            {/if}
            <!-- The quiet actions and Details wrap as one group, so they never split across lines. An ask whose return time
                 has passed is back, so it offers Decide Later again, not Bring Back Now. -->
            <span class="rest">
            {#if parkedNow(current)}<button class="btn" disabled={busy} onclick={() => change({ kind: 'resume', id: current.id }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Bring Back Now</button>
            {:else if current.state !== 'resolved'}<button class="btn later" disabled={busy} title="Set it aside until you bring it back; the work is not told" onclick={() => change({ kind: 'park', id: current.id, until: null }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Decide Later</button>{/if}
            {#if current.state !== 'resolved' && !current.pending && !stale(current)}<button class="btn later" disabled={busy} title="Close it in Cue: you answered it elsewhere, already did it, or it no longer applies. The work is not told." onclick={() => change({ kind: 'resolve', id: current.id, outcome: HANDLED }).then(() => subjectHeading?.focus({ preventScroll: true }))}>Already Handled</button>{/if}
            <span class="spacer"></span>
            {#if current.sources[0]}<button class="text-btn aux" onclick={() => openPane('evidence', current.sources[0])}>Details</button>{/if}</span>
          </div>
          {#if parkedNow(current)}<p class="reason">Parked{current.returnAt ? ` until ${stamp(current.returnAt)}` : ' until you bring it back'} · Still unresolved</p>{/if}
          <CueDirections bind:split directions={askDirections} question={current.question} done={current.state === 'resolved'} busy={sending} work={workOf} onsend={commit} oncancel={() => { split = null; void tick().then(() => field?.focus({ preventScroll: true })); }} onleg={leg} oncorrect={correct} />
          </div></div>
          {#if ordered.find(a => a.id !== current.id && subject(a.subject))}{@const n = ordered.find(a => a.id !== current.id && subject(a.subject))!}{@const ns = subject(n.subject)!}<div class="nx-row"><button class="nx-under" onclick={() => choose(n)}>Next<i class="sq" style={cueProjectStyle(ns.project?.id)}></i><b>{ns.title}</b></button></div>{/if}
        </article>
      {:else}<article class="subject"><button class="home-link" onclick={goHome}>‹ Home</button><h1>This subject is unavailable</h1><p>The saved history has not been replaced. Recover source access, then refresh.</p></article>{/if}
      </div>
    {:else}
      <div class="home-scroll" inert={pane === 'overview'}><div class="stage"><h1 class="visually-hidden" bind:this={homeHeading} tabindex="-1">Cue</h1>
      {#if look.frame === 'board'}
        <section class="home f-board"><div class="tile b-hero">{@render puckImage()}{@render talk()}{@render status()}{#if open.length}{@render pri()}{/if}</div>
          {#if !open.length && (sync || firstLook)}<div class="tile b-quiet">{@render quiet()}</div>{/if}
          {#each cards as a (a.id)}{@render tc(a)}{/each}
          {#if rows.length}<div class="tile b-asks needs"><h2>{cards.length ? 'Any Time' : 'Needs You'}</h2>{#if extra.length}<p class="also">{extra.length} more for now</p>{/if}<div class="ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if finished.length}<div class="tile b-done since"><h2>Finished Since You Looked</h2>{#each finished as w (w.id)}{@render fr(w)}{/each}</div>{/if}
          {#if done.length}<div class="tile b-done done"><h2>Done</h2>{@render doneRows()}</div>{/if}
        </section>
      {:else if look.frame === 'slots'}
        <section class="home f-slots">
          <div class="hero h-greeting"><div class="greet-main"><p class="greet">{greeting}<small>{new Date(now).toLocaleDateString(undefined, { weekday: 'long' })} · {@render pri()}</small></p>{@render status()}</div><div class="greet-side">{@render talk()}{@render puckImage()}</div></div>
          {#if !open.length}<div class="needs">{@render quiet()}</div>{/if}
          {#if open.some(top)}<div class="slot now needs"><h3>Now</h3><div class="items pressing">{#each ordered.filter(top) as a (a.id)}{#if cards.includes(a)}{@render tc(a)}{:else}{@render ar(a)}{/if}{/each}</div></div>{/if}
          {#if open.some(a => !top(a))}<div class="slot"><h3>Any Time</h3><div class="items ask-rows">{#each ordered.filter(a => !top(a)) as a (a.id)}{@render ar(a)}{/each}</div></div>{/if}
          {#if finished.length}<div class="slot since"><h3>Finished Since You Looked</h3><div class="items">{#each finished as w (w.id)}{@render fr(w)}{/each}</div></div>{/if}
          {#if done.length}<div class="slot done"><h3>Done</h3><div class="items">{@render doneRows()}</div></div>{/if}
        </section>
      {:else}
        <section class="home">
          <div class="hero">{@render puckImage()}{@render talk()}{@render status()}</div>
          {#if !open.length}<section class="quiet-home">{@render quiet()}</section>{/if}
          {#if open.length}<section class="hs needs"><h2><span>Needs You</span>{@render pri()}</h2>
            {#if look.pressing === 'spotlight' && cards.length}<div class="spot pressing">{@render tc(cards[0], true)}{#if cards.length > 1}<div class="spot-side">{#each cards.slice(1) as a (a.id)}{@render tc(a)}{/each}</div>{/if}</div>
            {:else if cards.length}<div class="tcards pressing">{#each cards as a (a.id)}{@render tc(a)}{/each}</div>{/if}
            {#if extra.length}<p class="also">{extra.length} more for now</p>{/if}
            {#if rows.length}<div class="asks ask-rows">{#each rows as a (a.id)}{@render ar(a)}{/each}</div>{/if}
          </section>{/if}
          {#if finished.length}<section class="hs since"><h2><span>Finished Since You Looked</span></h2>{#each finished as w (w.id)}{@render fr(w)}{/each}</section>{/if}
          {#if done.length}<section class="hs done"><h2><span>Done</span></h2>{@render doneRows()}</section>{/if}
        </section>
      {/if}
      </div></div>
    {/if}
    <footer class="dock" hidden={Boolean(work)} bind:offsetHeight={dockH}>
      <div class="deck"><button class="work-toggle" aria-label="Work" title="Work (⌘B)" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}><svg viewBox="0 0 24 24" class="pi" aria-hidden="true"><path d={glyph('menu')} /></svg></button><button class="play" aria-expanded={pane === 'overview'} onclick={() => pane === 'overview' ? closePane() : openPane('overview')}>{@render pi('up')}What's in Play</button></div>
      {#if cueCall && !typing}
        {#if selected}{@render askCall()}{:else}<div class="ask-call"><button class="text-btn type-instead" onclick={() => (typing = true)}>Type Instead</button></div>{/if}
      {:else if snapshot && (!selected || (current && subject(current.subject)))}
        <!-- While What's in Play is open the box is a Puck draft, as on Home: what changed there goes to Puck, never to a work thread. -->
        <!-- A settled ask takes no reply (the helper refuses one), so its box is Puck's too, unless a reply was being
             written when it settled: that draft stays in view, and Send says the ask is resolved. -->
        {@const onAsk = Boolean(selected && current) && (current?.state !== 'resolved' || Boolean(drafts[current.id]?.trim())) && pane !== 'overview'}
        {@const value = onAsk ? drafts[current!.id] ?? '' : homeDraft}
        {@const sug = !onAsk && pane !== 'overview' ? suggestion ?? '' : ''}
        <Composer bind:this={composer} bind:field
          bind:text={() => value, (v) => { if (onAsk) { drafts[current!.id] = v; store.set(`compose:cue:${current!.id}`, v); } else homeDraft = v; }}
          bind:files={() => (onAsk ? [] : homeFiles), (f) => { if (!onAsk) homeFiles = f; }}
          attach={!onAsk} fieldId={onAsk ? 'cue-draft' : 'cue-home'} fieldLabel={onAsk ? `Reply about ${subject(current!.subject)?.title}` : 'Reply, ask or direct'}
          placeholder={pane === 'overview' ? 'What changed? For example “Finance before Product today”' : onAsk ? (correcting ? 'Correct your direction' : !offered ? `Reply about ${subject(current!.subject)?.title}` : offered.length ? 'Or answer in your own words' : 'Write your answer') : 'Ask or give direction'}
          suggestion={sug} label="Send" title={onAsk ? (dirView?.enabled ? 'Send direction' : 'Sending direction is not enabled here yet') : 'Send to Puck'}
          disabled={sending || !value.trim()} onsubmit={() => (onAsk ? void direct() : continueWithPuck())}
          ontalk={from => talkNow(onAsk, from)}
          onkey={(e) => { if (e.key === 'Escape' && onAsk && correcting) { e.preventDefault(); e.stopPropagation(); correcting = null; } }}
          menu={onAsk && current?.state !== 'resolved' ? askMenu : undefined}>
          <!-- Text from Home goes to Puck, so its model menu is Puck's. A reply to an ask goes to that ask's work, which keeps its own model. -->
          {#snippet tools()}{#if !onAsk}<AgentModelPicker kind="puck" />{/if}{/snippet}
        </Composer>
        {#snippet askMenu(close: () => void)}
          <button class="citem" onclick={() => { close(); change({ kind: 'park', id: current!.id, until: null }); }}>Park Until You Bring It Back</button>
          <button class="citem" onclick={() => { close(); const t = new Date(now); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); change({ kind: 'park', id: current!.id, until: t.getTime() }); }}>Park Until Tomorrow Morning</button>
          {#if current!.sources[0]}<button class="citem" onclick={() => { close(); openPane('evidence', current!.sources[0]); }}>Open Source Conversation</button>{/if}
          <button class="citem" onclick={() => { close(); void direct(true); }}>Send to More Work</button>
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
      <!-- Priorities change by telling Puck in the box below (its placeholder asks what changed), so the sheet has no Change button. -->
      <section class="matters"><h2 class="band">Current Priorities</h2>
        {#if snapshot?.record.priorities.length}<ul class="priority-list">{#each snapshot.record.priorities as p}{@const off = p.retiredAt !== null || (p.expiresAt !== null && p.expiresAt <= now)}<li class:off><b>{p.text}</b><small>{[p.origin === 'user' ? 'You said' : 'Assumed', off && 'Not active now'].filter(Boolean).join(' · ')}</small></li>{/each}</ul>
        {:else}<p class="none">Default priority: work that is blocked first, then what waiting costs.</p>{/if}
      </section>
      <!-- Stacked, each band wraps its projects in named groups. -->
      <div class="cols" class:stack={stacked} style="--cols:{columns.length}" bind:clientWidth={colsW}>
        <!-- Stacked, the projects' columns wrap down the page, so every project stays listed here and each name jumps to its first group. -->
        {#if stacked}<nav class="legend" aria-label="Projects">{#each columns as c (c.key)}<button class="lg mk" style={cueProjectStyle(c.id)} onclick={() => side?.querySelector(`.cell[data-key="${CSS.escape(c.key)}"]:has(.orow)`)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>{c.name}</button>{/each}</nav>{/if}
        {#each columns as c (c.key)}<h3 style={cueProjectStyle(c.id)}><span class="mk">{c.name}</span></h3>{/each}
        {#snippet orow(a: CueAsk)}{@const st = subject(a.subject)}<button class="orow overview-row" data-ask={a.id} style={cueProjectStyle(st?.project?.id)} onclick={() => choose(a)}>{#if a.id === selected}<em>On now</em>{/if}<b>{st?.title ?? 'Unavailable Subject'}</b><small class="detail">{a.state === 'resolved' ? outcomeText(a) : parkedNow(a) ? `Parked${a.returnAt ? ` until ${stamp(a.returnAt)}` : ''} · Unresolved` : a.blocking ? a.blocking : waitText(a)}</small></button>{/snippet}
        {#if open.length}<h4 class="band">Needs You</h4>{#each columns as c (c.key)}<div class="cell" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each open.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if workRead?.work.length}<h4 class="band">In Progress</h4>{#each columns as c (c.key)}<div class="cell run" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each workRead.work.filter(row => workColumn(row) === c.key) as row (row.id)}<div class="orow work-row" style={cueProjectStyle(c.id)}><em class:failed={row.state === 'error'}>{row.waitingOnInput ? 'Waiting for input' : row.state === 'idle' ? 'Idle' : row.state === 'error' ? 'Error' : row.state ? 'Running' : 'State unknown'}</em><b>{row.title}</b>{#if row.status}<small>{row.status}</small>{/if}</div>{/each}</div>{/each}{/if}
        {#if done.length}<h4 class="band">Completed</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each done.filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
        {#if dirView?.directions.length}<h4 class="band">Earlier Directions</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each [...dirView.directions].reverse().filter(d => { const a = asks.find(a => a.id === d.ask); return a && column(a) === c.key; }) as d (d.id)}{@const a = asks.find(a => a.id === d.ask)!}<button class="orow direction-row" style={cueProjectStyle(subject(a.subject)?.project?.id)} onclick={() => choose(a)}><b>{subject(a.subject)?.title ?? 'Unavailable Subject'}</b><small class="detail">“{d.text}” · {legSummary(d)}</small></button>{/each}</div>{/each}{/if}
        {#if asks.some(parkedNow)}<h4 class="band">Parked</h4>{#each columns as c (c.key)}<div class="cell past" data-project={c.name} data-key={c.key} style={cueProjectStyle(c.id)}>{#each asks.filter(parkedNow).filter(a => column(a) === c.key) as a (a.id)}{@render orow(a)}{/each}</div>{/each}{/if}
      </div>
      {#if workError}<p role="status" class="cov">Work status is unavailable: {workError}. Saved asks remain separate.</p>{/if}
      {#if workRead}<p class="cov detail">In Progress comes from Amp: {workRead.coverage.loaded} conversations loaded · Limit {workRead.coverage.limit} · Partial account view · Observed {new Date(workRead.observedAt).toLocaleTimeString()} · <button class="text-btn" aria-controls="work" aria-expanded={workOpen} onclick={e => onwork(e.detail === 0)}>Browse in Work</button></p>{/if}
      {#if snapshot?.unavailable.subjects.length}<p role="status" class="cov">{snapshot.unavailable.subjects.length} saved subjects are unavailable under current source access. Their private history remains stored.</p>{/if}
    </div>
    {:else}{@const es = current ? subject(current.subject) : null}<header class="sheet-head" style={cueProjectStyle(es?.project?.id)}>{#if narrow}<button class="sh-back" onclick={closePane}>‹ Back to {es?.title ?? 'Home'}</button>{/if}<span class="spacer"></span>{#if !narrow}<button class="text-btn sh-wide" aria-pressed={wide} onclick={() => wide = !wide}>{wide ? 'Collapse' : 'Expand'}</button>{/if}<button class="sh-x" aria-label={narrow ? 'Close Details' : 'Close'} onclick={closePane}><svg class="pi" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg></button></header>
      <!-- Details is the conversation the ask came from, its message marked (decided 2026-12-09: a summary tab repeated the
           card). One line above it says what the card does not: which work asked, what started that work, and when. -->
      <p class="crumb" style={cueProjectStyle(es?.project?.id)}><span class="mk">{es?.project?.name ?? 'Personal'}</span>{es?.title ?? ''}</p><h2>Details</h2>
      {#if current?.sources[0] && evidence}{@const src = current.sources[0]}{@const by = workRead?.work.find(x => x.id === src.thread)?.startedBy}{@const starter = by ? workRead?.work.find(x => x.id === by) : null}{@const space = by ? (starter?.title ?? titles[by] ?? null) : null}
        <!-- The line names the work that asked, even after a thread link in the transcript opened another chat here. -->
        <p class="asked">Asked by <b>{titles[src.thread] ?? workName(src.thread)}</b>{#if space}{' · '}started from {space}{/if}{' · '}{stamp(current.openedAt)}</p>
        <p class="asked-links">{#if evidence.thread !== src.thread}<button class="text-btn" onclick={() => evidence = src}>‹ Back to the ask's chat</button>{:else}<button class="text-btn" onclick={() => openWork(src)}>Open the whole chat</button>{/if}{#if by && space}<button class="text-btn" onclick={() => window.dispatchEvent(new CustomEvent('cue-open', { detail: { id: by, space: starter?.kind === 'space' } }))}>Open {space}</button>{/if}</p>
        {#if current.pending || stale(current)}<p class="ev-changed" role="status">The work reported something new. Answers are on hold until you review it.{#if current.pending?.sources[0] && current.pending.sources[0].message !== evidence.message} <button class="text-btn" onclick={() => evidence = current.pending!.sources[0]}>Show the new message</button>{/if}</p>{/if}
      {/if}{/if}
    {#if pane === 'evidence' && evidence}<div class="evidence-view">{#key `${evidence.thread}:${evidence.message}`}{#await views.chat() then { default: ChatView }}<ChatView id={evidence.thread} readOnly sourceMessage={evidence.message || undefined} active={active} onopenthread={(thread, _title, message) => evidence = { thread, message: message ?? '', hash: '' }} />{:catch}{@render unopened()}{/await}{/key}</div>{/if}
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
  /* An ask's summary is lines, one idea each (the recommendation, then one line per option): one block each. */
  .summary > p { margin: 0; }
  .summary > * + * { margin-top: 8px; }
  .summary { container-type: inline-size; }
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
  @keyframes over-in { from { opacity:0; transform:translateY(-14px); } }
  @media (prefers-reduced-motion:reduce) { .side.over { animation:none; } }
  @media(max-width:850px) { .side.over .overview { padding:16px 16px 28px; } }
  /* The prototype's surface: the page scrolls under a dock that keeps the reply box at the bottom. */
  .primary { position:relative; }
  /* 52px above the stage is the prototype's space for its project flag (#main padding-top). */
  .home-scroll,.subject-scroll { flex:1; min-height:0; overflow:auto; padding:52px 20px 0; scroll-padding-bottom:calc(var(--dock-h) + 8px); }
  /* The room under the last row for the dock (its What's in Play pill and composer) is the content's own padding, not
     the scroller's: WebKit can leave a scroller's bottom padding out of what it scrolls, so a row ended under the pill. */
  .stage,.subject { max-width:var(--measure); margin:0 auto; padding-bottom:calc(var(--dock-h) + 8px); overflow-wrap:anywhere; }
  .h-greeting .greet { margin:0; }
  .greet-side { display:flex; align-items:center; gap:14px; }
  .hold { margin:16px 0 0; }
  .error { position:relative; z-index:5; }
  .dock { position:absolute; left:0; right:0; bottom:0; z-index:4; padding:44px 20px 14px; background:linear-gradient(transparent,color-mix(in srgb,var(--bg) 80%,transparent) 45%,var(--bg) 78%); pointer-events:none; }
  .dock[hidden] { display:none; }
  .dock > :global(*) { pointer-events:auto; max-width:var(--measure); margin-inline:auto; }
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
