<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import { api, store, BROWSER_SPEECH } from '../lib/api.ts';
  import BrowserReadAloud from './BrowserReadAloud.svelte';
  import { fillChipTitles, markdown, suggestedReplies, threadInfo, imageSrc, ICON_THREAD } from '../lib/markdown.ts';
  import { chatMenu, type MenuItem } from '../lib/actions.ts';
  import { changed, retitleThread } from '../lib/optimistic.svelte.ts';
  import { wire, type Attachment } from '../lib/files.ts';
  import Composer, { composerSettings, voiceDraftFiles, voiceDraftErrors } from './Composer.svelte';
  import { call, endCall, inCall } from '../lib/voice.svelte.ts';
  import Icon from './Icon.svelte';
  import Menu from './Menu.svelte';
  import Schedules from './Schedules.svelte';
  import SchedulesView from './SchedulesView.svelte';
  import ModelPicker from './ModelPicker.svelte';
  import UsageBanner from './UsageBanner.svelte';
  import AgentModelPicker from './AgentModelPicker.svelte';
  import { threadState, type Block, type Message, ThreadState, type Dialog } from '../lib/thread.svelte.ts';
  import ToolLine from './ToolLine.svelte';
  import Outline, { type OutlineEntry } from './Outline.svelte';
  import { groupSummary, isStatus } from '../lib/tools.ts';
  import { reopened, restoreScroll, spot, takeScroll } from '../lib/keep.ts';
  import { topicDraft, type TopicDraft, type CoordinatorRecovery } from '../lib/coordinator-recovery.ts';
  import { accessError, accessScope, refuseAccess } from '../lib/access.ts';

  let {
    id,
    fallbackTitle = '',
    onactivity,
    compact = false,
    pinned = false,
    kind = 'chat',
    onchange,
    onremoved,
    readOnly = false,
    sendLocked = false,
    memoryOnly = false,
    active = true,
    sourceMessage,
    sourceDialog,
    oninspect,
    onopenthread,
    onunavailable,
    recovery,
    onprepare,
    preparing = false,
    operationRecovery,
    onwork,
    workOpen = false,
    heading,
    routed = false,
  }: { id: string; fallbackTitle?: string; onactivity?: () => void; compact?: boolean; pinned?: boolean; kind?: string; onchange?: () => void; onremoved?: () => void; readOnly?: boolean; sendLocked?: boolean; memoryOnly?: boolean; active?: boolean; sourceMessage?: string; sourceDialog?: { requestId: string; revision?: string }; oninspect?: (message: string) => void; onopenthread?: (id: string, title: string, message?: string) => void; onunavailable?: (error: string, status: number | null) => void; recovery?: CoordinatorRecovery | null; onprepare?: (text: string, attachments: boolean, edits: number) => void; preparing?: boolean; operationRecovery?: Snippet<[string, number]>; /** App's own chat or Space view: its schedules view is kept in the URL. */ routed?: boolean; onwork?: (keyboard: boolean) => void; workOpen?: boolean; heading?: string } = $props();

  let files = $state<Attachment[]>([]);
  let model = $state<{ model: string; effort: string; fast: boolean } | null>(null);
  let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
  let renaming = $state(false);
  let renameText = $state('');
  let localTitle = $state<string | null>(null);

  function openMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    menu = {
      x: r.right - 188,
      y: r.bottom + 4,
      items: [
        // The coordinator's full transcript stays reachable for checking its work, but is not a view of its own:
        // the Space reads as the conversation with its coordinator.
        ...(isSpace && t?.spaceChat ? [showAgent
          ? { label: 'Back to Conversation', run: () => ((showAgent = false), (stick = true), jumpRun++) }
          : { label: 'Activity Log', hint: 'Everything the coordinator did behind the conversation: reports from threads, tools it used, notes.', run: () => ((showAgent = true), (stick = true), jumpRun++) }] : []),
        ...chatMenu({ id, title, pinned, kind: isSpace ? 'space' : 'chat' }, { onrename: () => ((renaming = true), (renameText = title)), onchange: () => onchange?.(), onremoved }),
      ],
    };
  }
  async function rename() {
    // Enter saves and closes the field, which also fires blur: save once.
    if (!renaming) return;
    const v = renameText.trim();
    renaming = false;
    if (!v || v === title) return;
    // Shown at once; the CLI call takes about 0.4 s, and a refusal restores the old title with a message.
    const before = localTitle, old = title;
    localTitle = v;
    if (await retitleThread(id, v, () => api(`chats/${id}/rename`, { title: v }), `Couldn't rename “${old}”.`)) onchange?.();
    else if (localTitle === v) localTitle = before;
  }
  let t = $state<ThreadState | null>(null);
  let text = $state('');
  let sending = $state(false);
  let error = $state<string | null>(null);
  let scroller: HTMLElement | undefined = $state();
  let composer = $state<ReturnType<typeof Composer>>();
  let pausedAt: ReturnType<typeof spot> | null = null;
  let navigation = 0;
  let recovered = $state(false);
  let edits = $state(0);
  let earlier = $state<TopicDraft[]>([]);
  let earlierIndex = $state(0);
  function retain(draft: TopicDraft) {
    if (accessError() || !recovered) return;
    if (recovery) { recovery.retain(id, draft); earlier = recovery.earlier(id); }
    else {
      if (!earlier.some(d => JSON.stringify(d) === JSON.stringify(draft))) earlier = [...earlier, draft];
      store.set(`compose-previous:${id}`, JSON.stringify(earlier));
    }
  }
  async function restoreDraft(draft: TopicDraft) {
    const version = edits;
    const n = navigation;
    text = draft.text;
    if (!sourceMessage && draft.place) place = draft.place;
    await tick();
    if (version !== edits || n !== navigation || !recovered || accessError()) return;
    composer?.restore(draft.selection);
    saveRecovery();
  }
  async function useEarlier(draft: TopicDraft) {
    if (!t?.complete || t.error || !recovered || accessError()) return;
    retain({ text, selection: composer?.snapshot() ?? null, place: scroller ? spot(scroller) : null });
    edits++;
    await restoreDraft(draft);
    await composer?.resume();
  }
  function saveRecovery() {
    if (recovery && recovered && !accessError()) recovery.write(id, { text, selection: composer?.snapshot() ?? null, place: scroller ? spot(scroller) : null });
  }
  export function pause() {
    navigation++;
    if (scroller) pausedAt = spot(scroller);
    composer?.pause();
    saveRecovery();
  }
  export async function resume() {
    const n = ++navigation;
    await tick();
    if (n !== navigation) return;
    if (scroller && pausedAt) {
      stick = pausedAt.atEnd;
      restoreScroll(scroller, pausedAt);
      below = !pausedAt.atEnd;
    }
    await composer?.resume();
  }
  $effect(() => {
    if (!t?.error) return;
    if (t.errorStatus === 401 || t.errorStatus === 403) refuseAccess();
    onunavailable?.(t.error, t.errorStatus);
  });
  $effect(() => {
    // Stored authored text is shown only after this exact conversation has a current authorized history.
    if (readOnly || (!recovery && memoryOnly) || !t?.complete || t.error || recovered || accessError() || !accessScope()) return;
    const previous = store.get(`compose:${id}`);
    const saved = recovery ? recovery.read(id) : previous === null ? null : { text: previous, selection: null, place: null };
    if (recovery) earlier = recovery.earlier(id);
    else {
      try {
        const values = JSON.parse(store.get(`compose-previous:${id}`) ?? '[]');
        earlier = Array.isArray(values) ? values.map(topicDraft).filter((d): d is TopicDraft => d !== null) : [];
      } catch { earlier = []; }
    }
    recovered = true;
    if (saved) {
      // Actual input (including clearing) wins, even when its final value equals the initial empty string.
      if (edits || text) retain(saved);
      else void restoreDraft(saved);
    }
  });
  $effect(() => { void text; saveRecovery(); });
  let stick = true;
  /**
   * Folds the reader opened or closed, by key. The history is replaced when the server reconnects, which sets each
   * fold's `open` again, so it must come from here; at first from before a reload after a UI deploy (lib/keep.ts).
   */
  let folds = $state<Record<string, boolean>>({});
  const isOpen = (k: string) => folds[k] ?? reopened(k);
  const onfold = (k: string, running = false) => (e: Event) => {
    if (!running) folds[k] = (e.currentTarget as HTMLDetailsElement).open;
  };
  /** Where this chat stood before a reload after a UI deploy (lib/keep.ts); applied once its history is complete. */
  let place = $state<ReturnType<typeof takeScroll>>(null);
  // The visible transcript only. A Details reader may share its thread with a hidden, editable chat.
  const readerKey = 'cue:reload-reader';
  const reader = () => JSON.stringify([accessScope(), location.href, id, sourceMessage, readOnly, routed]);
  $effect(() => {
    if (memoryOnly || recovery || !active || !scroller || !t?.complete || t.error || !accessScope() || showSchedules) return;
    const el = scroller;
    const save = () => {
      if (!accessScope() || !el.clientHeight || missingSource) return;
      const focus = document.activeElement === el ? 'reader' : document.activeElement === el.closest('.chat')?.querySelector('.composer textarea') ? 'composer' : null;
      try { sessionStorage.setItem(readerKey, JSON.stringify({ reader: reader(), at: Date.now(), place: spot(el), focus, showAgent })); } catch { /* Optional reload state. */ }
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  });
  function takeReader(el: HTMLElement) {
    if (memoryOnly || recovery || !active || !accessScope() || t?.error) return null;
    try {
      const raw = sessionStorage.getItem(readerKey);
      if (!raw) return null;
      sessionStorage.removeItem(readerKey);
      if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type !== 'reload') return null;
      const saved = JSON.parse(raw);
      if (saved.reader !== reader() || !(Date.now() - saved.at < 120_000)) return null;
      const position = topicDraft({ text: '', place: saved.place })?.place;
      if (!position) return null;
      if (!sourceMessage && isSpace) showAgent = saved.showAgent === true;
      // During Details restoration the drawer's first control temporarily holds focus while history loads.
      if (document.activeElement === document.body || (readOnly && document.activeElement === el.closest('.side')?.querySelector('button'))) {
        if (saved.focus === 'reader') el.focus({ preventScroll: true });
        if (saved.focus === 'composer') el.closest('.chat')?.querySelector<HTMLElement>('.composer textarea')?.focus({ preventScroll: true });
      }
      return position;
    } catch { return null; }
  }
  $effect(() => {
    if (!sourceMessage && !showSchedules && scroller && t?.complete && !t.error && active) {
      const saved = takeReader(scroller);
      if (saved) place = saved;
    }
  });
  $effect(() => {
    if (!place || !scroller || !t?.complete) return;
    const s = place;
    place = null;
    if (sourceMessage) return;
    if (s.atEnd) return;
    stick = false;
    // Turns above take their real height as they render, so put it back a few times, until the person scrolls.
    const el = scroller;
    let n = 0;
    let moved = false;
    const stop = () => (moved = true);
    el.addEventListener('wheel', stop, { once: true, passive: true });
    el.addEventListener('pointerdown', stop, { once: true });
    window.addEventListener('keydown', stop, { once: true });
    const again = () => {
      if (moved || !el.isConnected) return;
      restoreScroll(el, s, n === 0);
      below = el.scrollHeight - el.scrollTop - el.clientHeight >= 80;
      if (++n < 12) setTimeout(again, 100);
    };
    tick().then(again);
  });
  /** Scrolled up from the bottom: a button jumps back, with a dot once new output arrived below (as in Amp). */
  let below = $state(false);
  let unseen = $state(false);
  /** The transcript is taller than its view (Amp shows the outline button only then). */
  let scrollable = $state(false);
  const isSpace = $derived(kind === 'space' || t?.agentMode === 'project-puck');

  $effect(() => {
    // Evidence has its own socket/state. Closing it must not close the primary conversation's socket.
    const s = readOnly || memoryOnly ? new ThreadState(id) : threadState(id);
    recovered = false;
    edits = 0;
    earlier = [];
    earlierIndex = 0;
    t = s;
    place = readOnly || memoryOnly ? null : takeScroll(`chat:${id}`);
    text = '';
    if (!readOnly && !memoryOnly && voiceDraftFiles.has(id)) {
      files = voiceDraftFiles.get(id)!;
      voiceDraftFiles.delete(id);
    }
    if (!readOnly && !memoryOnly && voiceDraftErrors.has(id)) {
      error = voiceDraftErrors.get(id)!;
      voiceDraftErrors.delete(id);
    }
    s.complete = false;
    s.connect();
    // A Space reads its catch-up first: marking it read moves the point the catch-up counts from.
    const before = kind === 'space' ? api(`spaces/${id}/catchup`).then((c) => (catchup = c)).catch(() => {}) : Promise.resolve();
    if (!readOnly) before.finally(() => api(`chats/${id}/read`, {}).catch(() => {}));
    return () => { navigation++; recovered = false; s.close(); };
  });

  // Keep it read while it is open.
  $effect(() => {
    if (active && !readOnly && t && t.turnsEnded > 0) {
      api(`chats/${id}/read`, {}).catch(() => {});
      onactivity?.();
    }
  });

  $effect(() => { if (!readOnly && !memoryOnly && recovered) store.set(`compose:${id}`, text); });
  $effect(() => {
    if (t?.archived && call.thread === id && inCall()) {
      void endCall();
      call.error = 'The chat was archived';
    }
  });

  let knownTitle = $state('');
  $effect(() => {
    if (!fallbackTitle) threadInfo(id).then((i) => i?.title && (knownTitle = i.title));
  });
  const title = $derived(localTitle || changed.titles[id]?.title || t?.title || fallbackTitle || knownTitle || 'Chat');

  // What is on screen at its foot: the Space's posts, or the transcript. A change while scrolled up lights the dot.
  let lastTail = '';
  let wasComplete = false;
  $effect(() => {
    // Follow new output when already at the bottom.
    const tail = feed ? `p:${feed.length}:${feed.at(-1)?.messageId}` : `m:${t?.messages.length}:${t?.messages.at(-1)?.content.length}`;
    if (active && stick && scroller) tick().then(() => active && stick && scroller && (scroller.scrollTop = scroller.scrollHeight));
    // Not on a first or reloaded history (same tail, or not complete before), nor on a Posts/Agent switch (other prefix).
    else if (wasComplete && tail !== lastTail && tail[0] === lastTail[0]) unseen = true;
    lastTail = tail;
    wasComplete = Boolean(t?.complete);
  });
  function toBottom() {
    if (!scroller) return;
    jumpRun++;
    scroller.scrollTop = scroller.scrollHeight;
    stick = true;
    below = unseen = false;
  }

  // Stay at the bottom while content above it settles (off-screen messages get their real height, images load).
  let column: HTMLElement | undefined = $state();
  let located = $state<string | null>(null);
  let missingSource = $state(false);
  $effect(() => {
    if (!sourceMessage) { located = null; missingSource = false; return; }
    if (!column || !t?.complete || located === sourceMessage) return;
    const message = sourceMessage;
    located = message;
    stick = false;
    // Exact links can name a Space post or a message in its agent transcript.
    // A link to a message shows that message, not the schedules.
    showSchedules = false;
    if (isSpace && t.spaceChat) showAgent = !t.spaceChat.some(p => p.messageId === message);
    const run = ++jumpRun;
    tick().then(() => {
      if (sourceMessage !== message || run !== jumpRun) return;
      const escaped = CSS.escape(message);
      const target = column?.querySelector<HTMLElement>(`[data-message="${escaped}"], [data-prompt="${escaped}"], [data-anchor="${escaped}"]`);
      missingSource = !target;
      if (!target || !scroller) return;
      for (let parent = target.parentElement; parent && parent !== column; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      // Lazy turns take their real height as they enter view. Stop settling on reader input.
      const sc = scroller;
      const saved = takeReader(sc);
      let frames = 0;
      const settle = () => {
        if (run !== jumpRun || !target.isConnected) return;
        stick = false;
        if (saved) restoreScroll(sc, saved, frames === 0);
        else sc.scrollTop += target.getBoundingClientRect().top - sc.getBoundingClientRect().top;
        if (++frames < 30) requestAnimationFrame(settle);
      };
      settle();
    });
  });
  $effect(() => {
    if (!column) return;
    const ro = new ResizeObserver(() => {
      if (!active || !scroller) return;
      // Local recovery notices must not move the transcript while this locked draft is being edited.
      if (stick && !(sendLocked && document.activeElement === scroller.closest('.chat')?.querySelector('.composer textarea'))) scroller.scrollTop = scroller.scrollHeight;
      scrollable = scroller.scrollHeight - scroller.clientHeight > 80;
    });
    ro.observe(column);
    if (scroller) ro.observe(scroller);
    return () => ro.disconnect();
  });

  /** A Space shows its posts (Amp's Space chat feed) by default; the agent's own transcript is one click away. */
  let showAgent = $state(false);
  /** The content area shows the chat's schedules in place of the transcript (`?view=schedules`, kept across reloads). */
  let showSchedules = $state(untrack(() => routed && !compact && !readOnly && new URLSearchParams(location.search).get('view') === 'schedules'));
  $effect(() => {
    if (!routed || compact || readOnly) return;
    const u = new URL(location.href);
    if (showSchedules === (u.searchParams.get('view') === 'schedules')) return;
    if (showSchedules) u.searchParams.set('view', 'schedules');
    else u.searchParams.delete('view');
    history.replaceState(history.state, '', u);
  });
  // Turning to the agent's transcript leaves the schedules.
  $effect(() => { if (showAgent) untrack(() => (showSchedules = false)); });
  // And opening the schedules leaves the Activity Log.
  $effect(() => { if (showSchedules) untrack(() => (showAgent = false)); });
  const dayOf = (iso?: string) => (iso ? new Date(iso).toDateString() : '');
  function dayLabel(iso?: string) {
    if (!iso) return '';
    const d = new Date(iso);
    const days = Math.round((new Date(new Date().toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400_000);
    return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  }
  type Catchup = { since: string | null; threads: { id: string; title: string; status: string | null; state: string | null; archived: boolean }[] };
  let catchup = $state<Catchup | null>(null);
  let catchupHidden = $state(false);
  /** Shown after an hour or more away, when posts or threads changed, as Amp's card is. */
  const away = $derived.by(() => {
    if (!catchup?.since || catchupHidden) return null;
    const since = catchup.since;
    const ms = Date.now() - new Date(since).getTime();
    if (ms < 3600_000) return null;
    const posts = (t?.spaceChat ?? []).filter((p) => (p.createdAt ?? '') > since).length;
    if (!posts && !catchup.threads.length) return null;
    const h = Math.round(ms / 3600_000);
    const span = h < 48 ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.round(h / 24)} days`;
    return { span, posts, threads: catchup.threads };
  });
  const feed = $derived(isSpace && !showAgent && t?.spaceChat ? t.spaceChat : null);
  /** Amp's "New" divider: above the first post since the last visit (the Space's read point before this open). */
  /** Worked out once, when the read point and the posts are both in, so posts that arrive while it is open get no divider. */
  let firstNew = $state<string | null | undefined>(undefined);
  $effect(() => {
    if (firstNew !== undefined || !catchup || !t?.spaceChat) return;
    const since = catchup.since, posts = t.spaceChat;
    const n = since ? posts.findIndex((p) => (p.createdAt ?? '') > since) : -1;
    firstNew = n > 0 ? posts[n].messageId : null;
  });
  /** Amp's four standard reactions; its custom Puck emoji show by name. */
  const EMOJI: Record<string, string> = { thumbs_up: '👍', heart: '❤️', joy: '😂', eyes: '👀' };

  type Item = { b: Block; key: string };
  /** Inside an open fold, as in Amp: notes stay as text, and each run of tool calls (with its thinking) is one line, named by its status update or summed up ("Ran 1 command"). */
  type Seg = { kind: 'note'; key: string; it: Item } | { kind: 'group'; key: string; items: Item[]; summary: string };
  type Turn = { key: string; user: Message | null; work: Item[]; segs: Seg[]; answer: Item[]; summary: string; running: boolean; interrupted: boolean };
  function segments(work: Item[]): Seg[] {
    const out: Seg[] = [];
    const runs: { items: Item[]; status: string | null }[] = [];
    for (const it of work) {
      if (it.b.type === 'text' || it.b.type === 'image') out.push({ kind: 'note', key: it.key, it });
      else {
        const last = out.at(-1);
        // A status update closes its run and names it, as Amp's "Aligned faceplate type to screen band" line does.
        if (last?.kind === 'group' && !runs[out.indexOf(last)]?.status) {
          last.items.push(it);
          if (isStatus(it.b)) runs[out.indexOf(last)].status = it.b.input.status;
        } else {
          runs[out.length] = { items: [], status: isStatus(it.b) ? it.b.input.status : null };
          out.push({ kind: 'group', key: it.key, items: [it], summary: '' });
        }
      }
    }
    out.forEach((g, i) => {
      if (g.kind !== 'group') return;
      const tools = g.items.filter((x) => x.b.type === 'tool_use' && !isStatus(x.b));
      g.summary = runs[i]?.status ?? (tools.length ? groupSummary(g.items.map((x) => x.b)) : 'Thought');
    });
    return out;
  }
  /**
   * Turns as Amp shows them: the person's message, the agent's work folded into one line (its last status and how
   * long it took), then the agent's final text. Nothing is dropped: the fold holds every other block.
   */
  const turns = $derived.by(() => {
    const out: (Turn & { msgs: Message[]; items: Item[] })[] = [];
    for (const m of t?.messages ?? []) {
      if (m.role === 'user' || !out.length) out.push({ key: m.id, user: m.role === 'user' ? m : null, work: [], segs: [], answer: [], summary: '', running: false, interrupted: false, msgs: [], items: [] });
      const cur = out[out.length - 1];
      if (m.role === 'user') continue;
      cur.msgs.push(m);
      m.content.forEach((b, i) => cur.items.push({ b, key: `${m.id}:${i}` }));
    }
    out.forEach((turn, n) => {
      let k = -1;
      turn.items.forEach((it, i) => it.b.type !== 'text' && (k = i));
      turn.work = turn.items.slice(0, k + 1);
      turn.answer = turn.items.slice(k + 1);
      turn.segs = segments(turn.work);
      turn.running = n === out.length - 1 && Boolean(t?.working);
      turn.interrupted = turn.msgs.some((m) => m.interrupted);
      turn.summary = summarize(turn.work, turn.user?.createdAt ?? turn.msgs[0]?.createdAt, turn.msgs.at(-1)?.createdAt, turn.running);
    });
    return out as Turn[];
  });

  function summarize(work: Item[], from?: string, to?: string, running = false) {
    const statuses = work.filter((i) => i.b.type === 'tool_use' && i.b.name === 'set_thread_status' && i.b.input?.status);
    const tools = work.filter((i) => i.b.type === 'tool_use').length;
    const what = statuses.length ? statuses.at(-1)!.b.input.status : tools ? `${tools} tool call${tools === 1 ? '' : 's'}` : 'Thinking';
    const ms = from && to ? new Date(to).getTime() - new Date(from).getTime() : 0;
    if (running || ms <= 0) return what;
    const s = Math.round(ms / 1000);
    const d = s < 60 ? `${s} second${s === 1 ? '' : 's'}` : s < 3600 ? `${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? '' : 's'}` : `${Math.round(s / 3600)} hour${Math.round(s / 3600) === 1 ? '' : 's'}`;
    return `${what} · ${d}`;
  }

  // Thread chips get their titles (and the Space flag for opening them here).
  $effect(() => {
    void turns.length;
    void feed?.length;
    if (column) tick().then(() => column && fillChipTitles(column));
  });

  /** A thread chip opens the thread in this app; with a modifier key it opens in Amp, as a normal link. */
  async function chipClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-thread-id]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    const tid = a.dataset.threadId!;
    const message = new URL(a.href).searchParams.get('message') || undefined;
    const info = await threadInfo(tid);
    if (tid === id && message && message === sourceMessage) located = null;
    if (onopenthread) onopenthread(tid, info?.title ?? tid, message);
    else window.dispatchEvent(new CustomEvent('cue-open', { detail: { id: tid, space: Boolean(info?.space), message } }));
  }

  /**
   * The outline lists the person's own prompts, as Amp's does: not messages from another thread, Puck, an automation
   * or a plugin, and not ones without text. One line, up to 200 characters.
   */
  /** A voice call's warm-up message: the call context alone, all hidden (server/voice.ts). */
  function callStart(m: Message | null) {
    return Boolean(m && m.content.length && m.content.every((b) => b.hidden && b.type === 'text' && (b.text ?? '').startsWith('<realtime_conversation>')));
  }
  function promptText(m: Message) {
    if (m.role !== 'user' || m.from || m.auto) return '';
    return m.content.map((b) => (b.type === 'text' && !b.hidden ? (b.text ?? '') : '')).join(' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  /**
   * A message nobody typed, as Amp's app shows it: one collapsed row that names its sender ("Subagent finished: …",
   * "Message from Puck", "Message from <thread>", an automation's event), and opens in place. Amp hides `hidden`
   * blocks; here they stay inside the open row, muted, so nothing is lost. Labels follow Amp's web bundle (O, 2026-11-30).
   */
  type EventRow = { source: string; label: string; detail?: string; thread?: string; body?: string; rest?: string };
  function eventOf(m: Message): EventRow | null {
    const meta = m.meta ?? {};
    if (!m.from && !m.auto) return null;
    const text = m.content.map((b) => (b.type === 'text' && !b.hidden ? (b.text ?? '') : '')).join('\n');
    if (meta.fromSubagentToolUseID) {
      const line = (k: string) => text.match(new RegExp(`^${k}: (.+)$`, 'm'))?.[1]?.trim();
      const out = /^(?:Result|Error):\n/m.exec(text);
      return {
        source: 'subagent',
        label: line('Status') === 'failed' ? 'Subagent failed:' : 'Subagent finished:',
        detail: line('Description'),
        ...(out ? { body: text.slice(out.index + out[0].length).trim(), rest: text.slice(0, out.index).trim() } : {}),
      };
    }
    const slack = meta.fromPuck && meta.fromSlack;
    if (slack) return { source: 'slack', label: slack.requesterName ? `From ${slack.requesterName} in Slack` : 'From Slack', detail: slack.channelName ? `#${slack.channelName}` : undefined };
    if (meta.fromPuck) return { source: 'puck', label: 'Message from', detail: 'Puck', thread: m.from };
    if (m.from) return { source: 'thread', label: 'Message from', thread: m.from };
    if (meta.generatedByPlugin) {
      const e = meta.pluginEvent;
      const name = e && (e.title ?? [e.provider && e.provider[0].toUpperCase() + e.provider.slice(1), e.event].filter(Boolean).join(' '));
      return name ? { source: 'plugin', label: name, detail: `via ${meta.generatedByPlugin}` } : { source: 'plugin', label: 'Message from', detail: `${meta.generatedByPlugin} plugin` };
    }
    if (meta.automationType === 'schedule') return { source: 'schedule', label: 'Scheduled wake-up' };
    // A GitHub or other event: its JSON's "event" names it ("No CI checks found for this commit.").
    let label = 'Automation';
    try {
      label = JSON.parse(text.slice(text.lastIndexOf('\n{') + 1)).event || label;
    } catch {}
    return { source: 'automation', label };
  }

  const prompts = $derived.by(() => {
    const out: OutlineEntry[] = [];
    for (const turn of turns) {
      const text = turn.user ? promptText(turn.user) : '';
      if (text) out.push({ id: turn.user!.id, text, at: turn.user!.createdAt });
    }
    return out;
  });
  const outlineShown = $derived(!feed && scrollable && prompts.length > 1);
  /** The full history has arrived once: a server reconnect later (complete false again) loses no prompts. */
  let hadAll = $state(false);
  $effect(() => {
    if (t?.complete) hadAll = true;
  });

  /**
   * Center a prompt in the transcript (its top, when it is taller than the view), as Amp's outline does: smooth when it
   * is near, at once when far. Off-screen turns take their real height as they come into view, which moves the target,
   * so it is centered again for a few frames. A wheel, touch or key from the person stops that.
   */
  let jumpRun = 0;
  function jumpTo(mid: string) {
    const el = column?.querySelector<HTMLElement>(`[data-prompt="${CSS.escape(mid)}"]`);
    const sc = scroller;
    if (!el || !sc) return;
    const run = ++jumpRun;
    stick = false;
    const offset = () => {
      const r = el.getBoundingClientRect(), v = sc.getBoundingClientRect();
      return r.height > v.height - 32 ? r.top - v.top - 16 : r.top + r.height / 2 - (v.top + v.height / 2);
    };
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const d = offset();
    const smooth = !still && Math.abs(d) <= sc.clientHeight * 2;
    sc.scrollTo({ top: sc.scrollTop + d, behavior: smooth ? 'smooth' : 'auto' });
    let frames = 0, started = false;
    const settle = () => {
      if (run !== jumpRun || !el.isConnected) return;
      // Near the bottom, onscroll turns following on; new output must not pull the view away from the prompt.
      stick = false;
      const o = offset();
      if (Math.abs(o) > 2) sc.scrollTop += o;
      if (++frames < 30) requestAnimationFrame(settle);
    };
    const start = () => {
      if (started || run !== jumpRun || !el.isConnected) return;
      started = true;
      requestAnimationFrame(settle);
      if (still) return;
      el.removeAttribute('data-pulse');
      void el.offsetWidth;
      el.setAttribute('data-pulse', '');
      el.addEventListener('animationend', () => el.removeAttribute('data-pulse'), { once: true });
    };
    if (smooth) {
      sc.addEventListener('scrollend', start, { once: true });
      setTimeout(start, 700);
    } else start();
  }

  function onscroll() {
    if (!scroller) return;
    scrollable = scroller.scrollHeight - scroller.clientHeight > 80;
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    below = !stick;
    if (stick) unseen = false;
  }

  /** other: the action that is not the default (Cmd+Enter, or Cmd+click on the button). */
  // What the chat runs: Amp's threadModel, else its agent mode when that is a model ID (threads a Space or an agent
  // starts report only that), else the model of its latest reply.
  const runs = $derived(t?.threadModel ?? (t?.agentMode?.includes('/') ? { model: t.agentMode } : t?.ranOn ? { model: t.ranOn } : null));
  const steers = (other = false) => Boolean(t?.working) && !isSpace && (composerSettings.sendBehavior === 'steer') !== other;

  async function send(other = false) {
    const body = text.trim();
    if (readOnly || sendLocked || (!body && !files.length) || sending) return;
    sending = true;
    error = null;
    try {
      const cur = runs;
      // `runs` can be an ID without its provider (a reply's usage.model) or carry no effort (an agent mode): compare what is known.
      const same = (a?: string) => a?.split('/').pop();
      const changed = model && (same(model.model) !== same(cur?.model) || (cur?.reasoningEffort !== undefined && (model.effort || undefined) !== cur.reasoningEffort));
      const speed = model && model.fast !== Boolean(t?.features.includes('fast')) ? { fast: model.fast } : {};
      await api(`chats/${id}/send`, { text: body, attachments: wire(files), ...(changed ? { model: model!.model, effort: model!.effort || undefined } : {}), ...speed, ...(steers(other) ? { steer: true } : {}) });
      text = '';
      files = [];
      stick = true;
      // The reply to a sent message shows, so a change asked from the schedules view is followed in the chat.
      showSchedules = false;
    } catch (e: any) {
      error = e.message;
    } finally {
      sending = false;
    }
  }

  async function interrupt() {
    await api(`chats/${id}/cancel`, {}).catch((e) => (error = e.message));
  }

  let answering = $state(false);
  const checkingDialog = $derived(sourceDialog && !(t?.connected && t.complete && !t.error));
  const requested = $derived(sourceDialog && !checkingDialog && t?.dialogs.find(d => d.requestId === sourceDialog?.requestId && d.revision === sourceDialog.revision));
  async function answer(d: Dialog, result: unknown, click?: MouseEvent) {
    const clicked = click?.isTrusted === true;
    if (checkingDialog || answering || sendLocked || readOnly || (d.requireHuman && !clicked)) return;
    answering = true;
    error = null;
    try {
      await api(`chats/${id}/dialog`, { requestId: d.requestId, revision: d.revision, result, clicked });
    } catch (e: any) {
      error = e.message;
    } finally {
      answering = false;
    }
  }

  async function removeQueued(qid: string) {
    await api(`chats/${id}/queued/${qid}/remove`, {}).catch((e) => (error = e.message));
  }

  // Queued messages: the badge opens Steer Now, Edit, Move Up, Move Down, Remove (as in Amp).
  let editingQ = $state<string | null>(null);
  let editText = $state('');
  const qcall = (path: string, body: object = {}) => api(`chats/${id}/queued/${path}`, body).catch((e) => (error = e.message));
  function move(i: number, d: number) {
    const ids = t!.queued.map((q) => q.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    return qcall('reorder', { ids });
  }
  async function saveQueued(qid: string) {
    // Enter saves and closes the field, which also fires blur: save once.
    if (editingQ !== qid) return;
    const v = editText.trim();
    editingQ = null;
    if (!v || v === t?.queued.find((q) => q.id === qid)?.text) return;
    await qcall(`${qid}/edit`, { text: v, order: t!.queued.map((q) => q.id) });
  }
  // Suggested replies (Amp's setting): buttons above the empty composer after the agent's last reply; a click fills the box.
  let dock = $state<HTMLElement>();
  const replies = $derived.by(() => {
    const last = t?.messages.at(-1);
    if (!t || t.working || !composerSettings.suggestedReplies || text.trim() || files.length) return [];
    // A Space suggests from its agent's latest post, as a chat does from its latest reply.
    const post = isSpace ? t.spaceChat?.at(-1) : null;
    if (isSpace ? post?.author.type !== 'agent' : last?.role !== 'assistant') return [];
    return suggestedReplies((post ?? last)!.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('\n'));
  });
  function useReply(r: string) {
    text = r;
    tick().then(() => {
      const box = dock?.querySelector<HTMLTextAreaElement>('.composer textarea');
      box?.focus();
      box?.setSelectionRange(r.length, r.length);
    });
  }

  // Edit an earlier message (text only, agent idle): Amp reruns the chat from it.
  let editingM = $state<string | null>(null);
  let editM = $state('');
  const editable = (m: { role: string; id: string; content: { type: string }[] }) => m.role === 'user' && !isSpace && m.id.startsWith('M-') && m.content.every((b) => b.type === 'text');
  async function saveEdit(mid: string, before: string) {
    if (editingM !== mid) return;
    const v = editM.trim();
    editingM = null;
    if (!v || v === before.trim()) return;
    stick = true;
    await api(`chats/${id}/messages/${mid}/edit`, { text: v }).catch((e) => (error = e.message));
  }
  function editKey(e: KeyboardEvent, mid: string, before: string) {
    if (e.key === 'Escape') return (editingM = null);
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    const mod = e.metaKey || e.ctrlKey;
    if (composerSettings.enterKey === 'newline' && !mod) return;
    e.preventDefault();
    saveEdit(mid, before);
  }
  function queuedMenu(e: MouseEvent, i: number) {
    const q = t!.queued[i];
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const items: MenuItem[] = [];
    if (!q.steer) items.push({ label: 'Steer Now', run: () => qcall(`${q.id}/steer`) });
    if (q.textOnly) items.push({ label: 'Edit', run: () => ((editingQ = q.id), (editText = q.text)) });
    if (i > 0) items.push({ label: 'Move Up', run: () => move(i, -1), separator: items.length > 0 });
    if (i < t!.queued.length - 1) items.push({ label: 'Move Down', run: () => move(i, 1), separator: items.length > 0 && i === 0 });
    items.push({ label: 'Remove', run: () => removeQueued(q.id), danger: true, separator: true });
    menu = { x: r.left, y: r.bottom + 4, items };
  }
</script>

{#snippet block(b: Block, key = '')}
  {#if b.type === 'text'}
    <div class="md" data-block="text">{@html markdown(b.text ?? '')}</div>
  {:else if b.type === 'thinking'}
    {#if b.thinking}<details class="thinking" data-block="thinking" open={Boolean(key) && isOpen(`think:${key}`)} ontoggle={key ? onfold(`think:${key}`) : undefined} data-keep={key ? `think:${key}` : undefined}><summary><Icon name="chevron" size={12} />Thinking</summary><div class="md">{@html markdown(b.thinking)}</div></details>{/if}
  {:else if b.type === 'tool_use'}
    <div data-block="tool"><ToolLine block={b} result={t?.results[b.id ?? '']} /></div>
  {:else if b.type === 'image'}
    {#if b.source?.type === 'base64'}<img class="att" data-block="image" src={`data:${b.source.mediaType};base64,${b.source.data}`} alt={b.sourcePath ?? 'Image'} />
    {:else if b.source?.url}<img class="att" data-block="image" src={imageSrc(b.source.url)} alt={b.sourcePath ?? 'Image'} />
    {:else}<p class="muted" data-block="image">[image]</p>{/if}
  {/if}
{/snippet}

<svelte:window onpagehide={saveRecovery} />
{#if t}
  <section class="chat" class:compact class:locked={sendLocked} class:reading={readOnly} onfocusout={saveRecovery}>
    {#if !compact}
    <header>
      {#if renaming}
        <!-- svelte-ignore a11y_autofocus -->
        <input class="rename" bind:value={renameText} autofocus onblur={rename} onkeydown={(e) => (e.key === 'Enter' ? rename() : e.key === 'Escape' && (renaming = false))} />
      {:else}
        <h1 ondblclick={() => !readOnly && !isSpace && ((renaming = true), (renameText = title))} title={readOnly || isSpace ? undefined : 'Double-click to rename'}>{#if isSpace && !heading}<span class="kind"><span class="diamond" aria-label="Space"></span></span>{/if}{isSpace && showAgent ? 'Activity Log' : (heading ?? title)}</h1>
      {/if}
      {#if !t.connected}<span class="state"><span class="spinner"></span>Connecting</span>
      {:else if t.working}<span class="state working" title={t.state ?? ''}><span class="spinner"></span>Working</span>{/if}
      <span class="grow"></span>
      {#if isSpace && showAgent}<button class="ghost back-conv" onclick={() => ((showAgent = false), (stick = true), jumpRun++)}>Back to Conversation</button>{/if}
      {#if !readOnly}<Schedules {id} space={isSpace} bind:open={showSchedules} />{/if}
      {#if !readOnly}<button class="icon" onclick={openMenu} aria-label="Chat actions" title="Chat actions"><Icon name="more" /></button>{/if}
      {#if onwork}<button class="icon work-toggle" onclick={(e) => onwork(e.detail === 0)} aria-label="Work" aria-controls="work" aria-expanded={workOpen} title="Work (⌘B)"><Icon name="work" /></button>{/if}
    </header>
    {/if}

    {#if showSchedules}<SchedulesView {id} space={isSpace} onask={sendLocked ? undefined : useReply} />{/if}
    <!-- The person's own scrolling (wheel, touch, keys, the scrollbar) stops an outline jump from re-centering. -->
    <!-- A scrollable transcript must be keyboard reachable even when it has no links. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div class="transcript" role="region" aria-label="Transcript" tabindex="0" class:hide={showSchedules} bind:this={scroller} {onscroll} onwheel={() => jumpRun++} ontouchstart={() => jumpRun++} onkeydown={() => jumpRun++} onpointerdown={() => jumpRun++} data-keep-scroll={`chat:${id}`}>
      <!-- Delegated clicks on thread chips (links, so Enter works too). -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="column" bind:this={column} data-complete={t.complete ? '1' : '0'} onclick={chipClick}>
        {#if feed}
          {#each feed as p, n (p.messageId)}
            {#if dayOf(p.createdAt) !== dayOf(feed[n - 1]?.createdAt)}<p class="day"><span>{dayLabel(p.createdAt)}</span></p>{/if}
            {#if p.messageId === firstNew}<p class="day new" data-new><span>New</span></p>{/if}
            <article class={p.author?.type === 'agent' ? 'assistant post' : 'user post'} class:lazy={n < feed.length - 12} data-post={p.messageId} data-anchor={p.messageId}>
              {#each p.content as b, i (i)}{@render block(b)}{/each}
              {#if BROWSER_SPEECH && p.author?.type === 'agent'}
                <BrowserReadAloud speechKey={`${id}:${p.messageId}`} text={p.content.filter(b => b.type === 'text' && !b.hidden).map(b => b.text ?? '').join('\n\n')} />
              {/if}
            </article>
            <!-- Under the post, as in Amp: reactions, then "edited". -->
            {#if (p.reactions && Object.keys(p.reactions).length) || p.editedAt}
              <div class="post-foot" class:mine={p.author?.type !== 'agent'}>
                {#each Object.entries(p.reactions ?? {}) as [k, who] (k)}<span class="reaction" title={k.replaceAll('_', ' ')}>{EMOJI[k] ?? `:${k}:`} {who.length}</span>{/each}
                {#if p.editedAt}<span class="edited">edited</span>{/if}
              </div>
            {/if}
          {:else}
            <p class="placeholder">No posts yet</p>
          {/each}
          {#if away}
            <section class="catchup" aria-label="Since you've been gone" data-catchup>
              <div class="cu-head"><h2>Since you've been gone</h2><span class="cu-note">Visible only to you</span><button class="icon" onclick={() => (catchupHidden = true)} aria-label="Dismiss" title="Dismiss"><Icon name="close" size={12} /></button></div>
              <div class="md">
                <p>In the last {away.span}, {away.posts ? `${away.posts} new post${away.posts === 1 ? '' : 's'}` : 'no new posts'}{away.threads.length ? `, and ${away.threads.length} thread${away.threads.length === 1 ? '' : 's'} changed:` : '.'}</p>
                {#if away.threads.length}
                  <ul>
                    {#each away.threads as k (k.id)}
                      <li><a class="chip" data-thread-id={k.id} href={`https://ampcode.com/threads/${k.id}`} target="_blank" rel="noopener noreferrer"><!-- The same thread chip as in posts (ui/lib/markdown.ts). -->{@html ICON_THREAD}<span>{k.title}</span></a>{k.archived ? ' · Archived' : k.state && k.state !== 'idle' ? ' · Working' : ''}{k.status ? ` · ${k.status}` : ''}</li>
                    {/each}
                  </ul>
                {/if}
              </div>
            </section>
          {/if}
        {:else}
          {#each turns as turn, n (turn.key)}
            {#if callStart(turn.user)}
              <!-- A voice call's warm-up turn (server/voice.ts): only hidden notes and Puck's "ready". -->
              <p class="note call-start" data-anchor={turn.key}>Voice call connected</p>
            {:else}
            <section class="turn" class:lazy={n < turns.length - 6} data-anchor={turn.key}>
              {#if turn.user}
                {@const ev = eventOf(turn.user)}
                {#if ev}
                  <!-- A message nobody typed: one row naming its sender, as in Amp; one click shows all of it. -->
                  <details class="event" data-event={ev.source} open={isOpen(`event:${turn.key}`)} ontoggle={onfold(`event:${turn.key}`)} data-keep={`event:${turn.key}`}>
                    <summary>
                      <span class="label">{ev.label}</span>
                      {#if ev.thread}<span class="md"><a class="chip" data-thread-id={ev.thread} href={`https://ampcode.com/threads/${ev.thread}`} target="_blank" rel="noopener noreferrer">{#if ev.detail}<span>{ev.detail}</span>{:else}<span data-title-for={ev.thread}>a thread</span>{/if}</a></span>
                      {:else if ev.detail}<span class="detail">{ev.detail}</span>{/if}
                      <Icon name="chevron" size={12} />
                    </summary>
                    <div class="event-body" data-event-body>
                      {#if ev.body !== undefined}<div class="md">{@html markdown(ev.body)}</div>{#each turn.user.content as b, i (i)}{#if b.type !== 'text' && !b.hidden}{@render block(b)}{/if}{/each}
                      {:else}{#each turn.user.content as b, i (i)}{#if !b.hidden}{@render block(b)}{/if}{/each}{/if}
                      {#if ev.rest}<div class="md quiet">{@html markdown(ev.rest)}</div>{/if}
                      <!-- Amp hides these notes to the agent; they stay here, muted. -->
                      {#each turn.user.content as b, i (i)}{#if b.hidden && b.type === 'text'}<div class="md quiet" data-block="hidden">{@html markdown(b.text ?? '')}</div>{/if}{/each}
                    </div>
                  </details>
                {:else}
                  {@const m = turn.user}
                  <article class="user" data-prompt={promptText(m) ? m.id : undefined}>
                    {#if editingM === m.id}
                      {@const before = m.content.map((b) => b.text ?? '').join('\n\n')}
                      <!-- svelte-ignore a11y_autofocus -->
                      <textarea class="edit" bind:value={editM} autofocus aria-label="Edit message" onkeydown={(e) => editKey(e, m.id, before)}></textarea>
                      <div class="edit-actions"><button onclick={() => (editingM = null)}>Cancel</button><button class="primary" onclick={() => saveEdit(m.id, before)} disabled={!editM.trim()}>Save</button></div>
                    {:else}
                      {#if !readOnly && !sendLocked && editable(m) && !t.working}<button class="edit-btn" onclick={() => ((editingM = m.id), (editM = m.content.filter((b) => !b.hidden).map((b) => b.text ?? '').join('\n\n')))} title="Edit and rerun from here">Edit</button>{/if}
                      <!-- Notes to the agent (such as a voice call's context) are hidden, as in Amp. -->
                      {#each m.content as b, i (i)}{#if !b.hidden}{@render block(b)}{/if}{/each}
                    {/if}
                  </article>
                {/if}
              {/if}
              {#if turn.work.length}
                <!-- The turn's work (thinking, tool calls, notes on the way) folds into one line, as in Amp. Open while it runs. -->
                <details class="work" open={turn.running || isOpen(`work:${turn.key}`)} ontoggle={onfold(`work:${turn.key}`, turn.running)} data-work data-keep={`work:${turn.key}`}>
                  <summary><span class="rule"></span><span class="what">{turn.summary}</span><Icon name="chevron" size={12} /><span class="rule"></span></summary>
                  <div class="work-body">
                    {#each turn.segs as g (g.key)}
                      {#if g.kind === 'note'}{@render block(g.it.b, g.it.key)}
                      {:else if g.kind === 'group'}
                        <details class="sub" data-seg="group" class:quiet={g.summary === 'Thought'} open={isOpen(`sub:${g.key}`)} ontoggle={onfold(`sub:${g.key}`)} data-keep={`sub:${g.key}`}><summary>{g.summary}<Icon name="chevron" size={12} /></summary><div class="sub-body">{#each g.items as it (it.key)}{@render block(it.b, it.key)}{/each}</div></details>
                      {/if}
                    {/each}
                  </div>
                </details>
              {/if}
              {#if turn.answer.length}
                <!-- In a read-only source view, the message a link names is marked, so "exact source" shows which reply it is, not only where the view scrolled. -->
                {@const isSource = readOnly && Boolean(sourceMessage) && turn.answer.some(it => it.key.slice(0, it.key.lastIndexOf(':')) === sourceMessage)}
                <article class="assistant" class:source={isSource}>{#if isSource}<p class="src-tag">Source message</p>{/if}{#each turn.answer as it (it.key)}<div data-message={it.key.slice(0, it.key.lastIndexOf(':'))}>{@render block(it.b, it.key)}</div>{/each}</article>
                {#if oninspect}<button class="link" onclick={() => oninspect?.(turn.answer[0].key.slice(0, turn.answer[0].key.lastIndexOf(':')))}>Inspect Source Message</button>{/if}
                {#if BROWSER_SPEECH && !turn.running && !turn.interrupted}
                  <BrowserReadAloud speechKey={`${id}:${turn.key}`} text={turn.answer.filter(it => it.b.type === 'text' && !it.b.hidden).map(it => it.b.text ?? '').join('\n\n')} />
                {/if}
              {/if}
              {#if turn.interrupted}<p class="note">Interrupted</p>{/if}
            </section>
            {/if}
          {:else}
            {#if !t.loaded}<p class="placeholder"><span class="spinner"></span>Loading chat</p>
            {:else if !t.working}<p class="placeholder">No messages yet</p>{/if}
          {/each}
        {/if}
        {#if t.working && t.connected}<p class="thinking-now"><span class="spinner"></span>Working</p>{/if}
        {#if t.error && !readOnly}<p class="notice" role="status">{t.error}{#if memoryOnly} <button class="link" onclick={() => { t?.close(); t?.connect(); }}>Retry Read</button>{/if}</p>{/if}
        {#if missingSource}<p class="notice">This source message is unavailable. The conversation remains available above.</p>{/if}
      </div>
    </div>

    <div class="dock" bind:this={dock}>
      {#if !showSchedules && (below || outlineShown)}
        <!-- Amp's thread navigator: the outline button, then the jump button while scrolled up. -->
        <div class="jump-row">
          <div class="nav-pill">
            {#if outlineShown}
              <Outline entries={prompts} {scroller} loading={!t.complete && !hadAll} onjump={jumpTo} />
              {#if below}<span class="nav-sep" aria-hidden="true"></span>{/if}
            {/if}
            {#if below}<button class="jump" onclick={toBottom} aria-label="Jump to the bottom" title="Jump to the bottom"><Icon name="down" size={14} />{#if unseen}<span class="jump-dot" aria-label="New output"></span>{/if}</button>{/if}
          </div>
        </div>
      {/if}
      {#if readOnly && t.error}
        <p class="notice reader-error" role="status"><span>{t.error}</span><button class="link" onclick={() => { t?.close(); t?.connect(); }}>Retry Read</button></p>
      {/if}
      {#if !readOnly}
      {#if checkingDialog && t.error}<p class="notice" role="status">Could not check the question. <button class="link" onclick={() => { t?.close(); t?.connect(); }}>Retry Read</button></p>
      {:else if checkingDialog}<p class="notice" role="status">Checking the original question…</p>
      {:else if sourceDialog && !sourceDialog.revision}<p class="notice" role="status">Check the current question before answering. Cue could not match the saved version.</p>
      {:else if sourceDialog && !requested}<p class="notice" role="status">The question you opened changed or closed.</p>{/if}
      {#each checkingDialog ? [] : t.dialogs as d (JSON.stringify([d.requestId, d.revision]))}
        <div class="dialog" class:requested={requested === d}>
          {#if requested === d}<p class="q" role="status">Opened from Cue</p>{/if}
          <p class="q">{d.title}{#if d.requireHuman}<span class="human">{d.method === 'ui.input' || d.allowOther ? 'Choose Send for typed answers' : 'Needs you'}</span>{/if}</p>
          {#if d.message}<div class="md">{@html markdown(d.message)}</div>{/if}
          <div class="choices" inert={sendLocked || answering}>
            {#if d.method === 'ui.confirm'}
              <button type="button" class="primary" onclick={e => answer(d, true, e)}>Yes</button>
              <button type="button" onclick={e => answer(d, false, e)}>No</button>
            {:else if d.method === 'ui.select'}
              {#each d.options as o}<button type="button" onclick={e => answer(d, o, e)}>{o}</button>{/each}
            {/if}
            {#if d.method === 'ui.input' || (d.method === 'ui.select' && d.allowOther)}
              <form onsubmit={e => { e.preventDefault(); if (!d.requireHuman) answer(d, new FormData(e.currentTarget).get('answer')); }}>
                <input name="answer" placeholder={d.method === 'ui.input' ? 'Answer' : 'Other answer'} />
                {#if d.requireHuman}
                  <!-- Enter in the input must not implicitly click Send. The button still supports Enter and Space. -->
                  <button class="primary" type="button" onclick={e => answer(d, new FormData(e.currentTarget.form!).get('answer'), e)}>Send</button>
                {:else}
                  <button class="primary" type="submit">Send</button>
                {/if}
              </form>
            {/if}
          </div>
        </div>
      {/each}

      {#if t.queued.length}
        <ul class="queued" inert={sendLocked}>
          {#each t.queued as q, i (q.id)}
            <li>
              <button class="tag" onclick={(e) => queuedMenu(e, i)} aria-haspopup="menu" title="Steer, edit, reorder or remove">{q.steer ? 'Steering' : 'Queued'}</button>
              {#if editingQ === q.id}
                <!-- svelte-ignore a11y_autofocus -->
                <input class="text" bind:value={editText} autofocus aria-label="Edit queued message" onblur={() => saveQueued(q.id)} onkeydown={(e) => (e.key === 'Enter' ? saveQueued(q.id) : e.key === 'Escape' && (editingQ = null))} />
              {:else}
                <span class="text">{q.text}</span>
              {/if}
              <button class="icon" onclick={() => removeQueued(q.id)} aria-label="Remove queued message" title="Remove"><Icon name="close" size={14} /></button>
            </li>
          {/each}
        </ul>
      {/if}

      {#if replies.length && !compact}
        <div class="replies">
          {#each replies as r}<button onclick={() => useReply(r.text)} title={r.text}>{r.label}</button>{/each}
        </div>
      {/if}

      {#if !compact && !t.archived}
      {#if !isSpace}<UsageBanner {id} error={t.activeError} current={runs?.model ?? null} switchable={!sendLocked && t.agentMode !== 'puck'} />{/if}
      {#if operationRecovery}{@render operationRecovery(text, edits)}{/if}
      {#if earlier.length && recovered && t.complete && !t.error}
        <details class="earlier-drafts">
          <summary>Earlier Drafts · {earlier.length}</summary>
          <div class="earlier-controls">
          <select aria-label="Earlier Draft Version" bind:value={earlierIndex}>
            {#each earlier as draft, i}<option value={i}>Earlier Draft {i + 1}</option>{/each}
          </select>
          <button aria-label={`Use Earlier Draft ${earlierIndex + 1}`} onclick={() => useEarlier(earlier[earlierIndex])}>{sendLocked ? 'Use This Version' : `Use Earlier Draft ${earlierIndex + 1}`}</button>
          </div>
          <pre>{earlier[earlierIndex].text || '(Empty draft)'}</pre>
        </details>
      {/if}
      <Composer
        bind:this={composer}
        bind:text
        bind:files
        onedit={() => { edits++; }}
        voiceTarget={sendLocked ? undefined : { kind: isSpace ? 'space' : t.agentMode === 'puck' ? 'puck' : 'chat', thread: id, title }}
        suggestion={replies[0]?.text ?? ''}
        placeholder={isSpace ? 'Post to the Space' : t.working ? (steers() ? 'Steer the agent' : 'Queue a message') : 'Message'}
        label={isSpace ? 'Post' : t.working ? (steers() ? 'Steer' : 'Queue') : 'Send'}
        title={t.working && !isSpace ? `${steers() ? 'Steer' : 'Queue'}; ⌘-click to ${steers() ? 'queue' : 'steer'}` : undefined}
        disabled={sendLocked || (!text.trim() && !files.length) || sending}
        onsubmit={send}
        onstop={t?.working && !sendLocked ? interrupt : undefined}
      >
        {#snippet tools()}
          {#if isSpace || t?.agentMode === 'puck'}<AgentModelPicker kind={isSpace ? 'space' : 'puck'} thread={id} ranOn={t?.ranOn} />
          {:else}<ModelPicker current={runs} fast={t?.features.includes('fast')} bind:value={model} />{/if}
        {/snippet}
        {#snippet extra()}
          {#if sendLocked && onprepare}<button title="Development-only local gate, not final sending UX" disabled={preparing || !recovered || !t?.complete || Boolean(t?.error) || !text.trim()} onclick={() => onprepare?.(text, files.length > 0, edits)}>Prepare Draft (Dev)</button>{/if}
        {/snippet}
      </Composer>
      {#if error}<p class="send-err">{error}</p>{/if}
      {/if}
      {/if}
    </div>
  </section>
{/if}

{#if menu}<Menu {...menu} onclose={() => (menu = null)} />{/if}

<style>
  .earlier-drafts { margin: var(--sp-1) 0; }
  .earlier-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1); margin-top: var(--sp-1); }
  .earlier-drafts pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; max-height: 10vh; overflow: auto; margin: var(--sp-1) 0; }
  @media (max-height: 600px) {
    .locked .earlier-drafts pre { max-height: 1lh; }
    .locked .transcript { padding-top: 0; padding-bottom: 0; }
    .locked .dock { max-height: 100%; overflow-y: auto; }
  }
  .chat { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .grow { flex: 1; }
  header { display: flex; align-items: center; gap: var(--sp-3); height: var(--header-h); padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  h1 { display: flex; align-items: center; gap: 6px; font-size: var(--text-m); font-weight: var(--weight-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; cursor: default; }
  .kind { color: var(--muted); display: flex; align-items: center; justify-content: center; width: 16px; }
  .rename { font-weight: var(--weight-strong); min-width: 320px; }
  .state { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: var(--text-s); flex: none; }
  .state.working { color: var(--accent); }

  .transcript.hide { display: none; }
  .transcript { flex: 1; overflow-y: auto; padding: var(--sp-5) var(--sp-5) var(--sp-6); }
  .column { max-width: var(--content-w); margin: 0 auto; }
  article { margin: 0 0 var(--sp-5); line-height: 1.6; }
  /* Long chats: the browser skips layout and paint for older messages while they are off screen. The latest stay real, so the bottom is exact. */
  article.lazy { content-visibility: auto; contain-intrinsic-size: auto 120px; }
  /* A person's message: a right-aligned bubble, as in Amp. */
  /* Tinted with the theme's accent, and a soft glow of it at the top left, as Amp's are. */
  article.user { width: fit-content; max-width: 85%; margin-left: auto; box-sizing: border-box; background: radial-gradient(ellipse 70% 400px at 25% 20%, color-mix(in srgb, var(--accent) 8%, transparent), transparent) var(--bg-user); border: 1px solid var(--rule); border-radius: var(--radius-l); padding: var(--sp-2) var(--sp-4); }
  article.user .md :global(pre) { background: var(--bg); }
  article.user { position: relative; }
  article.assistant.source { padding-left: var(--sp-3); border-left: 2px solid var(--c, var(--accent)); }
  .src-tag { margin: 0 0 var(--sp-1); color: var(--muted); font-size: var(--text-xs); line-height: 1.4; }
  .edit-btn { position: absolute; top: var(--sp-1); right: var(--sp-1); height: auto; padding: 1px 6px; font-size: var(--text-s); color: var(--muted); background: none; border-color: transparent; opacity: 0; }
  article.user:hover .edit-btn, .edit-btn:focus-visible { opacity: 1; }
  .edit-btn:hover { color: var(--fg); }
  textarea.edit { display: block; width: 100%; box-sizing: border-box; min-height: 44px; max-height: 40vh; field-sizing: content; resize: none; line-height: 1.5; background: var(--bg); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); padding: var(--sp-2); }
  .edit-actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-2); }
  .att { max-width: 320px; max-height: 240px; display: block; margin: var(--sp-1) 0 var(--sp-2); border: 1px solid var(--rule); border-radius: var(--radius-m); }
  .turn { margin: 0 0 var(--sp-5); }
  .turn.lazy { content-visibility: auto; contain-intrinsic-size: auto 160px; }
  .turn > article { margin-bottom: var(--sp-3); }
  .turn > article:last-child { margin-bottom: 0; }
  .work { margin: 0 0 var(--sp-3); }
  .work > summary { list-style: none; display: flex; align-items: center; gap: var(--sp-2); color: var(--muted); font-size: var(--text-s); cursor: pointer; }
  .work > summary::-webkit-details-marker { display: none; }
  .work > summary:hover { color: var(--fg); }
  .work > summary .rule { flex: 1; min-width: var(--sp-5); border-top: 1px solid var(--rule); }
  .work > summary .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 75%; }
  .work > summary :global(.icon) { flex: none; color: var(--faint); transition: transform 0.12s; }
  .work[open] > summary :global(.icon) { transform: rotate(90deg); }
  .work-body { margin-top: var(--sp-3); }
  .work-body > :global(.md) { margin: 0 0 var(--sp-3); }
  .sub { margin: 0 0 var(--sp-3); }
  .sub > summary { list-style: none; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: var(--text-m); cursor: pointer; }
  .sub > summary::-webkit-details-marker { display: none; }
  .sub > summary:hover { color: var(--fg); }
  .sub > summary :global(.icon) { color: var(--faint); transform: rotate(90deg); transition: transform 0.12s; }
  .sub[open] > summary :global(.icon) { transform: rotate(-90deg); }
  .sub.quiet > summary { color: var(--faint); font-size: var(--text-s); }
  .sub-body { margin: var(--sp-1) 0 0 var(--sp-3); padding-left: var(--sp-3); border-left: 1px solid var(--rule); }
  /* A message nobody typed: one quiet row, as in Amp; open, its text in a box below. */
  .event { margin: 0 0 var(--sp-3); }
  .event > summary { list-style: none; display: flex; align-items: baseline; gap: 0.25em; min-width: 0; color: var(--muted); cursor: pointer; }
  .event > summary::-webkit-details-marker { display: none; }
  .event > summary:hover { color: var(--fg); }
  .event > summary .label { white-space: nowrap; }
  .event > summary .detail, .event > summary .md { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .event > summary :global(.icon) { flex: none; align-self: center; color: var(--faint); transform: rotate(90deg); transition: transform 0.12s; }
  .event[open] > summary :global(.icon) { transform: rotate(-90deg); }
  .event-body { margin-top: var(--sp-2); max-height: 60vh; overflow-y: auto; padding: var(--sp-2) var(--sp-3); background: var(--bg-subtle); border: 1px solid var(--rule); border-radius: var(--radius-m); color: var(--muted); }
  .event-body .quiet { margin-top: var(--sp-3); padding-top: var(--sp-2); border-top: 1px solid var(--rule); color: var(--faint); font-size: var(--text-s); }
  .day { display: flex; align-items: center; gap: var(--sp-3); margin: 0 0 var(--sp-5); color: var(--muted); font-size: var(--text-s); }
  .day::before, .day::after { content: ''; flex: 1; border-top: 1px solid var(--rule); }
  .catchup { margin: var(--sp-5) 0 0; padding-top: var(--sp-4); color: var(--muted); }
  .catchup::before { content: ''; display: block; width: 40px; border-top: 1px solid var(--rule-strong); margin-bottom: var(--sp-4); }
  .cu-head { display: flex; align-items: baseline; gap: var(--sp-2); margin-bottom: var(--sp-2); }
  .cu-head h2 { font-size: var(--text-m); font-weight: var(--weight-medium); color: var(--fg); }
  .cu-note { margin-left: auto; font-size: var(--text-s); color: var(--faint); }
  .cu-head .icon { width: 22px; height: 22px; align-self: center; }
  .catchup .md { color: var(--fg); }
  .back-conv { height: 24px; padding: 0 var(--sp-2); font-size: var(--text-s); color: var(--muted); }
  .work-toggle { color: var(--muted); }
  .thinking { margin: var(--sp-1) 0 var(--sp-2); }
  .thinking summary { list-style: none; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: var(--text-s); cursor: pointer; }
  .thinking summary::-webkit-details-marker { display: none; }
  .thinking summary :global(.icon) { color: var(--faint); transition: transform 0.12s; }
  .thinking[open] summary :global(.icon) { transform: rotate(90deg); }
  .thinking > .md { margin: var(--sp-2) 0 0 18px; color: var(--muted); font-size: var(--text-s); }
  .note { margin: var(--sp-2) 0 0; color: var(--muted); font-size: var(--text-s); }
  .placeholder, .thinking-now { display: flex; align-items: center; gap: var(--sp-2); color: var(--muted); margin: 0; }
  .placeholder { justify-content: center; padding-top: 20vh; }
  .thinking-now { font-size: var(--text-s); }

  .dock { flex: none; padding: 0 var(--sp-5) var(--sp-4); }
  .reader-error { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--sp-2); margin-top: 0; margin-bottom: 0; overflow-wrap: anywhere; }
  .reader-error button { flex: none; }
  /* Height 0, so the button floats over the transcript's foot without moving the composer. */
  .jump-row { position: relative; height: 0; }
  .reading .jump-row { height: 36px; }
  .nav-pill { position: absolute; right: 0; bottom: var(--sp-2); display: flex; align-items: center; border: 1px solid var(--rule-strong); border-radius: 999px; background: var(--bg-raised); }
  .nav-sep { width: 1px; height: 14px; background: var(--rule-strong); }
  .jump { position: relative; width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: none; color: var(--muted); }
  .jump:hover { color: var(--fg); background: var(--hover); }
  /* A prompt the outline jumped to pulses once, as in Amp. */
  article.user:global([data-pulse]) { animation: prompt-pulse 1.2s ease-out; }
  /* Drawn inside the bubble: older turns (content-visibility) clip paint outside their box. */
  @keyframes prompt-pulse { from { border-color: var(--accent); box-shadow: inset 0 0 0 2px var(--accent-soft); } to { box-shadow: inset 0 0 0 2px transparent; } }
  .jump-dot { position: absolute; top: 1px; right: 1px; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
  .day.new { color: var(--accent); }
  .day.new::before, .day.new::after { border-top-color: color-mix(in srgb, var(--accent) 40%, transparent); }
  /* Pulled up into the post's bottom margin, so the gap to the next post stays the same. */
  .post-foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1); margin: calc(var(--sp-2) - var(--sp-5)) 0 var(--sp-5); }
  .post-foot.mine { justify-content: flex-end; }
  .reaction { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border: 1px solid var(--rule); border-radius: 999px; font-size: var(--text-s); color: var(--muted); }
  .edited { color: var(--faint); font-size: var(--text-s); font-style: italic; }
  .dock > :global(*) { max-width: var(--content-w); margin-left: auto; margin-right: auto; box-sizing: border-box; }
  .dialog { margin-bottom: var(--sp-2); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); background: var(--bg-raised); }
  .dialog.requested { border-color:var(--accent); }
  .dialog .q { margin: 0 0 var(--sp-2); font-weight: var(--weight-strong); }
  .dialog .md { margin-bottom: var(--sp-3); }
  /* Dialog content must be readable without a hidden scrollbar: wrap long lines, cap the height. */
  .dialog .md :global(pre) { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow-y: auto; }
  .human { margin-left: var(--sp-2); padding: 1px 6px; border-radius: 4px; font-weight: var(--weight-medium); font-size: var(--text-xs); color: var(--accent); background: var(--accent-soft); }
  .choices { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
  .choices form { display: contents; }
  .choices input { flex: 1; min-width: 200px; }
  .queued { list-style: none; padding: 0; margin-bottom: var(--sp-2); display: flex; flex-direction: column; gap: var(--sp-1); }
  .queued li { display: flex; align-items: center; gap: var(--sp-2); padding: 2px 2px 2px var(--sp-3); border: 1px dashed var(--rule-strong); border-radius: var(--radius-m); font-size: var(--text-s); }
  .queued .tag { color: var(--muted); font-size: var(--text-s); flex: none; border: 0; background: none; padding: 0 2px; height: auto; }
  .queued .tag:hover { color: var(--fg); }
  .queued input.text { font: inherit; }
  .queued .text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .replies { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); margin-bottom: var(--sp-2); }
  .replies button { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
  .replies button:hover { color: var(--fg); }
  .send-err { margin: var(--sp-2) auto 0; color: var(--danger); font-size: var(--text-s); }

  .compact .transcript { padding: var(--sp-2) var(--sp-3); font-size: var(--text-s); }
  .compact .dock { padding: 0 var(--sp-3); }
</style>
