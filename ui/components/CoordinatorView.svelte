<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { ago, api } from '../lib/api.ts';
  import { orderedWork, type CoordinatorRead } from '../lib/coordinator.ts';
  import { CoordinatorRecovery, topicId, type SavedSource } from '../lib/coordinator-recovery.ts';
  import { CoordinatorOperationIdentity, type OperationDiscovery } from '../lib/coordinator-operations.ts';
  import type { Attachment } from '../lib/files.ts';
  import { onAccessRefused, refuseAccess } from '../lib/access.ts';
  import ChatView from './ChatView.svelte';
  import Composer from './Composer.svelte';
  import OperationRecovery from './OperationRecovery.svelte';

  let { active = true, requestedTopic = null, ontopic }: { active?: boolean; requestedTopic?: string | null; ontopic?: (id: string) => void } = $props();
  let data = $state<CoordinatorRead | null>(null);
  let error = $state('');
  let selected = $state<string | null>(null);
  let home = $state(true);
  let fresh = $state(false);
  let visited = $state<string[]>([]);
  let readers = $state<Record<string, ReturnType<typeof ChatView>>>({});
  let freshComposer = $state<ReturnType<typeof Composer>>();
  let freshRestored = $state(false);
  let draft = $state('');
  let freshFiles = $state<Attachment[]>([]);
  let operations: CoordinatorOperationIdentity | null = null;
  let operationRead = $state<OperationDiscovery | null>(null);
  let operationError = $state('');
  let actionErrors = $state<Record<string, string>>({});
  let currentOperations = $state<Record<string, string | null>>({});
  let preparedVersions = $state<Record<string, {id:string; edits:number; source:number}>>({});
  let sourceVersions = $state<Record<string, number>>({});
  let freshEdits = $state(0);
  let operationBusy = $state(false);
  let draftSources = $state<Record<string, SavedSource | null>>({});
  let operationReading = 0;
  let recovery = $state.raw<CoordinatorRecovery | null>(null);
  let recoveryError = $state('');
  let unavailableTopic = $state('');
  let saved = $state<SavedSource[]>([]);
  let work = $state<CoordinatorRead['work'] | null>(null);
  let evidence = $state<{ id: string; title: string; message?: string } | null>(null);
  let operationPane = $state<string | null>(null);
  let pane = $state<HTMLDialogElement>();
  let narrow = $state(false);
  let returnFocus: HTMLElement | null = null;
  let reading = 0;
  let resuming = 0;
  let stopped = false;
  const rows = $derived(orderedWork(data?.work ?? []));
  const sample = $derived(rows.slice(0, 3));
  const conversations = $derived(orderedWork(data?.conversations ?? []));
  const waiting = $derived(rows.filter(row => row.waitingOnInput === true || row.state === 'error'));
  const unread = $derived(rows.filter(row => row.unread === true).length);
  const open = $derived(Boolean(work || evidence || operationPane));
  const activityTime = (time: string) => Number.isFinite(Date.parse(time)) ? ago(time) : 'Time unavailable';
  $effect(() => {
    const el = pane;
    if (!el) return;
    el.close();
    if (!active) return;
    if (narrow) el.showModal();
    else el.show();
    return () => el.close();
  });

  async function refresh() {
    const n = ++reading;
    try {
      const next = await api<CoordinatorRead>('coordinator');
      if (stopped || n !== reading) return;
      if (data && (data.scope.ownerId !== next.scope.ownerId || data.helperId !== next.helperId)) { purge(); refuseAccess(); return; }
      const first = !data;
      data = next;
      error = '';
      if (first) {
        if (next.scope.kind === 'personal' && next.scope.ownerId && next.helperId) {
          recovery = new CoordinatorRecovery(next, message => recoveryError = message);
          saved = recovery.saved();
          draft = recovery.read('fresh')?.text ?? '';
          draftSources.fresh = recovery.source('fresh');
          operations = new CoordinatorOperationIdentity();
          void readOperations();
        } else recoveryError = 'Verified recovery scope is unavailable. Drafts stay in this tab only.';
        const resume = requestedTopic ?? recovery?.lastTopic;
        if (resume) { lastRequest = resume; void resumeTopic(resume); }
      }
    } catch (e: any) {
      if (stopped || n !== reading) return;
      if ([401, 403, 503].includes(e.status)) { purge(); refuseAccess(); }
      error = e.message;
    }
  }
  function purge() {
    reading++;
    resuming++;
    operationReading++;
    operations?.close(true);
    operations = null;
    operationRead = null;
    operationError = '';
    actionErrors = {};
    currentOperations = {};
    preparedVersions = {};
    sourceVersions = {};
    freshEdits = 0;
    freshFiles = [];
    draftSources = {};
    recovery?.purge();
    recovery = null;
    freshRestored = false;
    saved = [];
    recoveryError = unavailableTopic = '';
    data = null;
    selected = null;
    visited = [];
    readers = {};
    work = null;
    evidence = null;
    operationPane = null;
    draft = '';
    home = true;
    fresh = false;
    returnFocus = null;
  }
  async function resumeTopic(id: string) {
    const attempt = ++resuming;
    if (id === 'fresh') { newTopic(); return; }
    if (topicId(id) && data?.conversations.some(c => c.id === id)) { continueTopic(id); return; }
    try {
      if (!topicId(id)) throw new Error('Invalid topic ID');
      const topic = await api<CoordinatorRead['conversations'][number]>(`coordinator/topics/${id}`);
      if (stopped || attempt !== resuming || !data) return;
      data = { ...data, conversations: [...data.conversations.filter(c => c.id !== id), topic] };
      continueTopic(id);
    } catch (e: any) {
      if (stopped || attempt !== resuming || !data) return;
      pause();
      selected = null;
      fresh = true;
      home = false;
      unavailableTopic = `The requested topic could not be verified: ${e.message}. Its draft was not moved. This fresh draft is not sent.`;
    }
  }
  function unavailable(message: string, status: number | null) {
    if (status === 401 || status === 403) { purge(); error = message; }
    // A transport/source error is not an authorization refusal. Its own reader shows Retry Read.
    // Revalidate owner scope; only a confirmed scope refusal may discard protected context.
    else void refresh();
  }
  onMount(() => {
    const unsubscribe = onAccessRefused(purge);
    refresh();
    const media = matchMedia('(max-width: 900px)');
    const resize = () => narrow = media.matches;
    resize();
    media.addEventListener('change', resize);
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    window.addEventListener('pagehide', pause);
    return () => { pause(); unsubscribe(); stopped = true; reading++; operationReading++; operations?.close(); clearInterval(timer); media.removeEventListener('change', resize); window.removeEventListener('focus', refresh); window.removeEventListener('pagehide', pause); };
  });
  $effect(() => {
    const showing = active;
    untrack(() => { if (!showing) pause(); else if (!home && !fresh && selected) void readers[selected]?.resume(); });
  });
  let lastRequest: string | null = null;
  $effect(() => {
    if (!data || !active || !requestedTopic || requestedTopic === lastRequest) return;
    lastRequest = requestedTopic;
    untrack(() => resumeTopic(requestedTopic!));
  });
  $effect(() => {
    if (!recovery || !freshComposer || freshRestored) return;
    freshComposer.restore(recovery.read('fresh')?.selection ?? null);
    freshRestored = true;
  });
  $effect(() => { if (recovery && freshRestored) recovery.write('fresh', { text: draft, selection: freshComposer?.snapshot() ?? null, place: null }); });
  function close() {
    work = null;
    evidence = null;
    operationPane = null;
    tick().then(() => returnFocus?.isConnected && returnFocus.focus({ preventScroll: true }));
  }
  function focusPane() { tick().then(() => pane?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })); }
  function showWork() {
    returnFocus = document.activeElement as HTMLElement;
    work = orderedWork(data?.work ?? []);
    evidence = null;
    operationPane = null;
    focusPane();
  }
  function inspect(id: string, title: string, message?: string) {
    if (!open) returnFocus = document.activeElement as HTMLElement;
    evidence = { id, title, message };
    operationPane = null;
    focusPane();
  }
  function continueTopic(id: string) {
    resuming++;
    pause();
    if (!visited.includes(id)) visited = [...visited, id];
    selected = id;
    draftSources[id] = recovery?.source(id) ?? null;
    unavailableTopic = '';
    lastRequest = id;
    recovery?.select(id);
    ontopic?.(id);
    home = fresh = false;
    work = null;
    evidence = null;
    operationPane = null;
    tick().then(() => { if (active && selected === id && !home && !fresh) readers[id]?.resume(); });
  }
  function pause() {
    if (fresh && !home) {
      freshComposer?.pause();
      recovery?.write('fresh', { text: draft, selection: freshComposer?.snapshot() ?? null, place: null });
    }
    else if (selected && !home) readers[selected]?.pause();
  }
  function arrive() { resuming++; pause(); home = true; }
  function newTopic() {
    resuming++;
    pause();
    fresh = true;
    home = false;
    operationPane = null;
    unavailableTopic = '';
    lastRequest = 'fresh';
    recovery?.select('fresh');
    ontopic?.('fresh');
    const selection = recovery?.read('fresh')?.selection ?? null;
    tick().then(() => { if (fresh && !home) { freshComposer?.restore(selection); freshComposer?.resume(); } });
  }
  function saveSource() {
    if (!recovery || !evidence?.message) return;
    recovery.toggle({ thread: evidence.id, message: evidence.message });
    saved = recovery.saved();
  }
  function setDraftSource(slot: string, source: SavedSource | null) {
    if (JSON.stringify(draftSources[slot] ?? null) !== JSON.stringify(source)) sourceVersions[slot] = (sourceVersions[slot] ?? 0) + 1;
    draftSources[slot] = source;
    recovery?.setSource(slot, source);
  }
  function showOperations(slot: string) {
    returnFocus = document.activeElement as HTMLElement;
    operationPane = slot;
    evidence = null;
    work = null;
    focusPane();
  }
  async function readOperations() {
    const client = operations;
    const n = ++operationReading;
    if (!client) return;
    try {
      const next = await client.open();
      const associations = Object.fromEntries(await Promise.all(['fresh', ...(data?.conversations.map(c => c.id) ?? [])].map(async slot => [slot, await client.current(slot)])));
      if (stopped || operations !== client || n !== operationReading) return;
      operationRead = next;
      currentOperations = associations;
      operationError = '';
    } catch (e: any) {
      if (stopped || operations !== client || n !== operationReading) return;
      operationRead = null;
      operationError = e.message;
    }
  }
  async function operationAction(slot: string, action: (client: CoordinatorOperationIdentity) => Promise<unknown>) {
    const client = operations;
    if (!client || operationBusy) return;
    operationBusy = true;
    operationReading++;
    actionErrors[slot] = '';
    try {
      await action(client);
      if (operations === client && !stopped) await readOperations();
    } catch (e: any) {
      if (operations === client && !stopped) actionErrors[slot] = e.message;
    } finally { operationBusy = false; }
  }
  function prepare(slot: string, recipient: string | null, text: string, attachments: boolean, edits: number) {
    if (attachments) { actionErrors[slot] = 'Attachment preparation is not supported yet. Keep the files in this draft.'; return; }
    const source = draftSources[slot] ? {...draftSources[slot]!} : null;
    const sourceVersion = sourceVersions[slot] ?? 0;
    const known = new Set(operationRead?.operations.map(op => op.id));
    void operationAction(slot, async client => {
      const previousId = await client.current(slot);
      const op = await client.prepare(slot, {recipient, text, source});
      if (operations === client && !stopped && !previousId && !known.has(op.id)) preparedVersions[slot] = {id:op.id, edits, source:sourceVersion};
    });
  }
  function recoverOperation(slot: string, id: string, action: 'cancel' | 'reconcile') {
    void operationAction(slot, async client => { await client.open(); await api(`coordinator/operations/${id}/${action}`, {}); });
  }
  function keydown(e: KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  }
