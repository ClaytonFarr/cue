<script lang="ts" module>
  import { api, store } from '../lib/api.ts';
  import { onAccessRefused } from '../lib/access.ts';

  export type Notice = { variant: string; title: string; message: string; action: { label: string; url: string } | null };
  export type Billing = { kind: 'amp' } | { kind: 'connection'; type: string; served: string };
  export type M = {
    id: string; label: string; summary: string; description: string; featured: boolean; staffPick: boolean; startsNewThreads: boolean;
    effort: string | null; efforts: string[]; connectionOnly: boolean; notice: Notice | null; enabled: boolean; billing: Billing | null;
  };

  /**
   * Where a new chat starts: Amp's own pick (New Threads Start On), unless Amp marks it unavailable; then the first
   * available top model a connection of yours serves, else the first available top model, with the reason.
   */
  export function startModel(list: M[]): { model: M; why: string | null } | null {
    const top = list.filter((m) => m.featured);
    const pick = list.find((m) => m.startsNewThreads) ?? top[0];
    if (!pick || pick.enabled) return pick ? { model: pick, why: null } : null;
    const alt = top.find((m) => m.enabled && m.billing?.kind === 'connection') ?? top.find((m) => m.enabled) ?? list.find((m) => m.enabled);
    return alt ? { model: alt, why: `${pick.label} is not available${pick.notice?.message ? ` (${pick.notice.message.replace(/\.$/, '')})` : ''}, so this chat starts on ${alt.label}.` } : { model: pick, why: null };
  }

  /** A model a connection of yours serves, to continue on when Amp usage runs out: top models first. */
  export function coveredModel(list: M[], not?: string): M | null {
    const ok = (m: M) => m.enabled && m.billing?.kind === 'connection' && m.id !== not;
    return list.find((m) => m.featured && ok(m)) ?? list.find(ok) ?? null;
  }

  /** One model list per page, shared by every picker; a failed load is retried by the next picker. */
  let pending: Promise<M[]> | null = null;
  export function purgeModelCache() { pending = null; }
  // Loaded only once a view needs it; from then on, a refused account clears this page's copy too.
  onAccessRefused(purgeModelCache);
  /** The next load asks the server again (the banner does, when usage runs out mid-session). */
  export function reloadModels() {
    pending = null;
    return loadModels();
  }
  export function loadModels() {
    pending ??= api<{ models: M[] }>('models').then(
      (r) => (store.set('models:list', JSON.stringify(r.models)), r.models),
      (e) => ((pending = null), Promise.reject(e)),
    );
    return pending;
  }
  function saved(): M[] | null {
    try {
      const l = JSON.parse(store.get('models:list') ?? 'null');
      // A list saved by an older build has notices as text; wait for the fresh one.
      return Array.isArray(l) && l.every((m) => 'enabled' in m) ? l : null;
    } catch {
      return null;
    }
  }
</script>

