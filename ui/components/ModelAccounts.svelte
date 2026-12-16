<script lang="ts">
  import type { AccountCommand, AccountStatus } from '../../server/model-accounts.ts';
  import { confirmAction } from '../lib/dialog.svelte.ts';

  let { initial, change }: { initial: AccountStatus; change: (request: AccountCommand) => Promise<AccountStatus> } = $props();
  let updated = $state<AccountStatus>();
  const current = $derived(updated ?? initial);
  let pending = $state(''), error = $state('');
  const methods = {
    unchecked: 'Sign in outside Cue with claude auth login.',
    missing: 'Install Claude Code, then sign in outside Cue.',
    'signed-out': 'Signed out. Run claude auth login outside Cue.',
    'api-key': 'API key detected. It uses separate billing. Cue will not use it.',
    cloud: 'Cloud billing detected. Cue will not use this account.',
    unknown: 'Cue could not verify this login or its billing method.',
    'claude.ai': 'Claude Code reports a Claude.ai login.',
  };
  async function update(request: AccountCommand) {
    if (pending) return;
    if (request.action === 'disconnect' && !await confirmAction({ title: `Disconnect ${current.accounts[request.index].name}?`,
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
  <p class="note">The agent you select receives your message and the full discussion for that ask, including earlier turns with other agents. You can revoke access on the ask.</p>
  <h3>Signed-in Accounts</h3>
  <div class="item">
    <div class="set">
      <span>ChatGPT via Codex</span>
      <button disabled={!!pending} onclick={() => update({ action: 'login' })}>{current.accounts.length ? 'Add Account' : 'Sign in with ChatGPT'}</button>
    </div>
    <p class="note">Cue saves your login on this Mac. Codex uses your ChatGPT plan or credits. <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Usage and Access</a></p>
    {#each current.accounts as account, index}
      <div class="set account">
        <span>{account.name}</span>
        <div class="controls">
          {#if current.selected === index && !current.notice}<span class="value">Selected</span>
          {:else if account.saved}<button disabled={!!pending} onclick={() => update({ action: 'resume', index })}>Use Account</button>{/if}
          <button disabled={!!pending} onclick={() => update({ action: 'login', index })}>Sign In Again</button>
          {#if account.saved}<button disabled={!!pending} onclick={() => update({ action: 'disconnect', index })}>Disconnect</button>{/if}
        </div>
      </div>
    {/each}
  </div>
  <div class="item">
    <div class="set">
      <span>Claude Code</span>
      <div class="controls">
        <button disabled={!!pending} onclick={() => update({ action: 'check' })}>Check Login</button>
        {#if current.selected === 'claude' && !current.notice}<span class="value">Selected</span>
        {:else if current.claude === 'claude.ai'}<button disabled={!!pending} onclick={() => update({ action: 'claude' })}>Use Claude Code</button>{/if}
      </div>
    </div>
    <p class="note" role="status">{methods[current.claude]}</p>
    {#if current.claude === 'claude.ai'}
      <p class="note">The Agent SDK uses Commercial Terms. Anthropic can block access or change billing without notice, including charging usage credits.</p>
    {/if}
  </div>
  <h3>Amp</h3>
  <div class="item set">
    <span>Puck</span>
    {#if current.selected === 'puck' && current.explicit}<span class="value">Selected</span>
    {:else}<button disabled={!!pending} onclick={() => update({ action: 'puck' })}>Use Puck</button>{/if}
  </div>
  {#if error}<p class="note error" role="alert">{error}</p>
  {:else if pending || current.notice}<p class="note" role="status">{pending || current.notice}</p>{/if}
</section>

<style>
  .account { margin-top: var(--sp-2); }
  .controls { flex-wrap: wrap; }
</style>
