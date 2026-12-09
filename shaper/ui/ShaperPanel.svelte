<script lang="ts">
  import { ago, api, store } from '../../ui/lib/api.ts';
  import { startPicking, type PickedElement } from './picker.ts';
  import ChatRecord from './ChatRecord.svelte';

  /** The editor: its own full window (or tab), opened from Settings > Edit App. */
  let { tick }: { tick: number } = $props();

  let engines = $state<{ id: string; label: string; ok: boolean; detail: string }[]>([]);
  let newEngine = $state(store.get('shaper:engine') ?? 'claude');
  $effect(() => store.set('shaper:engine', newEngine));
  $effect(() => {
    api('shaper/engines').then((r) => (engines = r)).catch(() => {});
  });
  const engineLabel = (id: string) => engines.find((e) => e.id === id)?.label ?? (id === 'amp' ? 'Amp' : id);

  async function setEngine(engine: string) {
    if (!sel) return;
    error = null;
    try {
      await api(`shaper/drafts/${sel.id}/engine`, { engine });
      await load();
    } catch (e: any) {
      error = e.message;
    }
  }
  /** Drafts from before the engines ran on Amp threads; their chat opens in the main window. */
  const ampChat = (id: string | null) => (id?.startsWith('T-') ? `/?chat=${id}` : null);

  let drafts = $state<any[]>([]);
  let deploy = $state<any>(null);
  // The selected draft lives in the URL, so Settings can open a given draft and a reload after a deploy keeps it.
  let selectedId = $state<string | null>(new URLSearchParams(location.search).get('draft'));
  $effect(() => {
    const u = new URL(location.href);
    if (selectedId) u.searchParams.set('draft', selectedId);
    else u.searchParams.delete('draft');
    window.history.replaceState(null, '', u);
  });
  let text = $state(store.get('shaper:text') ?? '');
  let items = $state<string[]>([]);
  let elements = $state<PickedElement[]>([]);
  let images = $state<{ mediaType: string; data: string; url: string }[]>([]);
  let picking = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let frame: HTMLIFrameElement | undefined = $state();
  let stopPick: (() => void) | null = null;
  let sentAt: { draftId: string; at: number } | null = null;

  const openDrafts = $derived(drafts.filter((d) => d.state === 'open' || d.state === 'shipping'));
  const history = $derived(drafts.filter((d) => d.state === 'shipped' || d.state === 'discarded').reverse());
  const sel = $derived(openDrafts.find((d) => d.id === selectedId) ?? null);
  const src = $derived(sel ? (sel.preview === 'running' ? `/preview/${sel.id}/?embedded=1` : null) : '/?embedded=1');

  async function load() {
    try {
      const r = await api('shaper/drafts');
      drafts = r.drafts;
      deploy = r.deploy;
    } catch (e: any) {
      error = e.message;
    }
  }
  $effect(() => {
    void tick;
    load();
  });
  $effect(() => store.set('shaper:text', text));
  $effect(() => {
    const id = selectedId;
    api('shaper/select', { id }).catch(() => {});
  });

  async function send() {
    const all = [...items, text.trim()].filter(Boolean);
    if (!all.length && !elements.length && !images.length) return;
    busy = true;
    error = null;
    try {
      const r = await api('shaper/requests', {
        draftId: sel?.id ?? null,
        engine: sel ? undefined : newEngine,
        items: all,
        elements,
        images: images.map(({ mediaType, data }) => ({ mediaType, data })),
      });
      items = [];
      text = '';
      elements = [];
      images = [];
      selectedId = r.draftId;
      sentAt = { draftId: r.draftId, at: Date.now() };
      await load();
    } catch (e: any) {
      error = e.message;
    } finally {
      busy = false;
    }
  }

  function keydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function addItem() {
    if (text.trim()) items.push(text.trim());
    text = '';
  }

  function paste(e: ClipboardEvent) {
    for (const f of e.clipboardData?.files ?? []) {
      if (!f.type.startsWith('image/')) continue;
      e.preventDefault();
      const r = new FileReader();
      r.onload = () => {
        const url = String(r.result);
        images.push({ mediaType: f.type, data: url.split(',')[1], url });
      };
      r.readAsDataURL(f);
    }
  }

  function togglePick() {
    if (picking) return stopPick?.();
    if (!frame) return;
    try {
      stopPick = startPicking(
        frame,
        (el) => elements.push(el),
        () => ((picking = false), (stopPick = null)),
      );
      picking = true;
    } catch (e: any) {
      error = e.message;
    }
  }

  /** Loop time: request sent to the first hot update in the preview (Vite logs it with console.debug). */
  function frameLoaded() {
    const w = frame?.contentWindow as any;
    if (!w?.console) return;
    const orig = w.console.debug.bind(w.console);
    w.console.debug = (...args: any[]) => {
      if (sentAt && typeof args[0] === 'string' && args[0].includes('[vite] hot updated') && sel?.id === sentAt.draftId) {
        api('shaper/loop', { draft: sentAt.draftId, firstPreviewUpdateMs: Date.now() - sentAt.at }).catch(() => {});
        sentAt = null;
      }
      orig(...args);
    };
  }

  async function act(path: string, confirmText?: string) {
    if (!sel || (confirmText && !confirm(confirmText))) return;
    error = null;
    try {
      const r = await api(`shaper/drafts/${sel.id}/${path}`, {});
      if (r?.result) error = r.result;
      await load();
    } catch (e: any) {
      error = e.message;
    }
  }

  let snaps = $state<{ covers: string; snapshots: any[] } | null>(null);
  async function loadSnaps(e: Event) {
    if (!(e.currentTarget as HTMLDetailsElement).open || !sel) return;
    snaps = await api(`shaper/drafts/${sel.id}/snapshots`).catch((x) => ((error = x.message), null));
  }

  async function retryFolder(id: string) {
    await api(`shaper/drafts/${id}/retry-folder`, {}).catch((e) => (error = e.message));
    await load();
  }