<script lang="ts">
  import Icon from './Icon.svelte';
  /** Amp's wordmark, the badge Amp puts on rows that use Amp credits (its web app's own path). */
  const AMP = 'M236.014 20C260.431 20.0001 280.602 37.4115 280.603 64.7432C280.602 93.5337 260.065 114.166 233.52 114.166C224.158 114.166 215.639 112.422 208.63 108.49C202.886 105.27 198.203 100.605 194.919 94.3379L188.115 141.822L187.946 143.016H174.214L174.448 141.423L191.772 22.4941H205.372L203.937 31.3369C212.143 23.8608 223.2 20.0002 236.014 20ZM47.082 20.1543C56.4435 20.1543 65.0012 21.8991 72.0488 25.8486C77.8222 29.0831 82.5323 33.7713 85.8271 40.085L88.1201 23.6924L88.2861 22.4932H101.863L89.1611 110.633L88.9873 111.826H75.4092L76.7227 102.855C68.5854 110.456 57.3981 114.323 44.5889 114.323C20.1709 114.323 0.000167223 96.9087 0 69.5771C0.000149745 40.7854 20.54 20.1549 47.082 20.1543ZM116.234 110.636L116.061 111.827H102.485L115.351 23.6855L115.521 22.4941H129.083L116.234 110.636ZM140.673 110.636L140.499 111.827H126.924L139.789 23.6855L139.96 22.4941H153.521L140.673 110.636ZM177.958 22.4941L165.108 110.636L164.935 111.827H151.36L164.225 23.6855L164.396 22.4941H177.958ZM48.4854 31.9844C27.8638 31.985 14.0133 48.3799 14.0127 68.9521C14.0127 77.7907 16.8094 86.1771 22.3145 92.334C27.7973 98.4657 36.0631 102.493 47.2402 102.493C67.8534 102.493 81.7122 85.9487 81.7129 65.3682C81.7129 55.4076 78.2493 47.0792 72.4131 41.2441C66.5794 35.4088 58.2871 31.9844 48.4854 31.9844ZM233.362 31.8291C212.749 31.8297 198.89 48.3716 198.89 68.9521C198.89 78.9123 202.356 87.2403 208.189 93.0742C214.023 98.9107 222.315 102.336 232.116 102.336C252.738 102.335 266.589 85.9407 266.59 65.3682C266.59 56.5296 263.795 48.1424 258.29 41.9863C252.807 35.8551 244.542 31.8291 233.362 31.8291Z';

  /**
   * The model menu, mirroring Amp's: its top models with their one-line summaries and the Staff Pick, then Effort,
   * Speed and Other Models. The list comes from Amp's picker (GET /api/models), so it follows Amp's Model Selector
   * settings. Value applies to the next message (or the new chat); null keeps the chat's own. Who pays and greyed-out
   * rows follow Amp's picker (docs/capability-map.md, Threads, "Model picker by account"). why: in New Chat, the
   * reason it did not start on Amp's pick.
   */
  type Value = { model: string; effort: string; fast: boolean };
  let {
    current = null,
    fast: currentFast = false,
    fresh = false,
    value = $bindable(null),
    why = $bindable(null),
    hint = 'Model, effort and speed for the next message',
  }: { hint?: string; current?: { model: string; reasoningEffort?: string } | null; fast?: boolean; fresh?: boolean; value?: Value | null; why?: string | null } = $props();

  // Names show at once from the last list this browser saw; the fresh list replaces it.
  let list = $state<M[] | null>(saved());
  let failed = $state(false);
  $effect(() => {
    loadModels().then((l) => (list = l)).catch(() => (failed = !list));
  });
  // In New Chat (fresh), start on the model Amp's Model Selector names, at its suggested effort (see startModel).
  // The choice is made again when the fresh list replaces the saved one, until you pick something yourself.
  let auto = !value;
  $effect(() => {
    if (fresh && list && auto) {
      const s = startModel(list);
      if (s) (value = { model: s.model.id, effort: s.model.effort ?? '', fast: false }), (why = s.why);
    }
  });
  // Amp shows the badge only when it knows who pays.
  const billed = $derived(Boolean(list?.some((m) => m.billing)));

  // A reply's `usage.model` has no provider (`claude-opus-5-5`); match it to Amp's ID.
  const byId = (id: string) => list?.find((m) => m.id === id) ?? list?.find((m) => m.id.split('/').pop() === id);
  const rawId = $derived(value?.model ?? current?.model ?? '');
  const modelId = $derived(byId(rawId)?.id ?? rawId);
  const sel = $derived(byId(modelId));
  const effort = $derived(value?.effort || (value ? sel?.effort : current?.reasoningEffort) || sel?.effort || '');
  const fast = $derived(value?.fast ?? currentFast);
  const top = $derived(list?.filter((m) => m.featured) ?? []);
  const others = $derived(list?.filter((m) => !m.featured) ?? []);
  const cap = (s: string) => (s === 'xhigh' ? 'XHigh' : s ? s[0].toUpperCase() + s.slice(1) : '');
  const label = $derived(
    // Never the raw model ID: until the names load, say so.
    [sel?.label ?? (failed || list ? (modelId.split('/').pop() || 'Default model') : 'Loading models'), effort && cap(effort), fast && 'Fast'].filter(Boolean).join(' · '),
  );
  // A pick of your own ends the automatic choice and its reason.
  const set = (v: Partial<Value>) => ((auto = false), (why = null), (value = { model: modelId, effort, fast, ...v }));

  let open = $state(false);
  let view = $state<'main' | 'effort' | 'speed' | 'other'>('main');
  let hover = $state<string | null>(null);
  let up = $state(true);
  let root: HTMLElement | undefined = $state();
  let pop: HTMLElement | undefined = $state();
  const detail = $derived(byId(hover ?? modelId));

  function toggle() {
    if (open) return (open = false);
    const r = root!.getBoundingClientRect();
    up = r.top > window.innerHeight - r.bottom;
    view = 'main';
    hover = null;
    open = true;
  }
  // As Amp: an unavailable row opens its notice's link (Upgrade or Add Credits, View Status); without one it does nothing.
  function pick(m: M) {
    if (!m.enabled) return m.notice?.action && window.open(m.notice.action.url, '_blank', 'noopener');
    set({ model: m.id, effort: m.effort ?? '' });
    open = false;
  }
  // The detail pane's one line, first that applies, in Amp's words.
  const payLine = (m: M) =>
    m.notice?.message || (m.billing?.kind === 'amp' ? 'Your connected subscriptions don’t cover this model, so it uses Amp credits.' : m.billing ? `Served by ${m.billing.served}.` : '');
  $effect(() => {
    if (!open) return;
    pop?.querySelector<HTMLButtonElement>('button[aria-checked="true"], button')?.focus();
    const down = (e: MouseEvent) => !root?.contains(e.target as Node) && (open = false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), view === 'main' ? (open = false) : (view = 'main'));
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const b = [...(pop?.querySelectorAll<HTMLButtonElement>('.list button:not(:disabled)') ?? [])];
      const i = b.indexOf(document.activeElement as HTMLButtonElement);
      b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus();
    };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => (window.removeEventListener('mousedown', down), window.removeEventListener('keydown', key));
  });
  // Opening a sub-view moves focus into it.
  $effect(() => {
    void view;
    if (open) queueMicrotask(() => pop?.querySelector<HTMLButtonElement>('.list button[aria-checked="true"], .list button')?.focus());
  });
