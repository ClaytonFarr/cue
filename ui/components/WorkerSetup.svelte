<script lang="ts">
  import skill from '../../.agents/skills/reporting-cue-decisions/SKILL.md?raw';
  const install = (window as any).cueShell?.installWorkerSkill;
  let message = $state('');
  let preview: HTMLTextAreaElement;
  async function copy() {
    try {
      await navigator.clipboard.writeText(skill);
      message = 'Copied. No files changed.';
    } catch {
      preview.focus();
      preview.select();
      message = 'Copy the selected text with your keyboard.';
    }
  }
</script>

<section class="group" aria-labelledby="worker-heading">
  <h2 id="worker-heading">Worker Reports</h2>
  <p class="note lead">Ordinary reports work as they are. This optional skill asks workers to include evidence, a recommendation and one question when they need your decision.</p>
  <details>
    <summary>Review Worker Skill</summary>
    <p class="note">{install ? 'Choose a project folder to add' : 'Save the text below as'} <strong>.agents/skills/reporting-cue-decisions/SKILL.md</strong>. Cue won’t replace files or edit your rules.</p>
    <textarea readonly bind:this={preview} aria-label="Worker skill" rows="9" value={skill}></textarea>
    <div class="actions">
      {#if install}<button onclick={() => { message = ''; install(skill); }}>Install in Project…</button>{/if}
      <button onclick={copy}>Copy Skill</button>
      <span class="note" role="status">{message}</span>
    </div>
  </details>
</section>

<style>
  summary { cursor: pointer; font-size: var(--text-s); }
  .actions { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); }
  .note { overflow-wrap: anywhere; }
  textarea { box-sizing: border-box; width: 100%; margin: var(--sp-2) 0; resize: vertical; }
</style>
