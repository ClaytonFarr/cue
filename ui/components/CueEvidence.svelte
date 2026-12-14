<script lang="ts">
  import { arrangeEvidence, evidenceCopy } from '../lib/cue-evidence.ts';
  import { exactWords, screenIndex, validMove, type ScreenMove, type StageChoice } from '../lib/cue-screen.ts';
  import { imageSrc, markdown } from '../lib/markdown.ts';
  import { api } from '../lib/api.ts';
  import { onDestroy } from 'svelte';

  let { text, messageId, picks, blockId, move, revision, stage = false, choice, onpick, onmanual, assistance }: {
    assistance?: { generation: string; revision: number; source: { thread: string; message: string; hash: string } };
    text: string;
    messageId: string;
    picks?: { id: string; text: string }[];
    blockId?: string;
    move?: ScreenMove;
    revision?: string;
    stage?: boolean;
    choice?: StageChoice;
    onpick?: (choice: StageChoice) => void;
    onmanual?: () => void;
  } = $props();
  const index = $derived(screenIndex({ text, message: messageId, revision }));
  const source = $derived(index.blocks);
  const numbers = $derived(new Map(source.map((block, i) => [block.id, i + 1])));
  const context = $derived(JSON.stringify(assistance));
  let suggestion = $state<{ context: string; picks: NonNullable<typeof picks> }>();
  const suggested = $derived(suggestion?.context === context ? suggestion?.picks : undefined);
  let arranging = $state(false), unavailable = $state(false);
  const stop = new AbortController();
  onDestroy(() => stop.abort());
  const canArrange = $derived(assistance && source.length > 1 && source.every(b => !b.worker && b.kind === 'text'));
  async function arrange() {
    if (!assistance || !canArrange || arranging) return;
    onmanual?.();
    if (suggested) { suggestion = undefined; return; }
    const started = context;
    arranging = true; unavailable = false;
    try {
      const result = await api<{ source: typeof assistance.source; picks: { id: string; text: string }[] }>('cue/suggest', assistance, undefined, stop.signal);
      if (stop.signal.aborted || started !== context) return;
      if (result.source.thread !== assistance.source.thread || result.source.message !== messageId || result.source.hash !== revision ||
          result.picks.length !== source.length || arrangeEvidence(source, result.picks).length !== source.length) throw Error();
      suggestion = { context: started, picks: result.picks };
    } catch { unavailable = started === context; }
    finally { arranging = false; }
  }
  const order = $derived(suggested ?? picks);
  const arranged = $derived(order && source.every(b => b.kind === 'text') ? arrangeEvidence(source, order) : []);
  const available = $derived(blockId ? source.filter(b => b.id === blockId) : arranged.length ? arranged : source);
  const checked = $derived(validMove({ ...index, blocks: available }, move));
  let local = $state.raw<StageChoice>();
  const selected = $derived(choice ?? local);
  const expanded = $derived(selected?.expanded ?? {});
  // An initial preview can open to a target; an explicit Show Less is a boundary.
  const requested = $derived(checked?.action === 'clear' || (stage && selected?.move === checked) ? undefined : checked);
  const active = $derived.by(() => {
    if (!requested || selected?.hidden?.[requested.blockId]) return;
    if (expanded[requested.blockId] !== false) return requested;
    const block = available.find(b => b.id === requested.blockId)!;
    const visible = block.kind === 'table' ? { ...block, rows: block.rows.slice(0, 8) }
      : block.kind === 'image' ? { ...block, images: block.images.slice(0, 4) } : block;
    return validMove({ ...index, blocks: [visible] }, requested);
  });
  const visual = $derived(available.find(b => b.kind === 'image'));
  const staged = $derived(active?.blockId ?? (selected ? selected.id : visual?.id));
  const blocks = $derived(stage ? available.filter(b => b.id === staged) : available);
  function pick(next: StageChoice) {
    onmanual?.();
    if (onpick) onpick(next);
    else local = next;
  }
  let broken = $state<Record<string, boolean>>({});
  let copied = $state<{ id: string; ok: boolean }>();
  let root: HTMLElement;

  $effect(() => {
    if (!active) return;
    const article = root.querySelector<HTMLElement>('article[data-screen]');
    if (!article || article.closest('[hidden], [inert], [aria-hidden="true"]')) return;
    const target = article.querySelector('mark') ?? article.querySelector('[data-target]') ?? article;
    if (!target.getClientRects().length) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduced || active.words ? 'instant' : 'smooth', block: 'nearest', inline: 'nearest' });
  });

  async function copy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      copied = { id, ok: true };
    } catch {
      copied = { id, ok: false };
    }
  }
