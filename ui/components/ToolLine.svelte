<script lang="ts">
  import type { Block, ToolResult } from '../lib/thread.svelte.ts';
  import Icon from './Icon.svelte';
  import { toolVerb } from '../lib/tools.ts';
  import { untrack } from 'svelte';
  import { reopened } from '../lib/keep.ts';

  let { block, result }: { block: Block; result?: ToolResult } = $props();
  const keep = $derived(block.id ? `tool:${block.id}` : undefined);
  // Open after a reload when it was open before (lib/keep.ts); the first value is enough.
  let open = $state(untrack(() => Boolean(block.id && reopened(`tool:${block.id}`))));

  const KEYS = ['command', 'question', 'path', 'description', 'query', 'objective', 'url', 'thread', 'status', 'name', 'message', 'prompt'];
  const summary = $derived.by(() => {
    const input = block.input ?? {};
    for (const k of KEYS) if (typeof input[k] === 'string') return input[k].split('\n')[0];
    return '';
  });
  const status = $derived(result?.status ?? (block.complete ? 'running' : 'writing'));
  const resultText = $derived.by(() => {
    if (!result) return '';
    const r = result.result ?? result.error;
    if (typeof r === 'string') return r;
    if (r?.output !== undefined) return String(r.output);
    return JSON.stringify(r, null, 2);
  });
</script>

<div class="tool" data-status={status}>
  <button class="line" onclick={() => (open = !open)} aria-expanded={open} data-keep={keep}>
    <span class="caret" class:open><Icon name="chevron" size={12} /></span>
    <span class="name">{toolVerb(block.name)}</span>
    <span class="summary">{summary}</span>
    {#if status === 'running' || status === 'writing'}<span class="status"><span class="spinner"></span></span>
    {:else if status !== 'done'}<span class="status">{status}</span>{/if}
  </button>
  {#if open}
    <pre>{JSON.stringify(block.input, null, 2)}</pre>
    {#if resultText}<pre class="result">{resultText}</pre>{/if}
  {/if}
</div>

<style>
  .tool { margin: 2px 0; }
  .tool + :global(.md), :global(.md) + .tool { margin-top: var(--sp-2); }
  .line { display: flex; align-items: center; justify-content: flex-start; gap: 6px; width: 100%; height: 24px; border: 0; background: none; padding: 0; color: var(--muted); font-size: var(--text-s); text-align: left; min-width: 0; }
  .line:hover:not(:disabled) { background: none; color: var(--fg); }
  .caret { display: flex; flex: none; color: var(--faint); transition: transform 0.12s; }
  .caret.open { transform: rotate(90deg); }
  .name { flex: none; }
  .summary { font-family: var(--mono); font-size: var(--text-s); color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .line:hover .summary { color: var(--fg); }
  .status { flex: none; display: flex; color: var(--accent); font-size: var(--text-s); }
  [data-status='error'] .status, [data-status='cancelled'] .status { color: var(--danger); }
  pre { margin: var(--sp-1) 0 var(--sp-2) 18px; padding: var(--sp-2) var(--sp-3); background: var(--code-bg); border-radius: var(--radius-m); font-family: var(--mono); font-size: var(--text-s); max-height: 320px; overflow: auto; white-space: pre-wrap; word-break: break-word; }
</style>
