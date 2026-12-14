<script lang="ts">
  /**
   * Talk mode (docs/voice-input-design.md, Talk mode): every call opens this full-window view. Puck large, what the
   * call is about in big type, and one sign of whether he listens or talks, with Mute, End and Minimize. His words are
   * spoken, not printed: the chat keeps them.
   * Minimize keeps the call in the floating bar; Escape minimizes and never ends it.
   */
  import { onDestroy, onMount } from 'svelte';
  import { cubicInOut } from 'svelte/easing';
  import { fade } from 'svelte/transition';
  import { api } from '../lib/api.ts';
  import { cueProjectStyle } from '../lib/cue-theme.svelte.ts';
  import { puck, loadPuck } from '../lib/puck.svelte.ts';
  import { call, callFocus, callStatus, flyFrom, endCall, inCall, micLevel, speechAnalyser, speechLevel, startCall, toggleMute } from '../lib/voice.svelte.ts';
  import { followVoice } from '../lib/mouth.ts';
  import { pretending } from '../lib/demo-states.ts';
  import { requestVoice } from '../lib/voice-setup.svelte.ts';
  import Icon from './Icon.svelte';
  import { markdown } from '../lib/markdown.ts';
  import LivePuck from './LivePuck.svelte';
  import DecisionEvidence from './DecisionEvidence.svelte';
  import WorkerActions from './WorkerActions.svelte';

  let { project = null }: { project?: { id: string; name: string } | null } = $props();
  if (call.target?.kind !== 'coordinator') loadPuck();

  let root = $state<HTMLElement>();
  let ear = $state<HTMLElement>();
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

  // Amp often titles a new chat with its first words: his own sentence is not a topic.
  const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const echo = (t: string) => { const p = plain(t); return t.trim().endsWith('?') || (Boolean(p) && call.lines.some((l) => l.who === 'you' && `${plain(l.text)} `.startsWith(`${p} `))); };
  // The ask in focus (Clayton, 2026-12-09: the top shows what is being worked on, and the colour says which project).
  const focus = $derived(callFocus());
  // A Puck call from Home orients first: how many things wait, and no topic until the talk is on one (Clayton,
  // 2026-12-09). Then the ask in focus. A Puck call with no deck shows the topic Amp gave it, else nothing.
  const cue = $derived(target?.kind === 'coordinator');
  const controls = $derived(cue && !call.suspended ? call.controls : null);
  const deck = $derived((cue && !call.suspended) || target?.kind === 'puck' ? target?.asks?.length ?? 0 : 0);
  const count = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  const orient = $derived(deck && !focus ? `${count[deck] ?? deck} ${deck === 1 ? 'thing needs' : 'things need'} you` : '');
  // Both states share one header: a pill names what kind of moment it is, a heading line says it (Clayton, 2026-12-09).
  const heading = $derived(cue ? focus?.title || orient || 'Cue' : target?.kind === 'puck' ? (focus?.title || orient || (!target.asks?.length && topic && !echo(topic) ? topic : '')) : target?.title ?? '');
  const shownProject = $derived(cue || target?.kind === 'puck' ? focus?.project ?? null : project);
  // One small line names the project, only when it says more than the title does.
  const where = $derived(cue || target?.kind === 'puck' ? (focus?.project?.name ?? '') : project && project.name.toLowerCase() !== target?.title.toLowerCase() ? project.name : '');

  // Seconds spent getting ready, so a long first start shows it is moving.
  let now = $state(Date.now());
  let since = $state(Date.now());
  const clock = window.setInterval(() => (now = Date.now()), 1000);
  $effect(() => { if (call.state === 'preparing') since = Date.now(); });
  const waited = $derived(Math.max(0, Math.round((now - since) / 1000)));
  const gb = (n: number) => (n / 1e9).toFixed(1);
  // A start with setup left (macOS's mic prompt, or the first download and the models' first load after it) shows a short checklist
  // with a small Puck; when all of it is done he grows into Talk mode and only then listens (Clayton, 2026-12-09).
  const setup = $derived(live && (call.state === 'preparing' || call.state === 'connecting') && (call.firstRun || call.micPrompt !== 'none'));
  // What words carry badly: the block of the ask's report it shows, not the card's text (Clayton, 2026-12-10). Puck
  // then steps aside, smaller, and the block takes the stage.
  const shown = $derived(!setup && live && focus?.show ? focus.show : '');
  const code = $derived(/^\s*```[^\n]*\n([\s\S]*?)\n\s*```\s*$/.exec(shown)?.[1] ?? null);
  let copied = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => { void shown; copied = false; clearTimeout(copiedTimer); });
  async function copy(t: string) { try { await navigator.clipboard.writeText(t); copied = true; clearTimeout(copiedTimer); copiedTimer = setTimeout(() => (copied = false), 1500); } catch {} }
  // Each step's own clock: the load's starts when the download ends.
  let stepSince = $state(Date.now());
  $effect(() => { void call.downloading; void call.firstRun; stepSince = Date.now(); });
  const stepClock = $derived.by(() => { const w = Math.max(0, Math.round((now - stepSince) / 1000)); return `${Math.floor(w / 60)}:${String(w % 60).padStart(2, '0')}`; });
  type Step = { name: string; state: 'done' | 'current' | 'next'; text: string; bar?: number };
  const steps = $derived.by(() => {
    const list: Step[] = [];
    // Always listed, so a first call shows the mic is settled even when macOS did not need to ask.
    list.push(call.micPrompt === 'asking' ? { name: 'Microphone', state: 'current', text: 'macOS is asking: choose Allow' } : { name: 'Microphone', state: 'done', text: 'Allowed' });
    if (call.firstRun) list.push(call.downloading
      ? { name: 'Voice models', state: 'current', text: `${call.download ? `${gb(call.download.bytes)} of ${gb(call.download.total)} GB` : 'About 2.8 GB'} · ${stepClock}`, bar: call.download ? call.download.bytes / call.download.total : undefined }
      : { name: 'Voice models', state: 'done', text: 'Downloaded' });
    // What the wait is: the models that hear him and speak for Puck load into memory (O: 4 to 17 s the first time).
    const load = 'Loading speech and voice into memory';
    list.push(call.downloading ? { name: load, state: 'next', text: '' }
      : { name: load, state: 'current', text: call.firstRun ? `Up to 20 seconds the first time · ${stepClock}` : 'A few seconds' });
    return list;
  });
  const clockText = $derived(`${Math.floor(waited / 60)}:${String(waited % 60).padStart(2, '0')}`);

  // Chrome voice reports a failed read-aloud as an error while the call goes on: only a call that stopped has ended.
  // One sign each for the two states that matter (Clayton, 2026-12-09): listening shows a row of dots that rises with
  // his voice, and talking shows Puck bobbing with the line he says. Other states show one word.
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const talking = $derived(live && !call.suspended && !call.muted && call.state === 'speaking');
  const listening = $derived(live && !call.suspended && !call.muted && (call.state === 'listening' || call.state === 'hearing'));
  const word = $derived(call.error && !live ? 'Ended'
    : call.suspended ? 'Paused'
    : call.muted ? 'Muted'
    : call.state === 'preparing' ? 'Starting'
    : call.state === 'connecting' ? 'Connecting'
    : reduced && talking ? 'Speaking' // with reduced motion he stays still, so the word says it
    : '');
  // Screen readers still hear every state.
  // Hearing too says Listening: a change per utterance would talk over the call.
  const status = $derived(setup ? 'Setting up Talk' : word || (call.state === 'working' ? 'Working' : talking ? 'Speaking' : 'Listening'));
  // Thinking: his eyes drift up and slowly side to side.
  const gaze = () => call.state === 'working' && !call.muted ? { x: 0.45 * Math.sin(performance.now() / 1700), y: -0.7 } : null;

  // Puck flies between where he was (Home's figure or the call bar) and Talk mode, so nothing jumps (Clayton,
  // 2026-12-09). The wrapper moves; his own motion runs inside it.
  const visibleRect = (sel: string) => {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (el.closest('.talk-mode')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight) return r;
    }
    return null;
  };
  // On Home he goes back to his own place there; elsewhere to the call bar.
  const elsewhere = (out: boolean) => {
    const bar = out ? null : flyFrom.rect;
    if (!out) flyFrom.rect = null;
    return visibleRect('section.cue .live-puck img') ?? bar ?? visibleRect('.floating-call .fc-puck');
  };
  function fly(node: HTMLElement, { out }: { out: boolean }) {
    if (reduced) return { duration: 0 };
    // Measured a microtask later, once the call bar or Home's figure it lands on is in the page. His image, not the
    // wrapper, is measured: the wrapper fills the stage, and during setup he is drawn small within it.
    return () => {
      const from = elsewhere(out), box = node.getBoundingClientRect(), to = node.querySelector('img.puck')?.getBoundingClientRect();
      if (!from || !to?.width) return { duration: 0 };
      const k = from.height / to.height, dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.bottom - to.bottom;
      const origin = `${(to.left + to.width / 2 - box.left).toFixed(1)}px ${(to.bottom - box.top).toFixed(1)}px`;
      return { duration: out ? 420 : 560, easing: cubicInOut,
        css: (t: number, u: number) => `transform-origin: ${origin}; transform: translate(${(dx * u).toFixed(1)}px, ${(dy * u).toFixed(1)}px) scale(${(1 + (k - 1) * u).toFixed(4)})` };
    };
  }

  // Puck's motion follows the call: he breathes while listening, leans in while you talk, sways while he works, and
  // bobs with his voice while he speaks. With reduced motion he stays still.
  let frame = 0, level = 0;
  // His lips follow the sound of his reply (Clayton, 2026-12-10, after Amp's car mode): its spectrum where the page
  // can hear it, else the speaking rhythm below, which only opens and shuts them.
  const mouth = followVoice(speechAnalyser, () => (call.state === 'speaking' ? level : null));
  function step(t: number) {
    frame = requestAnimationFrame(step);
    if (!figure) return;
    const s = t / 1000;
    const speaking = call.state === 'speaking' && !call.muted;
    // The measured voice where the page can hear it; else a speaking rhythm.
    const heard = speaking ? (speechLevel() ?? 0.35 + 0.35 * Math.abs(Math.sin(s * 9.5) * Math.sin(s * 3.1))) : 0;
    level += (heard - level) * (heard > level ? 0.5 : 0.15);
    let y = 0, sx = 1, sy = 1, r = 0;
    // With lips that move, the bob is smaller: the mouth carries the speech.
    const b = (figure.querySelector('[data-mouth=found]') ? 1.5 : 3.5) * level;
    if (speaking) { y = -b * 0.8; sx = 1 + b * 0.025; sy = 1 - b * 0.02; r = Math.sin(s * 2.3) * 1.5; }
    else if (call.state === 'hearing') { sx = sy = 1.03; }
    else if (call.state === 'working') { r = Math.sin(s * 1.4) * 2; }
    else { const b = Math.sin(s * 1.7) * 0.012; sx = 1 - b / 2; sy = 1 + b; }
    // He sways around his middle, so his centre never leaves the window's centre; the squash keeps his feet down.
    // The dots follow his mic where the page can hear it; else the CSS wave while he is heard.
    const mic = listening ? micLevel() : null;
    if (ear) { ear.classList.toggle('metered', mic !== null); ear.style.setProperty('--mic', String(Math.min(1, (mic ?? 0) * 2.5))); }
    figure.style.transform = `translateY(${(y - 45).toFixed(2)}%) rotate(${r.toFixed(2)}deg) translateY(45%) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    figure.style.opacity = (call.state === 'preparing' || call.state === 'connecting') && !setup || call.error ? '0.55' : '1';
  }
  // Focus comes back to where it was when Talk mode closes.
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  onDestroy(() => {
    if (before?.isConnected && (document.activeElement === document.body || root?.contains(document.activeElement))) before.focus({ preventScroll: true });
  });
  onMount(() => {
    root?.focus();
    if (!reduced) frame = requestAnimationFrame(step);
  });
  // Next replaces the keyed reply controls, including the focused command button.
  // Don't leave the next keystroke on the ask page behind the dialog.
  $effect(() => {
    void controls;
    if (call.focus && document.activeElement === document.body) root?.focus({ preventScroll: true });
  });
  onDestroy(() => { cancelAnimationFrame(frame); clearInterval(clock); clearInterval(topicTimer); });

  const minimize = () => { if (call.error) call.error = null; call.focus = false; };
</script>

<div class="talk-mode" transition:fade|global={{ duration: reduced ? 0 : 380 }} bind:this={root} role="dialog" aria-modal="true" aria-label="Talk mode" tabindex="-1" style={shownProject ? cueProjectStyle(shownProject.id) : ''} class:has-project={Boolean(shownProject)} class:puck-call={target?.kind === 'puck'} class:setting-up={setup} class:showing={Boolean(shown)}
  onkeydown={(e) => {
    // Keep Tab on the modal, away from the ask's answer buttons underneath.
    if (e.key === 'Tab' && root) {
      const items = [...root.querySelectorAll<HTMLElement>('button:enabled, textarea:enabled, a[href]')].filter(el => el.getClientRects().length);
      if (items.length && (e.shiftKey ? e.target === root || e.target === items[0] : e.target === items.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    // Keys stop here: Home's Space (Talk) and Escape (close a pane) must not act behind Talk mode.
    if (e.key === 'Escape' || e.key === ' ') e.stopPropagation();
    if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('dialog'))) { e.preventDefault(); minimize(); }
  }}>
  <header class:hidden={setup}>
    {#if where || orient}<p class="where"><span class="pill" class:neutral={!where}><i aria-hidden="true"></i>{where || "What's Next"}</span></p>{/if}
    {#if heading}<h1>{heading}</h1>{/if}
    {#if cue && !call.suspended && focus?.question}<p class="question">{focus.question}</p>{/if}
    {#if target?.kind === 'space'}<p class="note">Members of this Space see what you say</p>{/if}
    {#if cue}<p class="note">{call.suspended ? 'Return to Cue and review the current work to resume.' : 'Speech adds to your draft. Nothing is sent automatically.'}</p>{/if}
  </header>

  <div class="stage" class:setup><div class="fly" in:fly|global={{ out: false }} out:fly|global={{ out: true }}><div class="grow"><div class="figure" bind:this={figure}><LivePuck src={puck.settings?.avatar.image ?? ''} gaze={reduced ? undefined : gaze} mouth={reduced ? undefined : mouth} /></div></div></div>
    {#if shown}
      <figure class="visual" class:md={!cue} aria-label="From the report" transition:fade={{ duration: reduced || cue ? 0 : 300 }}>
        {#if cue}
          {#if focus?.message && controls}
            {@const key = controls.binding}
            {#key key}
              <DecisionEvidence text={shown} message={focus.message} revision={focus.revision} move={controls.move} stage
                choice={call.stageChoices.get(key)} onpick={choice => call.stageChoices.set(key, choice)} />
            {/key}
          {/if}
        {:else}
          {@html markdown(shown)}
          {#if code !== null}<button class="text-btn copy" onclick={() => copy(code)}>{copied ? 'Copied' : 'Copy'}</button>{/if}
        {/if}
      </figure>
    {/if}
  </div>

  <div class="now">
    <p class="visually-hidden" role="status" aria-live="polite">{status}</p>
    {#if setup}
      <p class="setup-title">Setting up Talk</p>
      <ol class="steps">
        {#each steps as step (step.name)}
          <li class={step.state}><span class="mark" aria-hidden="true">{#if step.state === 'done'}<Icon name="check" size={12} />{/if}</span>
            <span><span class="name">{step.name}</span>{#if step.text}<span class="text" class:clock={step.state === 'current'}>{step.text}</span>{/if}
              {#if step.bar !== undefined}<span class="bar" aria-hidden="true"><span style="width: {Math.round(step.bar * 100)}%"></span></span>{/if}</span></li>
        {/each}
      </ol>
    {:else if live && !call.error}
      <!-- One fixed slot under Puck: what the call is doing, and the dots (Clayton, 2026-12-09: show that he waits on
           Puck; the dots rise while he talks). The slot never changes size, so nothing moves. -->
      <p class="state live-state">{word || (call.state === 'working' ? 'Working' : talking ? 'Speaking' : 'Listening')}</p>
      <div class="ear" class:hearing={call.state === 'hearing'} class:thinking={call.state === 'working' && !call.muted} class:quiet={!listening && call.state !== 'working' || call.muted} bind:this={ear} aria-hidden="true">{#each Array(5) as _}<span></span>{/each}</div>
    {:else if word}<p class="state">{word}</p>{/if}
    {#if !setup}{#if call.error && !live}
      <p class="detail error" role="alert">{call.error}</p>
    {:else if call.state === 'preparing' && waited >= 3}
      <p class="detail clock">{clockText}</p>
    {:else if call.error}
      <p class="detail error" role="alert">{call.error}</p>
    {/if}{/if}
  </div>

  {#if controls && live && !setup}
    {#key controls.binding}
      {@const c = controls}
      {@const locked = c.busy || !c.draft.trim()}
      <section class="talk-draft" aria-label="Cue reply">
        {#if c.history?.length}
          <details class="talk-history">
            <summary>{focus ? 'Decision History' : 'Discussion History'}</summary>
            <div>
              {#each c.history as entry}
                <p><small>{entry.label} · {new Date(entry.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</small>{entry.text}</p>
              {/each}
            </div>
          </details>
        {/if}
        <textarea rows="2" aria-label="Talk draft" placeholder="Speak or type a draft" value={c.draft}
          oninput={e => { if (call.controls === c) c.edit(e.currentTarget.value); }}></textarea>
        {#if c.notice}<p class="note" role="status">{c.notice}</p>{/if}
        {#if c.discuss && c.draft.trim()}<p class="note">{#if c.discussDirect}Cue and Puck have separate discussion histories.{' '}{/if}Discussion sends no worker message through Cue. Puck can use tools and act outside Cue without asking first.</p>{/if}
        <div class="actions">
          {#if c.command}<button disabled={locked} onclick={() => { if (call.controls === c) c.command?.(); }}>Run Command · No Send</button>{/if}
          {#if c.discussDirect}<button disabled={locked} onclick={() => { if (call.controls === c) c.discussDirect?.(); }}>Cue · No Tools</button>{/if}
          {#if c.discuss}<button disabled={locked} onclick={() => { if (call.controls === c) c.discuss?.(); }}>{c.discussDirect ? 'Puck · Can Act' : 'Discuss with Cue via Puck'}</button>{/if}
          {#if focus && c.destination}
            <WorkerActions destination={c.destination} draft={c.draft} {locked} correcting={!!c.correcting} ambiguous={c.ambiguous} review={c.review}
              ask={c.askWorker && (() => { if (call.controls === c) c.askWorker?.(); })}
              answer={c.send && (() => { if (call.controls === c) c.send?.(); })} />
          {/if}
        </div>
      </section>
    {/key}
  {/if}

  <footer>
    {#if setup}
      <button onclick={() => endCall()}>Cancel</button>
    {:else if live}
      <button class="round" aria-pressed={call.muted} aria-label={call.muted ? 'Unmute' : 'Mute'} title={call.muted ? 'Unmute' : 'Mute'} onclick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} size={20} /></button>
      <button class="end" onclick={() => endCall()}><Icon name="hangup" size={20} />End</button>
      <button class="min" title="The call goes on in the corner (Esc)" onclick={minimize}>Minimize</button>
    {:else}
      <button onclick={minimize}>Close</button>
      {#if target && !pretending()}<button class="primary" onclick={(e) => { const t = target, from = e.currentTarget; if (t) void requestVoice('talk', () => startCall({ ...t, opening: undefined, deck: undefined, asks: undefined }), from); }}>Call Again</button>{/if}
    {/if}
  </footer>
</div>

<style>
  /* Above the rail and the Work drawer, below menus, toasts and dialogs. The ground is the project's colour, or the
     accent for Puck, so a glance tells which work the call is about. */
  .talk-mode { position: fixed; inset: 0; z-index: 40; display: grid; grid-template-rows: auto minmax(0, 1fr) auto auto; justify-items: center; padding: var(--sp-6, 32px) var(--sp-5) var(--sp-5); box-sizing: border-box; background-color: var(--bg); color: var(--fg); outline: none; transition: background-color .6s ease; }
  /* Neutral until a project is in focus, as on Home; then that project's colour, crossfading when the talk moves. */
  /* On a project the ground takes a light tint of its colour, with the pill (Clayton, 2026-12-09). */
  .talk-mode.has-project { background-color: color-mix(in srgb, var(--project) 14%, var(--bg)); }
  @media (prefers-reduced-motion: reduce) { .talk-mode { transition: none; } }
  .fly { height: 100%; display: flex; align-items: flex-end; justify-content: center; }
  /* Reserve a stable header, but let an ask's question wrap instead of clipping its distinguishing words. */
  header { --title: clamp(26px, 3.2vw, 40px); text-align: center; max-width: 900px; height: calc(24px + 6px + 2.3 * var(--title) + var(--sp-2) + var(--text-s) * 1.5); overflow: hidden; }
  header:has(.question) { min-height: min-content; overflow-wrap: anywhere; }
  .question { margin: var(--sp-2) 0 0; font-size: var(--text-l, 18px); text-wrap: balance; }
  header h1 { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  /* The theme's own type (ui/lib/cue.css): the project as Home labels it, the title as Home's ask heading, larger. */
  .where { margin: 0; height: 24px; }
  /* The pill follows the theme's own controls: a soft tint with no border by default, square where the theme is square,
     and a hard ink border in Neo-Brutal (Clayton, 2026-12-09: a pass across themes; not every theme wants a border). */
  .pill { display: inline-flex; align-items: center; gap: 7px; height: 24px; padding: 0 11px; border-radius: min(12px, var(--radius-m, 12px)); font-size: 12px; line-height: 1; font-weight: var(--weight-strong); letter-spacing: .05em; text-transform: uppercase; color: var(--fg); background: color-mix(in srgb, var(--project, var(--fg)) 18%, var(--bg)); transition: background-color .6s ease; }
  .pill i { width: 7px; height: 7px; border-radius: 4px; background: var(--project, var(--muted)); }
  .pill.neutral { background: color-mix(in srgb, var(--fg) 7%, var(--bg)); color: var(--muted); }
  .pill.neutral i { background: var(--muted); }
  :global([data-cue-controls=hard]) .pill { box-shadow: inset 0 0 0 2px var(--fg); color: var(--fg); }
  :global([data-cue-controls=outline]) .pill { box-shadow: inset 0 0 0 1px var(--rule-strong); }
  :global([data-cue-controls=square]) .pill i, :global([data-cue-controls=outline]) .pill i { border-radius: 0; }
  h1 { margin: 6px 0 0; font-family: var(--cue-display, var(--font)); font-size: var(--title); line-height: 1.15; font-weight: var(--weight-medium); letter-spacing: -.025em; text-wrap: balance; }
  :global([data-cue-heading=serif]) h1 { font-weight: 400; letter-spacing: -.01em; }
  .note { margin: var(--sp-2) 0 0; color: var(--muted); font-size: var(--text-s); }
  .stage { display: flex; align-items: center; justify-content: center; min-height: 0; width: 100%; padding: var(--sp-4) 0; }
  .figure { height: min(100%, 85vw); max-height: 62vh; display: flex; align-items: flex-end; justify-content: center; transform-origin: 50% 95%; transition: opacity .3s; }
  /* The eye layer covers the image's own box: a box wider than the image would draw the eyes beside it. */
  .figure :global(.live-puck), .figure :global(.live-puck-body) { height: 100%; width: fit-content; }
  /* His lean toward the pointer turns around his middle too, not his feet. */
  .figure :global(.live-puck) { transform-origin: 50% 50%; }
  /* No max-width: it would letterbox the image inside its box, and the eyes would land above his head. The figure's
     height cap keeps a tall, narrow window from making him wider than it (every avatar is about as wide as tall, or less). */
  .figure :global(img.puck) { height: 100%; width: auto; display: block; }
  header.hidden { visibility: hidden; }
  /* Setup: Puck waits small just above the checklist, then grows into place. */
  .grow { height: 100%; display: flex; align-items: flex-end; justify-content: center; transform-origin: 50% 100%; transition: transform .7s cubic-bezier(.2, .8, .2, 1); }
  .stage.setup .grow { transform: translateY(-20vh) scale(.32); }
  .now { transition: transform .7s cubic-bezier(.2, .8, .2, 1); }
  .setting-up .now { transform: translateY(-20vh); }
  @media (prefers-reduced-motion: reduce) { .now { transition: none; } }
  @media (prefers-reduced-motion: reduce) { .grow { transition: none; } }
  .setup-title { margin: 0 0 var(--sp-3); font-size: var(--text-l, 18px); font-weight: var(--weight-medium); }
  .steps { list-style: none; margin: 0 auto; padding: 0; display: grid; gap: var(--sp-2); width: max-content; max-width: 100%; text-align: left; }
  .steps li { display: grid; grid-template-columns: 18px 1fr; gap: var(--sp-2); align-items: start; }
  .steps li > span:last-child { display: grid; }
  .steps .name { font-size: var(--text-m); }
  .steps .text { color: var(--muted); font-size: var(--text-s); }
  .steps .next .name { color: var(--muted); }
  .mark { width: 16px; height: 16px; margin-top: 3px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--rule-strong); display: inline-flex; align-items: center; justify-content: center; }
  .steps .current .mark { box-shadow: inset 0 0 0 2px var(--accent); }
  .steps .done .mark { background: var(--accent-fill); color: var(--on-accent); box-shadow: none; }
  .bar { display: block; width: 220px; height: 3px; margin-top: 6px; border-radius: 2px; background: color-mix(in srgb, var(--fg) 12%, transparent); }
  .bar span { display: block; height: 100%; border-radius: 2px; background: var(--accent); }
  .now { text-align: center; width: min(760px, 100%); height: 8em; }
  .setting-up .now, .now:has(.error) { height: auto; }
  .state { margin: 0; font-size: clamp(22px, 3vw, 32px); font-weight: var(--weight-medium); color: var(--fg); }
  .detail { margin: var(--sp-2) auto 0; max-width: 520px; color: var(--muted); text-wrap: balance; }
  .detail.error { color: var(--danger); }
  .talk-mode:has(.talk-draft) { grid-template-rows: auto minmax(120px, 1fr) auto minmax(0, auto) auto; overflow: auto; }
  .talk-mode:has(.talk-draft) .now { height: auto; }
  .talk-mode:has(.talk-draft) .stage { overflow: auto; container-type: size; }
  .talk-mode:has(.talk-draft) .figure { max-height: 100cqh; }
  .talk-mode:has(.talk-history[open]) { grid-template-rows: auto minmax(80px, 1fr) auto minmax(0, auto) auto; }
  .talk-mode:has(.talk-history[open]) header { height: auto; }
  .talk-mode:has(.talk-history[open]) .now { display: flex; justify-content: center; align-items: center; gap: var(--sp-3); }
  .talk-mode:has(.talk-history[open]) .ear { margin: 0; }
  @media (max-width: 760px) {
    .talk-mode:has(.talk-history[open]).showing .fly { display: none; }
  }
  .talk-draft { width: min(640px, 100%); min-width: 0; overflow: auto; padding: 3px; box-sizing: border-box; }
  .talk-history { text-align:left; margin-bottom:var(--sp-2); }
  .talk-history summary { cursor:pointer; }
  .talk-history div { max-height:22vh; overflow:auto; }
  .talk-history p { white-space:pre-wrap; overflow-wrap:anywhere; margin:var(--sp-2) 0; }
  .talk-history small { display:block; color:var(--muted); }
  .talk-draft [role=status] { white-space:pre-wrap; overflow-wrap:anywhere; max-height:6em; overflow:auto; }
  .talk-draft textarea { width: 100%; box-sizing: border-box; font: inherit; resize: vertical; padding: var(--sp-3); }
  .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--sp-2); margin-top: var(--sp-2); }
  .actions button { overflow-wrap: anywhere; white-space: normal; }
  footer { min-height: 52px; display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: var(--sp-3); margin-top: var(--sp-4); }
  .round { width: 52px; height: 52px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
  .round[aria-pressed='true'] { background: var(--accent-fill); color: var(--on-accent); }
  .end { height: 52px; padding: 0 var(--sp-5); border-radius: 26px; display: inline-flex; align-items: center; gap: var(--sp-2); background: var(--danger-fill); color: var(--on-fill); border-color: transparent; font-size: var(--text-m); }
  .end:hover { background: var(--danger-fill-hover); }
  .min { height: 52px; padding: 0 var(--sp-4); border-radius: 26px; }
  .clock { font-variant-numeric: tabular-nums; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  /* Listening: five dots in the accent, resting low; they rise in a wave while he talks. */
  .ear { display: flex; justify-content: center; align-items: center; gap: 10px; height: 44px; margin-top: var(--sp-2); }
  .ear span { width: 10px; height: 10px; border-radius: 5px; background: var(--accent); opacity: .45; transition: opacity .2s; }
  .ear.hearing span { opacity: 1; }
  .ear.hearing:not(.metered) span { animation: ear 0.9s ease-in-out infinite; }
  .ear span:nth-child(2) { animation-delay: .12s; --k: .8; } .ear span:nth-child(3) { animation-delay: .24s; --k: 1; }
  .ear span:nth-child(4) { animation-delay: .36s; --k: .7; } .ear span:nth-child(1) { --k: .5; } .ear span:nth-child(5) { animation-delay: .48s; --k: .45; }
  /* Metered: each dot grows with his voice, the middle most. */
  .ear.metered span { height: calc(10px + var(--mic, 0) * var(--k, 1) * 26px); opacity: calc(.45 + var(--mic, 0) * 1.2); transition: height .08s linear; }
  /* Working: the dots fade in turn, slowly. */
  .ear.thinking span { animation: think 1.6s ease-in-out infinite; }
  @keyframes think { 0%, 100% { opacity: .2; } 40% { opacity: .8; } }
  .ear.quiet { visibility: hidden; }
  /* The state label answers the pill at the top: the same small tracked capitals, so the two frame Puck. */
  .live-state { font-size: 12px; font-weight: var(--weight-strong); letter-spacing: .05em; text-transform: uppercase; color: var(--muted); line-height: 24px; }
  @keyframes ear { 50% { height: 34px; } }
  @media (prefers-reduced-motion: reduce) { .ear.hearing:not(.metered) span { animation: none; height: 22px; } .ear.thinking span { animation: none; opacity: .6; } .pill, .ear span { transition: none; } }
  /* A block from the report: Puck steps aside, smaller, and the block takes the stage beside him (stacked when narrow). */
  .stage { gap: var(--sp-6, 32px); }
  .figure { transition: opacity .3s, max-height .6s cubic-bezier(.2, .8, .2, 1); }
  /* Puck and the block share the stage's middle line; his height is fixed so his eyes stay on his face. */
  .showing .fly, .showing .grow { height: auto; }
  .showing .figure { height: 30vh; max-height: 30vh; }
  /* No frame of its own: a table, code or an image brings its own, and a list reads as text. */
  .visual { position: relative; flex: 0 1 auto; width: min(680px, 56vw); max-height: 100%; overflow: auto; margin: 0; text-align: left; font-size: var(--text-m); }
  .visual :global(img) { max-width: 100%; height: auto; display: block; }
  .visual :global(.gallery img) { max-height: max(120px, 100cqh - 7rem); object-fit: contain; }
  .visual :global(pre) { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .visual :global(:first-child) { margin-top: 0; } .visual :global(:last-child) { margin-bottom: 0; }
  .visual .copy { position: absolute; top: 8px; right: 10px; font-size: 12px; }
  @media (max-width: 760px) { .showing .stage { flex-direction: column; gap: var(--sp-4); } .showing .figure { height: 18vh; max-height: 18vh; } .visual { width: 100%; max-height: none; flex: 1 1 auto; min-height: 0; overflow: auto; } .showing .stage { overflow: hidden; } }
  @media (prefers-reduced-motion: reduce) { .figure { transition: none; } }
  .min { display: inline-flex; align-items: center; gap: var(--sp-2); }
</style>
