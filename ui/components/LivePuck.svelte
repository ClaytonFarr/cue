<script lang="ts">
  /**
   * Home's Puck: the avatar picked in Amp, which follows the pointer and hops when clicked (ui/lib/live-puck.ts).
   * The animation code loads only after the image has painted, so Home's first paint is unchanged.
   */
  import { onDestroy } from 'svelte';
  import puckArt from '../assets/puck.webp';
  import type { MouthShape } from '../lib/mouth.ts';

  let { src, mouth, gaze }: { src: string; mouth?: () => MouthShape; gaze?: () => { x: number; y: number } | null } = $props();
  let figure = $state<HTMLElement>();
  let body = $state<HTMLElement>();
  let canvas = $state<HTMLCanvasElement>();
  let stop: (() => void) | null = null;
  let gen = 0;

  async function start(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    const mine = ++gen;
    stop?.(); stop = null;
    const { startLivePuck } = await import('../lib/live-puck.ts');
    if (mine !== gen || !figure || !body || !canvas || !img.isConnected) return;
    stop = startLivePuck(figure, body, img, canvas, { mouth, gaze });
  }
  // A new avatar: the old one stops at once, and the new one starts when its image loads.
  $effect(() => { void src; return () => { gen++; stop?.(); stop = null; }; });
  function fallback(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (!img.src.endsWith(puckArt)) img.src = puckArt;
  }
  onDestroy(() => { gen++; stop?.(); });
</script>

<span class="live-puck" bind:this={figure} aria-hidden="true">
  <span class="live-puck-body" bind:this={body}>
    <img class="puck" src={src || puckArt} alt="" draggable="false" onload={start} onerror={fallback} />
    <canvas bind:this={canvas}></canvas>
  </span>
</span>

<style>
  .live-puck { display: block; transform-origin: 50% 90%; cursor: pointer; -webkit-tap-highlight-color: transparent; user-select: none; }
  .live-puck-body { display: block; position: relative; transform-origin: 50% 100%; }
  @media (prefers-reduced-motion: reduce) { .live-puck { cursor: default; } }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
</style>
