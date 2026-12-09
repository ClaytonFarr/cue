<script lang="ts">
  /**
   * Talk mode (docs/voice-input-design.md, Talk mode): every call opens this full-window view. Puck large, who and what
   * the call is about in big type, the call's state in one word, and the latest words, with Mute, End and Minimize.
   * Minimize keeps the call in the floating bar; Escape minimizes and never ends it.
   */
  import { onDestroy, onMount } from 'svelte';
  import { api } from '../lib/api.ts';
  import { cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { puck, loadPuck } from '../lib/puck.svelte.ts';
  import { call, callStatus, endCall, inCall, speechLevel, startCall, toggleMute, type CallTarget } from '../lib/voice.svelte.ts';
  import { pretending } from '../lib/demo-states.ts';
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import Icon from './Icon.svelte';
  import LivePuck from './LivePuck.svelte';

  let { project = null, onopen }: { project?: { id: string; name: string } | null; onopen: (target: CallTarget) => void } = $props();
  loadPuck();

  let root = $state<HTMLElement>();
  let figure = $state<HTMLElement>();
  const target = $derived(call.target);
  const live = $derived(inCall());

  // A Puck conversation gets its title from Amp after its first turns: that is the topic.
  let topic = $state('');
  let topicTimer = 0;
  $effect(() => {
    const thread = call.thread, kind = target?.kind;
    topic = '';
    clearInterval(topicTimer);
    if (kind !== 'puck' || !thread) return;
    const read = () => api<{ id: string; title: string }[]>('puck').then((list) => {
      const t = list.find((c) => c.id === thread)?.title ?? '';
      if (call.thread === thread) topic = t === 'Untitled' ? '' : t;
    }).catch(() => {});
    void read();
    topicTimer = window.setInterval(read, 15_000);
    return () => clearInterval(topicTimer);
  });

  // One small line names the project, only when it says more than the title does.
  const where = $derived(target?.kind === 'puck' ? 'Talking with Puck' : project && project.name.toLowerCase() !== target?.title.toLowerCase() ? project.name : '');
  const heading = $derived(target?.kind === 'puck' ? topic || 'Puck' : target?.title ?? '');

  // The latest words: what you said last, and Puck's answer to it once there is one.
  const you = $derived([...call.lines].reverse().find((l) => l.who === 'you'));
  const reply = $derived([...call.lines].reverse().find((l) => l.who === 'puck' && (!you || l.at >= you.at)));

  // Seconds spent getting ready, so a long first start shows it is moving.
  let now = $state(Date.now());
  let since = $state(Date.now());
  const clock = window.setInterval(() => (now = Date.now()), 1000);
  $effect(() => { if (call.state === 'preparing') since = Date.now(); });
  const waited = $derived(Math.max(0, Math.round((now - since) / 1000)));
  const clockText = $derived(`${Math.floor(waited / 60)}:${String(waited % 60).padStart(2, '0')}`);

  // Chrome voice reports a failed read-aloud as an error while the call goes on: only a call that stopped has ended.
  const big = $derived(call.error && !live ? 'Call Ended'
    : call.muted ? 'Muted'
    : call.state === 'preparing' ? (call.downloading ? 'Downloading Voice' : 'Getting Ready')
    : call.state === 'connecting' ? 'Connecting'
    : call.state === 'hearing' ? 'Hearing You'
    : call.state === 'working' ? 'Working'
    : call.state === 'speaking' ? 'Speaking'
    : 'Listening');

  // Puck's motion follows the call: he breathes while listening, leans in while you talk, sways while he works, and
  // bounces with his own voice while he speaks. With reduced motion he stays still.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0, level = 0;
  function step(t: number) {
    frame = requestAnimationFrame(step);
    if (!figure) return;
    const s = t / 1000;
    const speaking = call.state === 'speaking' && !call.muted;
    // The measured voice where the page can hear it; else a speaking rhythm.
    const heard = speaking ? (speechLevel() ?? 0.35 + 0.35 * Math.abs(Math.sin(s * 9.5) * Math.sin(s * 3.1))) : 0;
    level += (heard - level) * (heard > level ? 0.5 : 0.15);
    let y = 0, sx = 1, sy = 1, r = 0;
    if (speaking) { y = -level * 9; sx = 1 + level * 0.09; sy = 1 - level * 0.07; r = Math.sin(s * 2.3) * 3; }
    else if (call.state === 'hearing') { sx = sy = 1.035; y = -1; }
    else if (call.state === 'working') { r = Math.sin(s * 1.4) * 5; y = Math.sin(s * 2.8) * 1.5; }
    else { const b = Math.sin(s * 1.7) * 0.012; sx = 1 - b / 2; sy = 1 + b; }
    figure.style.transform = `translateY(${y.toFixed(2)}%) rotate(${r.toFixed(2)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    figure.style.opacity = call.state === 'preparing' || call.state === 'connecting' || call.error ? '0.55' : '1';
  }
  // Focus comes back to where it was when Talk mode closes.
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  onDestroy(() => { if (before?.isConnected) before.focus(); });
  onMount(() => {
    root?.focus();
    if (!reduced) frame = requestAnimationFrame(step);
  });
  onDestroy(() => { cancelAnimationFrame(frame); clearInterval(clock); clearInterval(topicTimer); });

  const minimize = () => { if (call.error) call.error = null; call.focus = false; };
  function showConversation() {
    if (!target) return;
    const t = target;
    minimize();
    onopen(t);
  }
</script>

<div class="talk-mode" bind:this={root} role="dialog" aria-modal="true" aria-label="Talk mode" tabindex="-1" style={cueProjectStyle(project?.id)} class:has-project={Boolean(project)}
  onkeydown={(e) => {
    // Keys stop here: Home's Space (Talk) and Escape (close a pane) must not act behind Talk mode.
    if (e.key === 'Escape' || e.key === ' ') e.stopPropagation();
    if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('dialog'))) { e.preventDefault(); minimize(); }
  }}>
  <header>
    {#if where}<p class="where">{where}</p>{/if}
    <h1>{heading}</h1>
    {#if target?.kind === 'space'}<p class="note">What you say is posted to this Space, where its members can read it</p>{/if}
  </header>

  <div class="stage"><div class="figure" bind:this={figure}><LivePuck src={puck.settings?.avatar.image ?? ''} /></div></div>

  <div class="now">
    <p class="state" role="status" aria-live="polite">{big}</p>
    {#if call.error && !live}
      <p class="detail error" role="alert">{call.error}</p>
    {:else if call.state === 'preparing' && call.downloading}
      <p class="detail">The speech models download once, about 1.5 GB. Later calls start in a few seconds.</p>
      <p class="detail clock">{clockText}</p>
    {:else if call.state === 'preparing' && waited >= 3}
      <p class="detail">Loading the speech models</p>
      <p class="detail clock">{clockText}</p>
    {:else}
      <div class="words">
        {#if you}<p class="you">{you.text}</p>{/if}
        {#if reply}<p class="reply">{reply.text}</p>{/if}
        {#if call.error}<p class="detail error" role="alert">{call.error}</p>{/if}
      </div>
    {/if}
  </div>

  <footer>
    {#if live}
      <button class="round" aria-pressed={call.muted} aria-label={call.muted ? 'Unmute' : 'Mute'} title={call.muted ? 'Unmute' : 'Mute'} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} size={20} /></button>
      <button class="end" onclick={() => endCall()}><Icon name="hangup" size={20} />End</button>
      <button class="min" title="The call goes on in the corner (Esc)" onclick={minimize}>Minimize</button>
    {:else}
      <button onclick={minimize}>Close</button>
      {#if target && !pretending()}<button class="primary" onclick={(e) => { const t = target, from = e.currentTarget; if (t) void requestVoice('talk', () => startCall(t), from); }}>Call Again</button>{/if}
    {/if}
    {#if target && (call.thread || target.kind !== 'puck')}<button class="link show" onclick={showConversation}>Show Conversation</button>{/if}
  </footer>
</div>

<style>
  /* Above the rail and the Work drawer, below menus, toasts and dialogs. The ground is the project's colour, or the
     accent for Puck, so a glance tells which work the call is about. */
  .talk-mode { position: fixed; inset: 0; z-index: 40; display: grid; grid-template-rows: auto minmax(0, 1fr) auto auto; justify-items: center; padding: var(--sp-6, 32px) var(--sp-5) var(--sp-5); box-sizing: border-box; background: var(--puck-bg); color: var(--fg); outline: none; animation: talk-in .2s ease-out; }
  .talk-mode.has-project { background: color-mix(in srgb, var(--project) 26%, var(--bg)); }
  @keyframes talk-in { from { opacity: 0; transform: scale(.985); } }
  @media (prefers-reduced-motion: reduce) { .talk-mode { animation: none; } }
  header { text-align: center; max-width: 900px; }
  .where { margin: 0; color: var(--muted); font-size: var(--text-m); }
  .has-project .where { color: color-mix(in srgb, var(--project) 70%, var(--fg)); }
  h1 { margin: var(--sp-1) 0 0; font-size: clamp(28px, 4.2vw, 48px); line-height: 1.1; font-weight: var(--weight-medium); text-wrap: balance; }
  .note { margin: var(--sp-2) 0 0; color: var(--muted); font-size: var(--text-s); }
  .stage { display: flex; align-items: center; justify-content: center; min-height: 0; width: 100%; padding: var(--sp-4) 0; }
  .figure { height: min(100%, 85vw); max-height: 62vh; display: flex; align-items: flex-end; justify-content: center; transform-origin: 50% 95%; transition: opacity .3s; }
  /* The eye layer covers the image's own box: a box wider than the image would draw the eyes beside it. */
  .figure :global(.live-puck), .figure :global(.live-puck-body) { height: 100%; width: fit-content; }
  /* No max-width: it would letterbox the image inside its box, and the eyes would land above his head. The figure's
     height cap keeps a tall, narrow window from making him wider than it (every avatar is about as wide as tall, or less). */
  .figure :global(img.puck) { height: 100%; width: auto; display: block; }
  .now { text-align: center; width: min(760px, 100%); min-height: 7.5em; }
  .state { margin: 0; font-size: clamp(22px, 3vw, 32px); font-weight: var(--weight-medium); color: var(--fg); }
  .detail { margin: var(--sp-2) auto 0; max-width: 520px; color: var(--muted); text-wrap: balance; }
  .detail.error { color: var(--danger); }
  .words { margin-top: var(--sp-2); }
  .you { margin: 0; color: var(--muted); font-size: var(--text-s); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reply { margin: var(--sp-1) 0 0; font-size: var(--text-l); line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; text-wrap: pretty; }
  footer { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: var(--sp-3); margin-top: var(--sp-4); }
  .round { width: 52px; height: 52px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
  .round[aria-pressed='true'] { background: var(--accent-fill); color: var(--on-accent); }
  .end { height: 52px; padding: 0 var(--sp-5); border-radius: 26px; display: inline-flex; align-items: center; gap: var(--sp-2); background: var(--danger-fill); color: var(--on-fill); border-color: transparent; font-size: var(--text-m); }
  .end:hover { background: var(--danger-fill-hover); }
  .min { height: 52px; padding: 0 var(--sp-4); border-radius: 26px; }
  .clock { margin-top: var(--sp-1); font-variant-numeric: tabular-nums; }
  .show { flex-basis: 100%; text-align: center; color: var(--muted); }
</style>