</script>

{#snippet marked(value: string, words?: string)}
  {@const at = words ? exactWords(value, words) : -1}
  {#if words && at >= 0}{value.slice(0, at)}<mark>{value.slice(at, at + words.length)}</mark>{value.slice(at + words.length)}{:else}{value}{/if}
{/snippet}

<section bind:this={root} class="proof" aria-label="Evidence" data-message={messageId}>
  {#if canArrange}
    {#if !suggested}<small>Arranging sends this report’s paragraphs and block IDs to the model provider.</small>{/if}
    <button class="ghost" disabled={arranging} onclick={arrange}>{arranging ? 'Arranging…' : suggested ? 'Original Order' : 'Arrange by Relevance'}</button>
    {#if unavailable}<small role="status">Couldn’t arrange this report. Showing the original.</small>{/if}
  {/if}
  {#if !available.length}<div role="status">No report evidence available.</div>{/if}
  {#if stage && available.length}
    <div class="chips">
      {#each available as item}
        <button type="button" class="ghost" aria-pressed={staged === item.id} onclick={() => pick({
          id: staged === item.id ? null : item.id, move: checked, expanded,
          hidden: { ...selected?.hidden, [item.id]: staged === item.id },
        })}>{numbers.get(item.id)} · {item.format ?? item.kind}</button>
      {/each}
    </div>
  {/if}
  {#if requested && !active}<small role="status">That part of the report is hidden.</small>{/if}
  {#if arranged.length}<small>Arranged by Cue</small>{/if}
  {#each blocks as block (block.id)}
    {@const id = block.id}
    {@const action = active?.blockId === id ? active.action : undefined}
    {@const part = action ? active?.part : undefined}
    {@const words = action === 'highlight' ? active?.words : undefined}
    {@const selectedText = part && evidenceCopy(block, part)}
    {@const more = block.kind === 'table' && block.rows.length > 8 ? `Show All ${block.rows.length} Rows`
      : block.kind === 'table' && block.text.length > 3000 ? 'Show Full Table'
      : block.kind === 'image' && block.images.length > 4 ? `Show All ${block.images.length} Images` : undefined}
    {@const full = expanded[id] ?? (!!words || !!part)}
    <article data-block={id} data-kind={block.format ?? block.kind} aria-label={block.format ?? block.kind} data-screen={action} data-picked={stage && selected?.id === id && !active || undefined} class:dim={active?.action === 'focus' && !action}>
      {#if (!stage || arranged.length) && index.blocks.length > 1}<small>Source block {numbers.get(id)}</small>{/if}
      {#if block.kind === 'table'}
        {@const count = full ? block.rows.length : Math.min(8, block.rows.length)}
        <div class="md">
          <div class="table-wrap" class:short={!!more && !full}>
            <table>
              <thead><tr>{#each block.columns as column, j}
                {@const header = `header-${j + 1}`}
                <th scope="col" data-part={header} data-target={part === header || undefined} style:text-align={block.align[j]}>{@render marked(column, !part || part === header ? words : undefined)}</th>
              {/each}</tr></thead>
              <tbody>
                {#each block.rows.slice(0, count) as row, i}
                  <tr data-part="row-{i + 1}" data-target={part === `row-${i + 1}` || undefined}>
                    {#each row as value, j}
                      {@const cell = `cell-${i + 1}-${j + 1}`}
                      <td style:text-align={block.align[j]} data-part={cell} data-target={part === cell || undefined}>
                        {#if value}{@render marked(value, !part || part === cell ? words : undefined)}{:else}<small aria-label="Empty cell">·</small>{/if}
                      </td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
        {#if !count}<small>No rows reported.</small>{/if}
      {:else if block.kind === 'image'}
        <div class="gallery">
          {#each full ? block.images : block.images.slice(0, 4) as image, i}
            {@const src = imageSrc(image.href)}
            {@const target = part === `image-${i + 1}`}
            <figure data-part="image-{i + 1}" data-target={target || undefined}>
              {#if /^https?:\/\/ampcode\.com\/artifacts\//i.test(image.href)}
                <a href={image.href} target="_blank" rel="noopener noreferrer">{image.href} ↗</a>
              {:else if src && !broken[src]}
                <a href={src} target="_blank" rel="noopener noreferrer"><img {src} alt={image.label || 'Open image'} onerror={() => broken[src] = true} /></a>
              {:else}<small role="status">Image unavailable</small>{/if}
              {#if image.label}<figcaption>{@render marked(image.label, !part || target ? words : undefined)}</figcaption>{/if}
              {#if image.title}<small>{image.title}</small>{/if}
            </figure>
          {/each}
        </div>
      {:else if block.kind === 'link'}
        {#each block.links as link, i}
          {@const target = part === `link-${i + 1}`}
          {@const match = !part || target ? words : undefined}
          {#if link.href}
            <a class="reference" data-part="link-{i + 1}" data-target={target || undefined} href={link.href} target="_blank" rel="noopener noreferrer">
              {@render marked(link.label || link.href, match)} ↗
              {#if link.label && link.label !== link.href}<small>{@render marked(link.href, match)}</small>{/if}
            </a>
          {:else}<span data-part="link-{i + 1}" data-target={target || undefined}>{@render marked(link.label, match)} <small>Link unavailable</small></span>{/if}
          {#if link.title}<small>{link.title}</small>{/if}
        {/each}
      {:else if block.kind === 'code' || block.kind === 'diff'}
        <div class="md"><pre><code>{#each block.code.split('\n') as line, i}{@const target = part === `line-${i + 1}`}<span data-part="line-{i + 1}" data-target={target || undefined} class:change={block.kind === 'diff' && /^[+-]/.test(line)}>{i ? '\n' : ''}{@render marked(line, !part || target ? words : undefined)}</span>{/each}</code></pre></div>
      {:else if words || block.text.includes('<suggested-replies>') || (block.kind === 'text' && block.text.includes('|')) || !markdown(block.text).trim()}
        <!-- Mark the verbatim source, never inject a selection into rendered HTML. -->
        <div class="literal">{@render marked(block.text, words)}</div>
      {:else}
        <div class="md">{@html markdown(block.text)}</div>
      {/if}
      <footer>
        {#if more}
          <button type="button" class="ghost" aria-expanded={full} onclick={() => pick({
            ...selected, id, expanded: { ...expanded, [id]: !full },
          })}>
            {full ? 'Show Less' : more}
          </button>
        {/if}
        {#if copied?.id === id}<small role="status">{copied.ok ? 'Copied' : 'Could not copy'}</small>{/if}
        {#if words}<button type="button" class="ghost" onclick={() => copy(id, words)}>Copy Highlight</button>{/if}
        {#if part && selectedText}<button type="button" class="ghost" onclick={() => copy(id, selectedText)}>Copy {selectedText.length <= 24 ? selectedText : part.replaceAll('-', ' ')}</button>{/if}
        {#if 'code' in block}<button type="button" class="ghost" onclick={() => copy(id, block.text)}>Copy Markdown</button>{/if}
        <button type="button" class="ghost" onclick={() => copy(id, evidenceCopy(block)!)}>Copy {block.format ?? block.kind}</button>
      </footer>
    </article>
  {/each}
</section>

<style>
  .proof { min-width:0; overflow-wrap:anywhere; margin-block:1em; }
  article + article { margin-top:12px; }
  article[data-screen]:not(:has([data-target], mark)), [data-target] { outline:2px solid var(--accent); outline-offset:2px; scroll-margin:12px; }
  [data-target] { outline-offset:-2px; }
  .dim:not(:focus-within, :hover) { opacity:.55; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:12px; }
  .chips [aria-pressed=true] { background:var(--accent-soft); }
  mark { color:inherit; background:var(--accent-soft); text-decoration:underline var(--accent) 2px; scroll-margin:2rem 12px; }
  .proof :global(.md > :last-child) { margin-bottom:0; }
  .proof :global(li:has(> input[type=checkbox])) { list-style:none; margin-left:-22px; }
  .short { max-height:22rem; overflow:auto; }
  .literal { white-space:pre-wrap; }
  article[data-kind=number] > div { font-size:1.5em; font-variant-numeric:tabular-nums; }
  table { font-variant-numeric:tabular-nums; }
  th, td { min-width:8ch; }
  .change { background:var(--accent-soft); }
  .gallery { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 13rem),1fr)); gap:12px; }
  figure { margin:0; }
  img { display:block; width:100%; height:auto; }
  figcaption, small, footer button { color:var(--muted); font-size:var(--text-s); }
  .reference { display:block; border-left:2px solid var(--accent); padding:4px 12px; }
  .reference small { display:block; }
  footer { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:6px; }
  footer button { padding:0 6px; }
  footer button[aria-expanded] { margin-right:auto; color:var(--accent); }
</style>
