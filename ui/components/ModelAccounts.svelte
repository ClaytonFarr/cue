<script lang="ts">
  import type { AccountCommand, AccountStatus } from '../../server/model-accounts.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';

  let { initial, change }: { initial: AccountStatus; change: (request: AccountCommand) => Promise<AccountStatus> } = $props();
  let updated = $state<AccountStatus>();
  const current = $derived(updated ?? initial);
  let pending = $state(''), error = $state('');
  const methods = {
    unchecked: 'Check your existing login or run claude auth login outside Cue.',
    missing: 'Cue could not find Claude Code. Install it separately, then sign in there.',
    'signed-out': 'Signed out. Run claude auth login outside Cue.',
    'api-key': 'API key detected. It uses separate billing. Cue will not use it.',
    cloud: 'Cloud billing detected. Cue will not use this account.',
    unknown: 'Cue could not verify this login or its billing method.',
    'claude.ai': 'Claude Code login:',
  };
  async function update(request: AccountCommand) {
    if (pending) return;
    if (request.action === 'disconnect' && !await confirmAction({ title: `Disconnect ${current.accounts.find(a => a.id === request.id)!.name}?`,
      body: 'Cue will remove the saved login and ask ChatGPT to revoke access. You can sign in again.', action: 'Disconnect', danger: true })) return;
    pending = request.action === 'login' ? 'Complete sign-in in your browser.' : 'Checking account…';
    error = '';
    try { updated = await change(request); }
    catch (e) { error = e instanceof Error ? e.message : 'Could not update the account.'; }
    finally { pending = ''; window.dispatchEvent(new Event('cue-agent-changed')); }
  }
</script>

<section class="group" aria-labelledby="model-heading">
  <h2 id="model-heading">Cue Agent</h2>
  <p class="note">Choose an agent before submitting an ask. Cue remembers your choice on this Mac. The agent receives your message and the full discussion for that ask, including earlier turns with other agents. You can revoke access on the ask.</p>
  <h3>Signed-in Accounts</h3>
  <div class="item">
    <div class="set">
      <span>ChatGPT via Codex</span>
      {#if current.codexAvailable}
        <button disabled={!!pending} onclick={() => update({ action: 'login' })}>{current.accounts.length ? 'Add Account' : 'Sign in with ChatGPT'}</button>
      {:else}<span class="value">Unavailable</span>{/if}
    </div>
    {#if current.codexAvailable}
      <p class="note">Sign in through your browser to save and select an account on this Mac. Cue includes Codex and does not use a separate Codex login. Usage can count against your ChatGPT plan or credits. <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Usage and Access</a></p>
    {:else}
      <p class="note">Cue cannot run its copy of Codex. Repair Cue or choose another agent.</p>
    {/if}
    {#each current.accounts as account (account.id)}
      <div class="set account" role="group" aria-label={account.name}>
        <span>{account.name}{account.saved ? '' : ' (signed out)'}</span>
        <div class="controls">
          {#if current.selected === account.id}<span class="value">{current.blocked ? 'Selected but unavailable' : 'Selected'}</span>
          {:else if account.saved && current.codexAvailable}<button disabled={!!pending} onclick={() => update({ action: 'resume', id: account.id })}>Use Account</button>{/if}
          {#if current.codexAvailable}<button disabled={!!pending} onclick={() => update({ action: 'login', id: account.id })}>Sign In Again</button>{/if}
          {#if account.saved}<button disabled={!!pending} onclick={() => update({ action: 'disconnect', id: account.id })}>Disconnect</button>{/if}
        </div>
      </div>
    {/each}
  </div>
  <div class="item">
    <div class="set">
      <span>Claude Code</span>
      <div class="controls">
        <button disabled={!!pending} onclick={() => update({ action: 'check' })}>Check Login</button>
        {#if current.selected === 'claude'}<span class="value">{current.blocked ? 'Selection unavailable' : 'Selected'}</span>{/if}
        {#if current.claudeEmail && (current.selected !== 'claude' || current.blocked)}
          <button disabled={!!pending} onclick={() => update({ action: 'claude', email: current.claudeEmail! })}>Use Claude Code</button>
        {/if}
      </div>
    </div>
    <p class="note" role="status">{methods[current.claude]} {current.claudeEmail ?? ''}</p>
    <p class="note">Claude Code manages sign-in. Commercial Terms apply to the Agent SDK. Anthropic may block access or rebill Claude plan usage without notice. It may charge usage credits or a linked Console organization.</p>
  </div>
  <h3>Amp</h3>
  <div class="item set">
    <span>Puck</span>
    {#if current.selected === 'puck' && current.explicit}<span class="value">Selected</span>
    {:else}<button disabled={!!pending} onclick={() => update({ action: 'puck' })}>Use Puck on Amp</button>{/if}
  </div>
  <p class="note">Background readings use Puck and your Amp billing. To use Puck for asks, select it here. If your agent signs out, you can still read the discussion. Sign in again or choose another agent, then resubmit your draft.</p>
  {#if error}<p class="note error" role="alert">{error}</p>
  {:else if pending || current.notice}<p class="note" role="status">{pending || current.notice}</p>{/if}
</section>

<style>
  .account { margin-top: var(--sp-2); }
  .note, .account { overflow-wrap: anywhere; }
  .controls { flex-wrap: wrap; }
</style>
