<script lang="ts">
  import { reopened } from '../lib/keep.ts';
  import { ago, api, store } from '../lib/api.ts';
  import { showError } from '../lib/dialog.svelte.ts';
  import { wire, type Attachment } from '../lib/files.ts';
  import { loadPuck, puck } from '../lib/puck.svelte.ts';
  import ChatView from './ChatView.svelte';
  import Composer from './Composer.svelte';
  import Icon from './Icon.svelte';
  import AgentModelPicker from './AgentModelPicker.svelte';

  /**
   * Puck, the orchestrator of orchestrators: its own look, with the avatar picked in Amp. Opening it starts a new,
   * topic-sized conversation; pinned ones show as cards under the composer, and past ones are hidden until asked for.
   */
  let { conversation, sourceMessage, onopen }: { conversation: string | null; sourceMessage?: string; onopen: (id: string | null, replace?: boolean) => void } = $props();

  type Conversation = { id: string; title: string; updatedAt: string; pinned: boolean };
  let past = $state<Conversation[]>([]);
  let showPast = $state(false);
  let showOlder = $state(reopened('puck:older'));
  let text = $state(store.get('puck:new') ?? '');
  let files = $state<Attachment[]>([]);
  let busy = $state(false);
  let error = $state<string | null>(null);
  $effect(() => store.set('puck:new', text));
  loadPuck();
  // Only the latest read lands: refreshes overlap (focus on the click that pins, then the pin's own refresh).
  let reads = 0;
  const refresh = () => {
    const n = ++reads;
    api<Conversation[]>('puck').then((r) => n === reads && (past = r)).catch(() => {});
  };
  $effect(() => {
    void conversation;
    refresh();
  });

  // As in Amp's Puck list: pinned first, then conversations active in the last 72 hours; older ones fold away.
  const IDLE = 72 * 3600_000;
  const pinned = $derived(past.filter((p) => p.pinned));
  const recent = $derived(past.filter((p) => !p.pinned && (p.id === conversation || Date.now() - Date.parse(p.updatedAt) < IDLE)));
  const older = $derived(past.filter((p) => !p.pinned && !recent.includes(p)));
  const current = $derived(past.find((p) => p.id === conversation));

  async function togglePin(p: Conversation) {
    const v = !p.pinned;
    past = past.map((x) => (x.id === p.id ? { ...x, pinned: v } : x));
    try {
      await api(`chats/${p.id}/pin`, { pinned: v });
    } catch (e: any) {
      showError(e.message);
    }
    refresh();
  }

  async function start() {
    if (!text.trim() || busy) return;
    busy = true;
    error = null;
    try {
      const r = await api<{ id: string }>('puck', { text: text.trim(), attachments: wire(files) });
      text = '';
      files = [];
      // The same conversation, now with its ID: replace the entry, so Back does not show an empty composer.
      onopen(r.id, true);
    } catch (e: any) {
      error = e.message;
    } finally {
      busy = false;
    }
  }
</script>