</script>

{#snippet operationStatus(slot: string, text = '', edits = 0, expanded = false)}
  {@const current = operationRead?.operations.find(op => op.id === currentOperations[slot]) ?? null}
  {@const version = preparedVersions[slot]}
  {@const payload = current?.payload ? JSON.parse(current.payload) : null}
  {@const changed = current && ((version?.id === current.id && (version.edits !== edits || version.source !== (sourceVersions[slot] ?? 0))) || (payload && (payload.text !== text || JSON.stringify(payload.source) !== JSON.stringify(draftSources[slot] ?? null))))}
  <OperationRecovery discovery={operationRead} error={operationError || actionErrors[slot] || ''} busy={operationBusy} source={draftSources[slot] ?? null} topics={[...(data?.conversations ?? []), ...(data?.work ?? [])]} title={slot === 'fresh' ? 'New Puck Conversation' : data?.conversations.find(c => c.id === slot)?.title ?? 'Puck Conversation'} currentId={currentOperations[slot] ?? null} comparison={changed ? 'changed' : version?.id === current?.id ? 'same' : 'unknown'} {expanded} onopen={() => showOperations(slot)}
    onrefresh={readOperations} onrevise={() => operationAction(slot, client => client.revise(slot))}
    oncancel={id => recoverOperation(slot, id, 'cancel')} onreconcile={id => recoverOperation(slot, id, 'reconcile')}
    oninspect={source => inspect(source.thread, 'Reserved Source', source.message)} onclearsource={() => setDraftSource(slot, null)} />
{/snippet}

<svelte:window onkeydown={keydown} />
<section class="coordinator" class:has-pane={open}>
  <div class="primary" inert={narrow && open}>
    <header>
      <button class="ghost" onclick={arrive}>Puck</button>
      <span class="grow"></span>
      <button class="ghost" onclick={newTopic}>New Topic</button>
      <button class="ghost" onclick={showWork}>Work{data ? ` · ${unread} Loaded With Updates` : ''}</button>
    </header>
    {#if !data}
      <div class="arrival"><h1>{error ? 'Work is unavailable' : 'Loading your work'}</h1>{#if error}<p class="notice">{error}</p><button onclick={refresh}>Refresh</button>{/if}<p>Sending remains disabled. No account-wide status is known.</p></div>
    {:else}
      {#if error}<p class="stale" role="status">Loaded work is stale · Last read {new Date(data.observedAt).toLocaleString()} · {error} <button class="link" onclick={refresh}>Refresh</button></p>{/if}
      {#if recoveryError}<p class="stale" role="status">{recoveryError}</p>{/if}
      {#if unavailableTopic}<p class="stale" role="status">{unavailableTopic}</p>{/if}
      <div class="arrival" hidden={!home}>
        <h1>Continue the conversation</h1>
        {#if conversations.length}
          {@const topic = conversations.find(c => c.id === selected) ?? conversations[0]}
          <p><button onclick={() => continueTopic(topic.id)}>Continue {topic.title}</button></p>
        {:else}<p>No Puck conversations were returned in this read.</p>{/if}
        <h2>Recently Updated</h2>
        <p class="meta">Recency sample · {data.coverage.loaded} loaded conversations · Not a complete account view</p>
        {#each sample as row (row.id)}
          <div class="arrival-row"><span>{row.projectName ?? 'Personal'} / {row.title}</span><span class="meta" title={row.updatedAt}>{activityTime(row.updatedAt)}</span><button class="link" onclick={() => inspect(row.id, row.title)}>Inspect Conversation</button></div>
        {/each}
        <p><button class="link" onclick={showWork}>Review Work{waiting.length ? ` · ${waiting.length} Waiting or Error in Loaded Work` : ''}</button></p>
        <p class="meta">Waiting and errors can be outside this sample. Older work remains in Work.</p>
      </div>
      <div class="conversation" hidden={home || fresh}>
        {#each visited as id (id)}
          <div class="topic" hidden={selected !== id}>
            <ChatView bind:this={readers[id]} {id} active={active && !home && !fresh && selected === id} {recovery} memoryOnly sendLocked onunavailable={unavailable} onopenthread={inspect} oninspect={message => inspect(id, data!.conversations.find(c => c.id === id)?.title ?? 'Puck', message)}
              preparing={operationBusy || !operationRead} onprepare={(text, attachments, edits) => prepare(id, id, text, attachments, edits)}>
              {#snippet operationRecovery(text, edits)}{@render operationStatus(id, text, edits)}{/snippet}
            </ChatView>
          </div>
        {/each}
      </div>
      <div class="fresh" hidden={home || !fresh}>
        <h1>A fresh topic</h1>
        {@render operationStatus('fresh', draft, freshEdits)}
        <Composer bind:this={freshComposer} bind:text={draft} bind:files={freshFiles} onedit={() => freshEdits++} label="Send to Puck" disabled onsubmit={() => {}}>
          {#snippet extra()}<button disabled={operationBusy || !operationRead || !draft.trim()} title="Development-only local gate, not final sending UX" onclick={() => prepare('fresh', null, draft, freshFiles.length > 0, freshEdits)}>Prepare Draft (Dev)</button>{/snippet}
        </Composer>
      </div>
    {/if}
  </div>
  {#if open && data}
    <dialog bind:this={pane} aria-modal={narrow ? 'true' : undefined} aria-label={evidence ? 'Source evidence' : operationPane ? 'Operation recovery' : 'Your work'} oncancel={e => { e.preventDefault(); close(); }}>
      <header><h2>{evidence ? 'Source Evidence' : operationPane ? 'Operation Recovery' : 'Your Work'}</h2><span class="grow"></span><button onclick={close}>Close</button></header>
      {#if evidence}
        <div class="source-meta"><p>{evidence.title}</p><p class="meta">{evidence.id}{evidence.message ? ` / ${evidence.message}` : ''}</p>{#if evidence.message && recovery}<button class="link" onclick={saveSource}>{saved.some(s => s.thread === evidence!.id && s.message === evidence!.message) ? 'Remove Saved Source' : 'Save Source for Later'}</button>{#if !home}<button class="link" onclick={() => { setDraftSource(fresh ? 'fresh' : selected!, {thread:evidence!.id, message:evidence!.message!}); close(); }}>Use Source in Draft</button>{/if}{/if}{#if work}<button class="link" onclick={() => evidence = null}>Back to Work</button>{/if}</div>
        <div class="source">{#key `${data.scope.ownerId}:${evidence.id}:${evidence.message ?? ''}`}<ChatView id={evidence.id} readOnly sourceMessage={evidence.message} onunavailable={unavailable} onopenthread={inspect} oninspect={message => evidence = { ...evidence!, message }} />{/key}</div>
      {:else if operationPane}
        {@render operationStatus(operationPane, '', 0, true)}
      {:else if work}
        <div class="work-list">
          <p class="meta">{work.length} loaded conversations · Coverage is partial · Waiting and unread are separate</p>
          <button class="link" onclick={() => work = orderedWork(data!.work)}>Refresh This List</button>
          <h2>Saved Sources · {saved.length}</h2>
          {#each saved as source (`${source.thread}:${source.message}`)}<p><button class="link" onclick={() => inspect(source.thread, [...data!.work, ...data!.conversations].find(c => c.id === source.thread)?.title ?? source.thread, source.message)}>{source.thread} / {source.message}</button></p>{:else}<p>No sources saved in this scope.</p>{/each}
          <h2>Waiting and Errors</h2>
          {#each work.filter(row => row.waitingOnInput === true || row.state === 'error') as row (row.id)}
            <section class="work-row"><p>{row.projectName ?? 'Personal'} / {row.title}</p><p>{row.waitingOnInput ? 'Waiting for input' : 'Error'}{row.status ? ` · ${row.status}` : ''}</p><button class="link" onclick={() => inspect(row.id, row.title)}>Inspect Conversation</button></section>
          {:else}<p>No waiting/error flags in the loaded work. Other work may not be loaded.</p>{/each}
          <h2>All Loaded Work</h2>
          {#each work as row (row.id)}
            <section class="work-row"><p>{row.projectName ?? 'Personal'} / {row.title}</p><p class="meta"><span title={row.updatedAt}>{activityTime(row.updatedAt)}</span> · {row.unread === null ? 'Unread state unknown' : row.unread ? 'Updates unread' : 'No unread flag'}{row.waitingOnInput === null ? ' · Waiting state unknown' : ''}</p><button class="link" onclick={() => inspect(row.id, row.title)}>Inspect Conversation</button></section>
          {/each}
          <h2>Puck Conversations</h2>
          {#each data.conversations as topic (topic.id)}<p><button class="link" onclick={() => continueTopic(topic.id)}>{topic.title}</button></p>{/each}
        </div>
      {/if}
    </dialog>
  {/if}
</section>

<style>
  .coordinator { height: 100%; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); background: var(--bg); }
  .coordinator.has-pane { grid-template-columns: minmax(0, 1fr) minmax(320px, 38%); }
  .primary { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  header { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-4); border-bottom: 1px solid var(--rule); flex: none; min-height: var(--header-h); box-sizing: border-box; }
  h1 { font-size: var(--text-xl); font-weight: var(--weight-medium); margin: 0 0 var(--sp-5); }
  h2 { font-size: var(--text-m); font-weight: var(--weight-medium); margin: var(--sp-5) 0 var(--sp-2); }
  header h2 { margin: 0; }
  p { margin: var(--sp-2) 0; }
  .grow { flex: 1; }
  .arrival, .fresh { padding: var(--sp-5); max-width: var(--content-w); width: 100%; margin: 0 auto; box-sizing: border-box; overflow: auto; }
  .arrival-row { display: grid; grid-template-columns: 1fr auto; gap: var(--sp-1) var(--sp-3); padding: var(--sp-3) 0; border-bottom: 1px solid var(--rule); overflow-wrap: anywhere; }
  .arrival-row button { justify-self: start; }
  .conversation { flex: 1; min-height: 0; }
  .topic { height: 100%; min-height: 0; }
  .conversation :global(.chat > header) { display: none; }
  .meta, .stale { font-size: var(--text-s); color: var(--muted); overflow-wrap: anywhere; }
  .stale { margin: 0; padding: var(--sp-2) var(--sp-4); }
  dialog { position: static; margin: 0; padding: 0; width: auto; height: 100%; box-sizing: border-box; overflow: hidden; max-width: none; max-height: none; min-width: 0; min-height: 0; border: 0; border-left: 1px solid var(--rule); color: var(--fg); background: var(--bg-side); }
  dialog[open] { display: flex; flex-direction: column; }
  .source { flex: 1; min-height: 0; }
  .source-meta, .work-list { padding: var(--sp-3) var(--sp-4); overflow-wrap: anywhere; }
  .source-meta button { margin: 0 var(--sp-3) var(--sp-1) 0; }
  .work-list { flex: 1; min-height: 0; overflow: auto; }
  .work-row { padding: var(--sp-2) 0; border-bottom: 1px solid var(--rule); }
  [hidden] { display: none; }
  @media (max-width: 900px) {
    .coordinator.has-pane { grid-template-columns: minmax(0, 1fr); }
    dialog { position: fixed; inset: var(--sp-2); width: calc(100% - 16px); height: calc(100% - 16px); border: 1px solid var(--rule-strong); box-shadow: var(--shadow-pop); }
    header { flex-wrap: wrap; }
    button { min-height: 40px; }
  }
</style>
