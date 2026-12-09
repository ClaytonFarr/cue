<script lang="ts">
  /**
   * Dictation's recording state, after Amp's own box: a faint dotted waveform along the bottom of the composer, newest
   * at the right, under a mic bubble. `level` (0 to 1) is the mic's loudness; with no meter (Chrome's own recognizer
   * hears the mic itself) a slow ripple shows it is live. Under reduced motion the line does not scroll: it stays flat,
   * and with a meter every column follows the current loudness.
   */
  import { onDestroy, onMount } from 'svelte';
  let { level = 0, metered = true, glyph }: { level?: number; metered?: boolean; glyph: string } = $props();
  let canvas = $state<HTMLCanvasElement>();
  const STEP = 6, DOT = 1.6, ROWS = 7;
  const history: number[] = [];
  let frame = 0, last = 0, color = '', colorAt = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function draw(t: number) {
    frame = requestAnimationFrame(draw);
    if (!canvas || t - last < 70) return;
    last = t;
    const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const cols = Math.max(1, Math.floor(w / STEP));
    // The line runs the full width from the first frame, as in Amp: quiet columns are single dots.
    while (history.length < cols) history.unshift(0);
    const live = metered ? Math.min(1, level * 6) : reduced ? 0 : 0.25 + 0.2 * Math.sin(t / 260) * Math.sin(t / 610);
    if (reduced) history.fill(live);
    else history.push(live);
    while (history.length > cols) history.shift();
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    // The accent, read once a second rather than every frame (a theme change shows within that).
    if (!color || t - colorAt > 1000) { color = getComputedStyle(canvas).color; colorAt = t; }
    g.fillStyle = color;
    const mid = h / 2, gap = h / (ROWS + 1);
    history.forEach((v, i) => {
      const x = w - (history.length - i) * STEP + STEP / 2;
      // Older columns fade out toward the left, as in Amp.
      const age = (history.length - i) / cols;
      const n = Math.max(1, Math.round(v * ROWS));
      g.globalAlpha = Math.max(0.15, 1 - age) * 0.75;
      for (let k = 0; k < n; k++) {
        const y = mid + (k - (n - 1) / 2) * gap;
        g.beginPath(); g.arc(x, y, DOT / 2 + 0.2, 0, Math.PI * 2); g.fill();
      }
    });
  }
  onMount(() => { frame = requestAnimationFrame(draw); });
  onDestroy(() => cancelAnimationFrame(frame));
</script>

<span class="wave" aria-hidden="true">
  <canvas bind:this={canvas}></canvas>
  <!-- The theme's own mic glyph, on its 20-unit grid. -->
  <span class="bubble"><svg viewBox="0 0 20 20"><path d={glyph} /></svg></span>
</span>

<style>
  .wave { position: relative; flex: 1; min-width: 0; height: 32px; display: block; color: var(--accent); }
  canvas { display: block; width: 100%; height: 100%; }
  /* The mic rides above the newest column, at the waveform's right end. */
  .bubble { position: absolute; right: -4px; top: -24px; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; background: var(--accent-fill); color: var(--on-accent); box-shadow: var(--shadow-pop); pointer-events: none; }
  .bubble svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: var(--icon-stroke, 1.6); stroke-linecap: round; stroke-linejoin: round; }
</style>
