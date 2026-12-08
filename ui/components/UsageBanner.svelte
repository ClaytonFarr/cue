<script lang="ts">
  import { api } from '../lib/api.ts';
  import { fallbackId, LABELS, LINKS, usageBanner, type ActiveError } from '../lib/usage.ts';
  import { coveredModel, reloadModels, type M } from './ModelPicker.svelte';

  /**
   * Amp's out-of-usage banner above the composer (Out of Credits, No Usage Available, Low Credit Balance), plus one
   * thing Amp does not offer: continue at once on a model a connected subscription covers, or on the fallback model
   * Amp names in the error. That sends "Continue." with the model switch, as a model change from the picker does.
   * switchable: false in Puck chats, which must stay on Puck's agent.
   */
  let { id, error, current, switchable = true }: { id: string; error: ActiveError | null; current: string | null; switchable?: boolean } = $props();

  const banner = $derived(usageBanner(error));
  let list = $state<M[] | null>(null);
  let sent = $state(false);
  // Each new error asks for the current list: what is available and who pays may have changed since the page loaded.
  $effect(() => {
    if (!error) return;
    sent = false;
    reloadModels().then((l) => (list = l)).catch(() => {});
  });
  const alt = $derived.by(() => {
    if (!list || !switchable || sent) return null;
    const f = fallbackId(error);
    const named = f ? list.find((m) => m.id === f && m.enabled && m.id !== current) : null;
    return named ?? coveredModel(list, current ?? undefined);
  });
  let busy = $state(false);
  let failed = $state<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    failed = null;
    try {
      await fn();
    } catch (e: any) {
      failed = e.message;
    } finally {
      busy = false;
    }
  }
  const retry = () => run(() => api(`chats/${id}/retry`, {}));
  const switchTo = (m: M) => run(async () => (await api(`chats/${id}/send`, { text: 'Continue.', model: m.id, effort: m.effort || undefined }), (sent = true)));
</script>

{#if banner}
  <div class="usage" role="alert">
    <p class="title">{banner.title}</p>
    <p class="body">{banner.body}</p>
    <div class="actions">
      {#if alt}
        <button class="primary" disabled={busy} onclick={() => switchTo(alt)} title={alt.billing?.kind === 'connection' ? `Served by ${alt.billing.served}` : undefined}>Continue on {alt.label}</button>
      {/if}
      {#each banner.actions as a}
        {#if a === 'retry'}<button disabled={busy} onclick={retry}>{LABELS[a]}</button>
        {:else}<a class="button" href={LINKS[a]} target="_blank" rel="noopener">{LABELS[a]}</a>{/if}
      {/each}
    </div>
    {#if alt?.billing?.kind === 'connection'}<p class="hint">{alt.label} is served by {alt.billing.served}, so it does not use Amp credits.</p>{/if}
    {#if failed}<p class="err">{failed}</p>{/if}
  </div>
{/if}

<style>
  .usage { margin: 0 0 var(--sp-2); padding: var(--sp-3); background: var(--bg-raised); border: 1px solid var(--rule-strong); border-radius: var(--radius-m); }
  .title { margin: 0 0 var(--sp-1); font-weight: var(--weight-medium); }
  .body, .hint { margin: 0; color: var(--muted); font-size: var(--text-s); }
  .hint { margin-top: var(--sp-2); }
  .actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-3); }
  .button { display: inline-flex; align-items: center; height: var(--button-h); padding: 0 var(--button-px); border: 1px solid var(--rule-strong); border-radius: var(--radius-s); color: var(--fg); font-size: var(--button-fs); text-decoration: none; }
  .button:hover { background: var(--hover); }
  .err { margin: var(--sp-2) 0 0; color: var(--danger); font-size: var(--text-s); }
</style>
