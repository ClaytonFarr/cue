<script lang="ts" module>
  /** One of the person's own prompts in the chat: its message ID, one line of its text, and when it was sent. */
  export type OutlineEntry = { id: string; text: string; at?: string };
</script>

<script lang="ts">
  import Icon from './Icon.svelte';

  /**
   * Amp's Conversation Outline: a list of the person's prompts beside the jump button. The prompt nearest the
   * transcript's middle is current; prompts in view show in full color. A click jumps to a prompt and keeps the list open.
   * Prompts are found in the transcript by `data-prompt`, in the same order as `entries`.
   */
  let { entries, scroller, loading = false, onjump }: { entries: OutlineEntry[]; scroller?: HTMLElement; loading?: boolean; onjump: (id: string) => void } = $props();

  let open = $state(false);
  let active = $state<string | null>(null);
  let seen = $state<Set<string>>(new Set());
  let hovered = $state<string | null>(null);
  let now = $state(Date.now());
  let btn: HTMLButtonElement | undefined = $state();
  let root: HTMLElement | undefined = $state();
  let list: HTMLElement | undefined = $state();

  /**
   * The prompt nearest the middle is current; prompts that touch the view are in view. Long chats skip layout of
   * off-screen turns, and reading a bubble's box there forces it, so the binary search reads only each turn's own box
   * (sized without layout), then reads bubbles for the turns in view and one on each side.
   */
  function track() {
    if (!scroller) return;
    const all = [...scroller.querySelectorAll<HTMLElement>('[data-prompt]')];
    if (!all.length) return;
    const v = scroller.getBoundingClientRect();
    const mid = v.top + v.height / 2;
    const turnOf = (i: number) => (all[i].parentElement ?? all[i]).getBoundingClientRect();
    // First prompt whose turn reaches into the view (turns follow each other down the page).
    let lo = 0, hi = all.length - 1, first = all.length;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (turnOf(m).bottom >= v.top) (first = m), (hi = m - 1);
      else lo = m + 1;
    }
    let last = Math.max(0, first - 1);
    while (last + 1 < all.length && turnOf(last + 1).top <= v.bottom) last++;
    last = Math.min(all.length - 1, last + 1);
    let best = 0, bd = Infinity;
    const vis = new Set<string>();
    for (let i = Math.max(0, first - 1); i <= last; i++) {
      const r = all[i].getBoundingClientRect();
      const d = Math.abs(r.top + r.height / 2 - mid);
      if (d < bd) (bd = d), (best = i);
      if (r.bottom >= v.top && r.top <= v.bottom) vis.add(all[i].dataset.prompt!);
    }
    active = all[best].dataset.prompt!;
    if (vis.size !== seen.size || [...vis].some((x) => !seen.has(x))) seen = vis;
  }

  // Track only while open: scrolling, resizing and content that settles or loads (the older prompts of a long chat).
  $effect(() => {
    if (!open || !scroller) return;
    void entries.length;
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(track);
    };
    const sc = scroller;
    sc.addEventListener('scroll', on, { passive: true });
    const ro = new ResizeObserver(on);
    ro.observe(sc);
    if (sc.firstElementChild) ro.observe(sc.firstElementChild);
    track();
    const clock = setInterval(() => (now = Date.now()), 30_000);
    return () => {
      cancelAnimationFrame(raf);
      sc.removeEventListener('scroll', on);
      ro.disconnect();
      clearInterval(clock);
    };
  });

  // Keep the current prompt in the middle of the list, as Amp does, unless the pointer rests on an entry.
  $effect(() => {
    void entries.length; // older prompts added above, when a long chat's full history arrives
    if (!open || hovered || !active || !list) return;
    const el = list.querySelector<HTMLElement>(`[data-entry="${CSS.escape(active)}"]`);
    if (el) list.scrollTop = el.offsetTop - (list.clientHeight - el.offsetHeight) / 2;
  });

  // Escape or a press outside closes it.
  $effect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !root?.contains(e.target as Node) && close(false);
    // Escape in another field or menu belongs to it; the outline closes on Escape from itself or the page.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement;
      if (!root?.contains(t) && t.closest?.('input, textarea, select, [contenteditable], .menu, [role="menu"], dialog')) return;
      e.preventDefault();
      close(Boolean(root?.contains(document.activeElement)));
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key);
    };
  });

  function close(refocus: boolean) {
    open = false;
    hovered = null;
    if (refocus) btn?.focus();
  }

  function toggle() {
    if (open) return close(false);
    now = Date.now();
    open = true;
  }

  const entryButtons = () => [...(list?.querySelectorAll<HTMLButtonElement>('button[data-entry]') ?? [])];

  /** From the button, ArrowDown or Tab goes into the list, at the current prompt. */
  function btnKey(e: KeyboardEvent) {
    if (!open || !(e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.key === 'Tab' && !e.shiftKey))) return;
    const bs = entryButtons();
    const to = bs.find((b) => b.dataset.entry === active) ?? bs.at(-1);
    if (!to) return;
    e.preventDefault();
    to.focus();
  }

  function listKey(e: KeyboardEvent) {
    const bs = entryButtons();
    const i = bs.indexOf(document.activeElement as HTMLButtonElement);
    const j = e.key === 'ArrowDown' ? Math.min(bs.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault();
    bs[j]?.focus();
  }

  function ago(at?: string) {
    const s = at ? (now - Date.parse(at)) / 1000 : NaN;
    if (!(s >= 0)) return '';
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }
</script>

<div class="outline-root" bind:this={root}>
  <button
    bind:this={btn}
    class="nav-btn"
    class:open
    aria-label={open ? 'Close Conversation Outline' : 'Open Conversation Outline'}
    aria-expanded={open}
    aria-controls="conversation-outline"
    title="Conversation Outline"
    onclick={toggle}
    onkeydown={btnKey}><Icon name="list" size={14} /></button>
  {#if open}
    <nav id="conversation-outline" class="outline" aria-label="Conversation Outline" onmouseleave={() => (hovered = null)}>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="list" bind:this={list} onkeydown={listKey}>
        {#if loading}<p class="loading" data-outline-loading><span class="spinner"></span>Loading earlier prompts</p>{/if}
        {#each entries as e (e.id)}
          <button
            data-entry={e.id}
            class:on={hovered ? hovered === e.id : active === e.id || seen.has(e.id)}
            aria-current={active === e.id ? 'location' : undefined}
            onmouseenter={() => (hovered = e.id)}
            onclick={() => onjump(e.id)}><span class="text">{e.text}</span>{#if e.at}<span class="ago">{ago(e.at)}</span>{/if}</button>
        {/each}
      </div>
    </nav>
  {/if}
</div>

<style>
  .outline-root { display: contents; }
  .nav-btn { width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: none; color: var(--muted); }
  .nav-btn:hover, .nav-btn.open { color: var(--fg); background: var(--hover); }
  /* Above the pill, right-aligned, as Amp's popover. */
  .outline { position: absolute; right: -1px; bottom: calc(100% + 8px); z-index: 20; width: max-content; max-width: min(22rem, calc(100vw - 2rem)); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-l); box-shadow: var(--shadow-pop); overflow: hidden; }
  .list { position: relative; display: flex; flex-direction: column; gap: 2px; max-height: min(50svh, 24rem); overflow-y: auto; padding: var(--sp-1); scrollbar-width: none; }
  .list::-webkit-scrollbar { display: none; }
  .list button { display: flex; align-items: center; gap: var(--sp-2); width: 100%; height: auto; min-height: 30px; padding: 0 var(--sp-2); border: 0; border-radius: var(--radius-s); background: none; text-align: left; font-size: var(--text-s); color: var(--muted); }
  .list button.on { color: var(--fg); }
  .list button:hover, .list button:focus-visible { background: var(--hover); outline: none; }
  .list button:focus-visible { box-shadow: inset 0 0 0 1px var(--accent); }
  .text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ago { flex: none; font-size: var(--text-xs); color: var(--faint); font-variant-numeric: tabular-nums; }
  .loading { display: flex; align-items: center; gap: var(--sp-2); margin: 0; padding: var(--sp-1) var(--sp-2); font-size: var(--text-s); color: var(--muted); }
</style>
