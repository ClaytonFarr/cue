<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { BASE } from '../lib/api.ts';
  import { demoAnswer, demoState } from '../lib/demo-states.ts';

  /**
   * Sign in to Amp from the page (server/sign-in.ts): the helper starts Amp's own sign-in and opens it in the browser;
   * the page shows the code Amp asks the person to match, and continues once Amp has their key. If the helper can't
   * start it, the page falls back to the same command in Terminal. Either way it is the CLI's sign-in, so one made in
   * Terminal earlier counts too.
   * `again`: the account was signed in, but Amp no longer accepts it (Couldn't Reconnect); only a working account
   * continues then, since a key Amp refuses also isn't "signed out".
   */
  let { again = false, oncancel }: { again?: boolean; oncancel?: () => void } = $props();
  let step = $state<'start' | 'opening' | 'waiting' | 'terminal'>(untrack(() => again) ? 'opening' : 'start');
  let link = $state<{ url: string; code: string; opened?: boolean } | null>(null);
  // Cancel ends the sign-in the helper started, so it can go back to checking the saved account.
  function cancel() {
    if (!demoState()) void fetch(`${BASE}api/sign-in`, { method: 'DELETE' }).catch(() => {});
    oncancel?.();
  }

  async function open() {
    step = 'opening';
    const demo = demoAnswer('sign-in', 'POST');
    try {
      if (demo === 'hang') return;
      if (demo) { await new Promise(r => setTimeout(r, demo.delay ?? 600)); if (demo.status >= 400) throw new Error(); link = demo.body as typeof link; }
      else {
        const r = await fetch(`${BASE}api/sign-in`, { method: 'POST' });
        if (!r.ok) throw new Error();
        link = await r.json();
      }
      step = 'waiting';
    } catch { step = 'terminal'; }
  }
  // Sign In Again is already the person's click: open Amp at once.
  onMount(() => { if (again) void open(); });

  // Signed in (here, or in Terminal): reload into Cue. A demo state never reloads.
  $effect(() => {
    if ((again && step === 'start') || demoState()) return;
    let asking = false;
    const t = setInterval(async () => {
      if (asking) return;
      asking = true;
      const r = await fetch(`${BASE}api/signed-in`, { cache: 'no-store' }).catch(() => null);
      const j = r ? await r.json().catch(() => ({})) : null;
      asking = false;
      // Signed out, and the account check now gives another answer (such as a key it can't confirm yet): reload, so
      // the page shows that state instead of still waiting for a sign-in that already happened.
      if (r && (r.ok || (!again && j?.code !== 'AMP_SIGNED_OUT'))) location.reload();
    }, 3000);
    return () => clearInterval(t);
  });
</script>

{#snippet pulse()}<span class="pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>{/snippet}
{#if step === 'start' || step === 'opening'}
  <div class="actions"><button class="primary" disabled={step === 'opening'} onclick={open}>{step === 'opening' ? 'Opening Amp…' : 'Sign In with Amp'}</button></div>
  <p class="note">Uses the same sign-in as Amp in Terminal. No account yet? <a href="https://ampcode.com/" target="_blank" rel="noopener noreferrer">Create one free</a>.</p>
{:else if step === 'waiting' && link}
  <p>Confirm in your browser. Amp shows this code:</p>
  <code class="command" aria-label="Sign-in code">{link.code}</code>
  <div class="actions" role="status">{@render pulse()}<span class="note">Waiting for you to confirm</span></div>
  <p class="note"><a href={link.url} target="_blank" rel="noopener noreferrer">{link.opened === false ? 'Open Amp' : 'Open Amp Again'}</a>{#if oncancel}<span aria-hidden="true">&ensp;·&ensp;</span><button class="link" onclick={cancel}>Cancel</button>{/if}</p>
{:else}
  <p>Sign-in didn't open here. Run this in Terminal instead:</p>
  <code class="command">amp login</code>
  <div class="actions" role="status">{@render pulse()}<span class="note">Waiting for you to sign in</span></div>
  {#if oncancel}<p class="note"><button class="link" onclick={cancel}>Cancel</button></p>{/if}
{/if}
