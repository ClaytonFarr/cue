<script lang="ts">
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { loadPuck, puck } from '../lib/puck.svelte.ts';
  import ModelPicker from './ModelPicker.svelte';

  /**
   * The model menu for Puck and Spaces (docs/capability-map.md, Puck). It lists Amp's models and shows the one this
   * conversation runs: the model of its latest reply, or for a new Puck conversation Puck's default. Amp changes a
   * Puck conversation's or a Space's model only from its own app (`setThreadSpaceModels`, refused to an access token,
   * O 2026-12-08), so a pick opens this conversation in Amp, where its composer's picker changes it from the next
   * message. Before a conversation exists (Home, a new Puck topic), a pick opens Puck's default in Amp's settings.
   */
  let { kind, thread = null, ranOn = null }: { kind: 'puck' | 'space'; thread?: string | null; ranOn?: string | null } = $props();
  let pick = $state<{ model: string; effort: string; fast: boolean } | null>(null);
  loadPuck();
  const current = $derived(ranOn ? { model: ranOn } : kind === 'puck' ? puck.settings?.model ?? null : null);
  $effect(() => {
    if (!pick) return;
    pick = null;
    const what = kind === 'space' ? 'this Space' : thread ? 'this conversation' : "Puck's default";
    const url = thread ? `https://ampcode.com/threads/${thread}` : 'https://ampcode.com/settings/model-selector';
    confirmAction({
      title: thread ? `Change ${kind === 'space' ? "This Space's" : "This Conversation's"} Model in Amp?` : "Change Puck's Model in Amp?",
      body: thread
        ? `Amp lets only its own app change the model of ${what}. Pick it in Amp's composer there; it applies from the next message and changes only ${what}.`
        : 'New Puck conversations start on the model set under Puck and Spaces in Amp’s Model Selector settings. Amp lets only that page change it.',
      action: thread ? 'Open in Amp' : 'Open Amp Settings',
    }).then((ok) => ok && window.open(url, '_blank', 'noreferrer'));
  });
</script>

<ModelPicker {current} fast={kind === 'puck' && Boolean(puck.settings?.fast)} hint={thread ? 'The model this conversation runs; Amp changes it in its own app' : puck.settings?.pinned === false ? 'The model of your latest Puck reply; Amp sets the default in its settings' : 'The model new Puck conversations start on; Amp changes it in its settings'} bind:value={pick} />
