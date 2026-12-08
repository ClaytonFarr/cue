<script lang="ts">
  import { onDestroy } from 'svelte';
  import { browserDictation, browserSpeech, speak, stopSpeech } from '../lib/browser-speech.svelte.ts';
  import { markdown } from '../lib/markdown.ts';
  let { text, speechKey }: { text: string; speechKey: string } = $props();
  const active = $derived(browserSpeech.key === speechKey && browserSpeech.speaking);
  function read() {
    if (active) return stopSpeech();
    const content = document.createElement('div');
    content.innerHTML = markdown(text);
    content.querySelectorAll('pre, code, table, img').forEach(node => node.remove());
    content.querySelectorAll('p, li, h1, h2, h3, h4, blockquote, br').forEach(node => node.append('\n'));
    speak(content.textContent?.trim() ?? '', speechKey);
  }
  onDestroy(() => { if (browserSpeech.key === speechKey) stopSpeech(); });
</script>

<div class="speech">
  <button class="ghost" onclick={read} disabled={browserDictation.active} aria-pressed={active}
    title="Browser development · local voice · response prose only">{active ? 'Stop Reading' : 'Read Aloud'}</button>
  {#if browserSpeech.key === speechKey && browserSpeech.error}<span role="alert">{browserSpeech.error}</span>{/if}
</div>

<style>
  .speech { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-2); font-size: var(--text-s); }
  span { color: var(--danger); }
</style>