</script>

{#snippet row(m: M)}
  <button
    class="model"
    class:off={!m.enabled}
    role="menuitemradio"
    aria-checked={m.id === modelId}
    aria-disabled={!m.enabled}
    disabled={!m.enabled && !m.notice?.action}
    title={!m.enabled && m.notice?.action ? m.notice.action.label : undefined}
    onclick={() => pick(m)}
    onmouseenter={() => (hover = m.id)}
    onfocus={() => (hover = m.id)}
  >
    <span class="text">
      <span class="name">{m.label}{#if m.staffPick}<span class="tag">Staff Pick</span>{/if}</span>
      <span class="sum">{!m.enabled && m.notice ? m.notice.message : m.summary}</span>
    </span>
    {#if billed}
      <span class="pay" title={m.billing?.kind === 'amp' ? 'Served directly by Amp & consumes your Amp usage' : undefined}>
        {#if m.billing?.kind === 'amp'}<svg class="amp" viewBox="0 20 281 124" fill="currentColor" aria-label="Uses Amp credits" role="img"><path d={AMP} /></svg>{/if}
      </span>
    {/if}
    <span class="mark">{#if m.id === modelId}<Icon name="check" size={14} />{/if}</span>
  </button>
{/snippet}

<div class="picker" bind:this={root}>
  <button class="trigger" onclick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label="Model" title={hint}>
    {label}
    <span class="down"><Icon name="chevron" size={12} /></span>
  </button>
  {#if open && list}
    <div class="pop" class:up bind:this={pop} role="menu" tabindex="-1">
      <div class="list">
        {#if view === 'main'}
          {#each top as m (m.id)}{@render row(m)}{/each}
          <hr />
          {#if sel?.efforts.length}<button class="sub" onclick={() => (view = 'effort')}><span>Effort</span><span class="val">{cap(effort)}</span><Icon name="chevron" size={12} /></button>{/if}
          <button class="sub" onclick={() => (view = 'speed')}><span>Speed</span><span class="val">{fast ? 'Fast' : 'Standard'}</span><Icon name="chevron" size={12} /></button>
          <button class="sub" onclick={() => (view = 'other')}><span>Other Models</span><span class="val"></span><Icon name="chevron" size={12} /></button>
        {:else}
          <button class="back" onclick={() => (view = 'main')}><Icon name="chevron-left" size={12} />{view === 'effort' ? 'Effort' : view === 'speed' ? 'Speed' : 'Other Models'}</button>
          {#if view === 'effort'}
            {#each sel?.efforts ?? [] as e}
              <button class="opt" role="menuitemradio" aria-checked={e === effort} onclick={() => (set({ effort: e }), (view = 'main'))}>
                <span>{cap(e)}{#if e === sel?.effort}<span class="tag">Suggested</span>{/if}</span>{#if e === effort}<Icon name="check" size={14} />{/if}
              </button>
            {/each}
          {:else if view === 'speed'}
            {#each [['Standard', false], ['Fast', true]] as [label, f]}
              <button class="opt" role="menuitemradio" aria-checked={f === fast} onclick={() => (set({ fast: f as boolean }), (view = 'main'))}>
                <span>{label}</span>{#if f === fast}<Icon name="check" size={14} />{/if}
              </button>
            {/each}
            <p class="note">Fast is faster serving on supported models, billed at a premium.</p>
          {:else}
            <div class="scroll">{#each others as m (m.id)}{@render row(m)}{/each}</div>
          {/if}
        {/if}
      </div>
      {#if detail}
        <aside class="detail">
          <p class="dname">{detail.label}</p>
          <p>{detail.description}</p>
          {#if detail.notice && !detail.enabled}
            <p class="warn">{detail.notice.title}</p>
          {/if}
          {#if payLine(detail)}<p class="pay-line">{payLine(detail)}</p>{/if}
          {#if detail.notice?.action && !detail.enabled}<a href={detail.notice.action.url} target="_blank" rel="noopener">{detail.notice.action.label}</a>{/if}
          {#if detail.connectionOnly && !detail.billing}<p>Needs your own provider connection.</p>{/if}
        </aside>
      {/if}
    </div>
  {/if}
</div>

<style>
  .picker { position: relative; }
  .trigger { display: inline-flex; align-items: center; gap: 4px; border-color: transparent; background: transparent; color: var(--muted); font-size: var(--text-s); white-space: nowrap; }
  .trigger:hover { background: var(--hover); color: var(--fg); }
  .down { display: flex; transform: rotate(90deg); }
  .pop { position: absolute; left: 0; top: calc(100% + 4px); z-index: 40; display: flex; width: min(560px, calc(100vw - 32px)); padding: var(--sp-1); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); box-shadow: var(--shadow-pop); }
  .pop.up { top: auto; bottom: calc(100% + 4px); }
  .pop:focus { outline: none; }
  .list { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .list button { display: flex; align-items: center; gap: var(--sp-2); width: 100%; border: 0; background: none; padding: 6px var(--sp-2); border-radius: 4px; text-align: left; justify-content: space-between; height: auto; }
  .list button:hover:not(:disabled), .list button:focus-visible { background: var(--hover); outline: none; }
  .list button.off { opacity: 0.6; }
  .list button:disabled { cursor: default; }
  .pay { display: flex; width: 22px; flex: none; justify-content: flex-end; color: var(--faint); }
  .amp { height: 8px; width: auto; }
  .mark { display: flex; width: 14px; flex: none; }
  .text { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .name { display: flex; align-items: baseline; gap: var(--sp-2); }
  .sum { color: var(--muted); font-size: var(--text-s); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .tag { color: var(--muted); font-size: var(--text-s); margin-left: var(--sp-2); }
  .sub .val { margin-left: auto; color: var(--muted); }
  .back { color: var(--muted); justify-content: flex-start !important; }
  .scroll { max-height: 320px; overflow-y: auto; }
  .note { margin: var(--sp-1) var(--sp-2); color: var(--muted); font-size: var(--text-s); }
  hr { border: 0; border-top: 1px solid var(--rule); margin: var(--sp-1); }
  .detail { width: 200px; flex: none; margin-left: var(--sp-1); padding: var(--sp-2) var(--sp-3); background: var(--bg-subtle); border-radius: var(--radius-s); font-size: var(--text-s); color: var(--muted); }
  .detail p { margin: 0 0 var(--sp-2); }
  .pay-line { font-size: var(--text-xs); }
  .dname { color: var(--fg); font-size: var(--text-m); }
  .warn { color: var(--danger); }
  @media (max-width: 640px) { .detail { display: none; } }
</style>
