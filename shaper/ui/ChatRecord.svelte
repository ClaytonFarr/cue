<script lang="ts">
  import { tick as nextTick } from 'svelte';
  import { api } from '../../ui/lib/api.ts';
  import { markdown } from '../../ui/lib/markdown.ts';

  /** The draft's chat record (the workbench's own format), grouped by turn. */
  let { draftId, tick }: { draftId: string; tick: number } = $props();

  type Entry = { at: string; turn: string; type: string; [k: string]: any };
  let entries = $state<Entry[]>([]);
  let error = $state<string | null>(null);
  let scroller: HTMLElement | undefined = $state();
  let stick = true;
  let open = $state<Record<string, boolean>>({});

  $effect(() => {
    void tick;
    const id = draftId;
    api(`shaper/drafts/${id}/chat`)
      .then((r) => {
        if (id !== draftId) return;
        entries = r.entries;
        error = null;
        if (stick) nextTick().then(() => scroller && (scroller.scrollTop = scroller.scrollHeight));
      })
      .catch((e) => (error = e.message));
  });

  const turns = $derived.by(() => {
    const out: { id: string; engine: string; model: string | null; from: string | null; items: Entry[]; end: Entry | null }[] = [];
    const results = new Map(entries.filter((e) => e.type === 'tool_result').map((e) => [e.id, e]));
    for (const e of entries) {
      if (e.type === 'turn_start') out.push({ id: e.turn, engine: e.engine, model: null, from: e.resumedFrom, items: [], end: null });
      const t = out.at(-1);
      if (!t) continue;
      if (e.type === 'model') t.model = e.model;
      else if (e.type === 'turn_end') t.end = e;
      else if (e.type === 'tool_call') t.items.push({ ...e, result: results.get(e.id) });
      else if (e.type === 'user' || e.type === 'text' || e.type === 'reasoning') t.items.push(e);
    }
    return out;
  });

  const label = (engine: string) => (engine === 'claude' ? 'Claude' : engine === 'codex' ? 'Codex' : engine);
  const firstLine = (v: unknown) => {
    const o = (v ?? {}) as Record<string, unknown>;
    for (const k of ['command', 'file_path', 'path', 'pattern', 'description', 'url', 'query']) if (typeof o[k] === 'string') return (o[k] as string).split('\n')[0];
    return '';
  };

  function onscroll() {
    if (scroller) stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  }
</script>

<div class="record" bind:this={scroller} {onscroll}>
  {#each turns as t (t.id)}
    <section class="turn">
      <p class="engine">
        {label(t.engine)}{t.model ? ` · ${t.model}` : ''}{t.from ? ` · switched from ${label(t.from)}` : ''}
      </p>
      {#each t.items as e, i (i)}
        {#if e.type === 'user'}
          <div class="user md">{@html markdown(e.text)}</div>
        {:else if e.type === 'text'}
          <div class="md">{@html markdown(e.text)}</div>
        {:else if e.type === 'reasoning'}
          <details class="thinking"><summary>Thinking</summary><div class="md">{@html markdown(e.text)}</div></details>
        {:else if e.type === 'tool_call'}
          {@const key = `${t.id}:${e.id}`}
          <div class="tool" class:err={e.result?.error}>
            <button class="line" onclick={() => (open[key] = !open[key])} aria-expanded={Boolean(open[key])}>
              <span class="caret">{open[key] ? '▾' : '▸'}</span>
              <span>{e.name}</span>
              <span class="summary">{firstLine(e.input)}</span>
              {#if !e.result}<span class="state">running</span>{:else if e.result.error}<span class="state">denied or failed</span>{/if}
            </button>
            {#if open[key]}
              <pre>{JSON.stringify(e.input, null, 2)}</pre>
              {#if e.result?.output}<pre>{e.result.output}</pre>{/if}
            {/if}
          </div>
        {/if}
      {/each}
      {#if t.end && t.end.status !== 'completed'}<p class="muted" class:errtext={t.end.status === 'failed'}>Turn {t.end.status}{t.end.error ? `: ${t.end.error}` : ''}</p>{/if}
      {#if !t.end}<p class="muted">Working…</p>{/if}
    </section>
  {/each}
  {#if !turns.length}<p class="muted">No turns yet.</p>{/if}
  {#if error}<p class="errtext">{error}</p>{/if}
</div>

<style>
  .record { height: 100%; overflow-y: auto; padding: 8px 12px; font-size: var(--text-s); }
  .turn { margin: 0 0 14px; }
  .engine { margin: 0 0 4px; font-size: var(--text-xs); color: var(--muted); }
  .user { padding-left: 10px; border-left: 2px solid var(--rule-strong); margin: 0 0 8px; }
  .md :global(p) { margin: 0 0 8px; }
  .md :global(pre) { background: var(--code-bg); padding: 8px; overflow-x: auto; font-size: var(--text-xs); }
  .md :global(code) { font-family: var(--mono); font-size: var(--text-xs); }
  .md :global(ul), .md :global(ol) { margin: 0 0 8px; padding-left: 20px; }
  .thinking summary { color: var(--muted); cursor: pointer; }
  .line { display: flex; gap: 6px; width: 100%; border: 0; background: none; padding: 1px 0; color: var(--muted); font: inherit; text-align: left; cursor: pointer; min-width: 0; }
  .line:hover { color: var(--fg); }
  .caret { width: 10px; flex: none; }
  .summary { font-family: var(--mono); font-size: var(--text-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .state { flex: none; color: var(--accent); }
  .tool.err .state { color: var(--danger); }
  pre { margin: 4px 0 6px 16px; padding: 6px 8px; background: var(--code-bg); font-size: var(--text-xs); max-height: 280px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
  .muted { color: var(--muted); margin: 0; }
  .errtext { color: var(--danger); }
</style>