</script>

<section class="shaper">
  <div class="bar">
    <select bind:value={selectedId} aria-label="Draft">
      <option value={null}>New Draft</option>
      {#each openDrafts as d (d.id)}
        <option value={d.id}>{d.name} · {ago(d.createdAt)} · {d.ahead} commits{d.behind ? ` · ${d.behind} behind` : ''}</option>
      {/each}
    </select>
    {#if sel}
      {#if sel.state === 'shipping'}
        <button onclick={() => act('stop-ship')}>Stop Ship</button>
      {:else}
        <button onclick={() => act('ship')} disabled={sel.working}>Ship</button>
        <button onclick={() => act('catch-up')} disabled={sel.working || !sel.behind}>Catch Up</button>
        <button onclick={() => act('preview/restart')}>Restart Preview</button>
        <button onclick={() => act('discard', `Discard “${sel.name}”? Its branch and snapshots are kept.`)}>Discard</button>
      {/if}
    {/if}
    <span class="grow"></span>
    {#if sel}
      <label class="eng">Engine
        <select value={sel.engine} onchange={(e) => setEngine(e.currentTarget.value)} disabled={sel.working || sel.state === 'shipping' || sel.engine === 'amp'}>
          {#if sel.engine === 'amp'}<option value="amp">Amp</option>{/if}
          {#each engines as e (e.id)}<option value={e.id} disabled={!e.ok}>{e.label}{e.ok ? '' : ' (not signed in)'}</option>{/each}
        </select>
      </label>
    {:else}
      <label class="eng">Engine
        <select bind:value={newEngine}>
          {#each engines as e (e.id)}<option value={e.id} disabled={!e.ok}>{e.label} · {e.detail}</option>{/each}
        </select>
      </label>
    {/if}
    <a class="link" href="/">Back to App</a>
  </div>

  {#if deploy?.step || deploy?.error}
    <p class="status" class:err={deploy.error}>{deploy.step ? `Deploy: ${deploy.step}` : `Deploy failed. The current build still runs. ${deploy.error}`}</p>
  {/if}
  {#if sel}
    <p class="status">{sel.state === 'shipping' ? `Shipping: ${sel.ship?.step ?? ''}` : sel.working ? (sel.turnKind === 'fix' ? 'The agent is fixing' : 'The agent is working') : 'Idle'} · {engineLabel(sel.engine)} · preview {sel.preview}</p>
    {#if sel.error}<p class="status err">{sel.error}{#if sel.queue?.length && !sel.working} <button class="link" onclick={() => act('retry')}>Retry</button>{/if}</p>{/if}
  {/if}
  {#if error}<p class="status err">{error}</p>{/if}

  <div class="work">
  <div class="frame">
    {#if src}
      {#key src}<iframe bind:this={frame} {src} title="Preview" onload={frameLoaded}></iframe>{/key}
    {:else if sel}
      <div class="placeholder">
        {#if sel.preview === 'failed'}
          <pre>{sel.previewError}</pre>
          <button onclick={() => act('preview/restart')}>Restart Preview</button>
        {:else}
          <p>Preview {sel.preview === 'stopped' && !sel.chatId ? 'is being set up' : sel.preview}…</p>
        {/if}
      </div>
    {/if}
  </div>

  <div class="side">
  {#if sel?.chatId && !ampChat(sel.chatId)}
    <div class="chat"><ChatRecord draftId={sel.id} {tick} /></div>
  {:else if sel?.chatId}
    <p class="status">This draft's chat is an Amp thread. <a href={ampChat(sel.chatId)} target="cue-main">Open it</a></p>
    <div class="chat"></div>
  {:else}
    <div class="chat"><p class="status">{sel ? 'Starting…' : 'Send a request to start a new draft.'}</p></div>
  {/if}

  <div class="composer">
    {#if items.length || elements.length || images.length || sel?.queue?.length}
      <ul class="chips">
        {#each sel?.queue ?? [] as q (q.id)}
          <li class="queued">Queued: {q.summary} <button class="link" onclick={() => api(`shaper/drafts/${sel.id}/queue/${q.id}/remove`, {}).then(load)}>Remove</button></li>
        {/each}
        {#each items as it, i}
          <li>{it} <button class="link" onclick={() => items.splice(i, 1)} aria-label="Remove note">×</button></li>
        {/each}
        {#each elements as el, i}
          <li title={el.selector}>&lt;{el.selector.split(' > ').at(-1)}&gt; {el.text.slice(0, 40)} <button class="link" onclick={() => elements.splice(i, 1)} aria-label="Remove element">×</button></li>
        {/each}
        {#each images as img, i}
          <li><img src={img.url} alt="Pasted screenshot" /> <button class="link" onclick={() => images.splice(i, 1)} aria-label="Remove screenshot">×</button></li>
        {/each}
      </ul>
    {/if}
    <textarea bind:value={text} onkeydown={keydown} onpaste={paste} rows="3" placeholder={sel ? 'Request for this draft' : 'Request for a new draft'} disabled={sel?.state === 'shipping'}></textarea>
    <div class="actions">
      <button onclick={togglePick} class:on={picking} disabled={!src}>{picking ? 'Picking…' : 'Pick'}</button>
      <button onclick={addItem} disabled={!text.trim()}>Add Note</button>
      <span class="grow"></span>
      {#if sel?.working}<button onclick={() => act('interrupt')}>Interrupt</button>{/if}
      <button class="primary" onclick={send} disabled={busy || sel?.state === 'shipping' || (!text.trim() && !items.length && !elements.length && !images.length)}>
        {sel?.working ? 'Queue' : 'Send'}
      </button>
    </div>
  </div>

  {#if sel}
    {#key sel.id}
      <details class="history" ontoggle={loadSnaps}>
        <summary>Snapshots ({sel.ahead})</summary>
        {#if snaps}
          <p class="muted covers">Each snapshot covers: {snaps.covers}</p>
          <ul>
            {#each snaps.snapshots as c (c.sha)}
              <li title={c.files.join('\n')}>
                <span>{c.subject}</span>
                <span class="muted">{c.merge ? 'merge from main' : `${c.files.length} file${c.files.length === 1 ? '' : 's'}`}{c.interrupted ? ' · interrupted' : ''}{c.conflict ? ' · conflict markers' : ''} · {ago(c.at)}</span>
              </li>
            {/each}
          </ul>
        {/if}
      </details>
    {/key}
  {/if}

  {#if history.length}
    <details class="history">
      <summary>History ({history.length})</summary>
      <ul>
        {#each history as d (d.id)}
          <li>
            <span>{d.name}</span>
            <span class="muted">{d.state} {ago(d.endedAt)}</span>
            {#if ampChat(d.chatId)}<a class="link" href={ampChat(d.chatId)} target="cue-main">Chat</a>{/if}
            {#if d.folderError}<span class="err">Folder not removed: {d.folderError}</span> <button class="link" onclick={() => retryFolder(d.id)}>Retry</button>{/if}
          </li>
        {/each}
      </ul>
    </details>
  {/if}
  </div>
  </div>
</section>

<style>
  .shaper { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .work { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(340px, 1fr); }
  .side { display: flex; flex-direction: column; min-height: 0; border-left: 1px solid var(--rule); }
  .eng { font-size: var(--text-xs); color: var(--muted); display: flex; gap: 6px; align-items: center; }
  .eng select { font: inherit; color: var(--fg); }
  .bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--rule); }
  .bar select { max-width: 260px; font: inherit; }
  .grow { flex: 1; }
  .status { margin: 0; padding: 4px 12px; font-size: var(--text-xs); color: var(--muted); white-space: pre-wrap; max-height: 120px; overflow: auto; }
  .err { color: var(--danger); }
  .frame { min-height: 200px; min-width: 0; }
  iframe { width: 100%; height: 100%; border: 0; display: block; }
  .placeholder { padding: 12px; color: var(--muted); }
  .placeholder pre { font-size: var(--text-xs); white-space: pre-wrap; color: var(--danger); }
  .chat { flex: 1; min-height: 120px; border-bottom: 1px solid var(--rule); overflow: hidden; }
  .composer { padding: 8px 12px; }
  .chips { list-style: none; margin: 0 0 6px; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: var(--text-xs); }
  .chips li { color: var(--muted); }
  .chips img { height: 28px; vertical-align: middle; }
  textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 6px 8px; border: 1px solid var(--rule-strong); border-radius: 4px; background: var(--bg); color: inherit; resize: vertical; }
  .actions { display: flex; gap: 6px; margin-top: 6px; }
  button.on { border-color: var(--accent); color: var(--accent); }
  .history { padding: 4px 12px 10px; font-size: var(--text-s); }
  .history summary { color: var(--muted); cursor: pointer; }
  .history ul { list-style: none; margin: 4px 0 0; padding: 0; max-height: 160px; overflow: auto; }
  .history li { display: flex; gap: 8px; flex-wrap: wrap; }
  .muted { color: var(--muted); }
  .covers { margin: 4px 0; font-size: var(--text-xs); }
</style>