{#snippet item(p: Conversation)}
  <li class="item">
    <button class="row" class:selected={p.id === conversation} onclick={() => onopen(p.id)}>
      <span class="label">{p.title}</span>
      <span class="meta">{#if p.pinned}<Icon name="pin" size={12} />{:else}{ago(p.updatedAt)}{/if}</span>
    </button>
    <button class="icon pin" onclick={() => togglePin(p)} aria-label="{p.pinned ? 'Unpin' : 'Pin'} {p.title}" title={p.pinned ? 'Unpin' : 'Pin'}><Icon name="pin" size={14} /></button>
  </li>
{/snippet}

<!-- The client gets no pin updates from Amp, so read the list again on return (another app: focus; another tab: visibility). -->
<svelte:window onfocus={refresh} />
<svelte:document onvisibilitychange={() => document.visibilityState === 'visible' && refresh()} />

<div class="puck" class:with-past={showPast}>
  {#if showPast}
    <aside>
      <div class="pane-head"><h2>Past Conversations</h2></div>
      <ul>
        {#each [...pinned, ...recent] as p (p.id)}{@render item(p)}{/each}
        {#if older.length}
          <li><button class="row older" aria-expanded={showOlder} data-keep="puck:older" onclick={() => (showOlder = !showOlder)}><Icon name="chevron" size={12} /><span class="label">Older</span><span class="meta">{older.length}</span></button></li>
          {#if showOlder}{#each older as p (p.id)}{@render item(p)}{/each}{/if}
        {/if}
        {#if !past.length}<li class="empty">No past conversations</li>{/if}
      </ul>
    </aside>
  {/if}
  <div class="pane">
    <header>
      <span class="mark">{#if puck.settings}<img src={puck.settings.avatar.thumbnail} alt="" />{:else}<Icon name="puck" />{/if}Puck</span>
      {#if conversation}<span class="crumb">{current?.title ?? ''}</span>{/if}
      <span class="grow"></span>
      {#if current}<button class="ghost" class:on={current.pinned} aria-pressed={current.pinned} onclick={() => togglePin(current)}><Icon name="pin" />{current.pinned ? 'Pinned' : 'Pin'}</button>{/if}
      {#if conversation}<button class="ghost" onclick={() => onopen(null)}><Icon name="compose" />New Conversation</button>{/if}
      <button class="ghost" class:on={showPast} aria-pressed={showPast} onclick={() => (showPast = !showPast)}><Icon name="history" />Past Conversations</button>
    </header>
    <div class="main">
      {#if conversation}
        {#key conversation}<ChatView id={conversation} {sourceMessage} fallbackTitle={current?.title} />{/key}
      {:else}
        <div class="start">
          <div class="avatar">{#if puck.settings}<img src={puck.settings.avatar.image} alt="Puck" />{/if}</div>
          <Composer bind:text bind:files tall autofocus placeholder="Ask Puck" label={busy ? 'Starting…' : 'Start'} disabled={!text.trim() || busy} onsubmit={start} voiceTarget={{ kind: 'puck', thread: null, title: 'Puck' }} onvoicethread={(id) => onopen(id, true)}>
            {#snippet tools()}<AgentModelPicker kind="puck" />{/snippet}
          </Composer>
          {#if error}<p class="notice">{error}</p>{/if}
          {#if pinned.length}
            <section class="pins" aria-label="Pinned conversations">
              <h2 class="section-label">Pinned</h2>
              <div class="cards">
                {#each pinned as p (p.id)}
                  <button class="card" onclick={() => onopen(p.id)}><span class="t">{p.title}</span><span class="m">{ago(p.updatedAt)}</span></button>
                {/each}
              </div>
            </section>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  /* Puck's look: a shade of the theme's accent fills the view. A person's messages, chips, table heads, code and selected
     rows take the page color, so they stand out on it. Past conversations sit in a left pane, like a Space's chats. */
  .puck { --bg-subtle: var(--bg-raised); --selected: var(--bg-raised); --bg-user: var(--bg-raised); --code-bg: var(--bg-raised); display: grid; grid-template-columns: 1fr; height: 100%; min-height: 0; background: var(--puck-bg); }
  /* On the page-colored composer and messages, attached files and code take Puck's shade instead. */
  .puck :global(.files li), .puck :global(article.user .md pre) { background: var(--puck-bg); }
  .puck.with-past { grid-template-columns: 240px 1fr; }
  .puck :global(.chat header) { display: none; }
  .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  header { display: flex; align-items: center; gap: var(--sp-3); height: var(--header-h); padding: 0 var(--sp-3) 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2)); border-bottom: 1px solid var(--rule); box-sizing: border-box; flex: none; }
  .mark { display: flex; align-items: center; gap: 6px; font-weight: var(--weight-medium); color: var(--accent); flex: none; }
  .mark img { height: 22px; width: 22px; object-fit: contain; }
  .crumb { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .crumb::before { content: '/'; margin-right: var(--sp-3); color: var(--faint); }
  header .ghost.on { color: var(--accent); background: var(--bg-raised); }
  .grow { flex: 1; }
  .main { flex: 1; min-height: 0; min-width: 0; box-sizing: border-box; overflow-y: auto; }
  .start { max-width: var(--content-w); margin: 0 auto; padding: 10vh var(--sp-5) var(--sp-6); }
  /* The avatar keeps its space while it loads, so the composer does not jump. */
  .avatar { height: 160px; display: flex; justify-content: center; margin-bottom: var(--sp-5); }
  .avatar img { height: 100%; width: auto; object-fit: contain; }
  .notice { margin-top: var(--sp-3); }
  .pins { margin-top: var(--sp-5); }
  .pins h2 { margin: 0 0 var(--sp-2); padding: 0; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: var(--sp-2); }
  .card { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; height: auto; padding: var(--sp-2) var(--sp-3); border: 1px solid var(--rule); border-radius: var(--radius-m); background: none; text-align: left; min-width: 0; }
  .card:hover { background: var(--hover); }
  .card .t { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card .m { color: var(--faint); font-size: var(--text-xs); }
  aside { border-right: 1px solid var(--rule); overflow-y: auto; padding: 0 var(--sp-2) var(--sp-3); min-height: 0; }
  .pane-head { display: flex; align-items: center; height: var(--header-h); margin: 0 calc(-1 * var(--sp-2)) var(--sp-2); padding: 0 var(--sp-4); border-bottom: 1px solid var(--rule); box-sizing: border-box; }
  .pane-head h2 { font-size: var(--text-m); font-weight: var(--weight-medium); }
  ul { list-style: none; margin: 0; padding: 0; }
  /* The pin button takes the time's place on hover, as in Amp's Puck list. */
  .item { position: relative; }
  .item .pin { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); width: 24px; height: 24px; opacity: 0; }
  .item:hover .pin, .item .pin:focus-visible { opacity: 1; }
  .item:hover .meta { visibility: hidden; }
  .older { color: var(--muted); }
  .older :global(.icon) { transition: transform 0.12s; }
  .older[aria-expanded='true'] :global(.icon) { transform: rotate(90deg); }
  .empty { height: 28px; display: flex; align-items: center; padding: 0 var(--sp-2); color: var(--faint); font-size: var(--text-s); }
  @media (max-width: 700px) {
    .puck.with-past { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
    aside { max-height: 30vh; border-right: 0; border-bottom: 1px solid var(--rule); }
    header { height: auto; min-height: var(--header-h); flex-wrap: wrap; gap: var(--sp-1); padding: var(--sp-1) var(--sp-2); }
    .crumb { flex: 1 1 120px; }
    .grow { display: none; }
  }
</style>
