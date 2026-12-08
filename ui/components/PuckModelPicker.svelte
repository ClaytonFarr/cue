<script lang="ts">
  import { confirmAction } from '../lib/dialog.svelte.ts';
  import { loadPuck, puck } from '../lib/puck.svelte.ts';
  import ModelPicker from './ModelPicker.svelte';

  /**
   * The model menu for Puck. Puck runs every conversation on one model, an Amp setting (mode_model_overrides.puck),
   * which Amp's own composer changes for all Puck conversations. Amp refuses that change from an access token, so a
   * pick here opens Amp's settings page instead (docs/capability-map.md, Puck).
   */
  let pick = $state<{ model: string; effort: string; fast: boolean } | null>(null);
  loadPuck();
  $effect(() => {
    if (!pick) return;
    pick = null;
    const url = puck.settings?.settingsURL ?? 'https://ampcode.com/settings';
    confirmAction({
      title: "Change Puck's Model?",
      body: "Puck runs every conversation on one model, set in Amp's settings. Amp lets only its settings page change it.",
      action: 'Open Amp Settings',
    }).then((ok) => ok && window.open(url, '_blank', 'noreferrer'));
  });
  // Coming back from Amp's settings page shows the new model.
  $effect(() => {
    const again = () => loadPuck(true);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  });
</script>

{#if puck.settings?.model}<ModelPicker current={puck.settings.model} fast={puck.settings.fast} bind:value={pick} />{/if}
