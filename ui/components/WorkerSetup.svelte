<script lang="ts">
  import source from '../../.agents/skills/reporting-cue-decisions/SKILL.md?raw';

  // A project receiving this file has neither Cue's checkout nor its format reference.
  const skill = source.replace('[Cue block](../../../docs/worker-reports.md#cue-blocks)', 'Cue block') + `
## Cue blocks

Use a closed Markdown fence like the example above. Choose one label and put exactly one matching block inside:

- cue-timeline: a list or table in time order.
- cue-comparison: a table with at least two columns.
- cue-number: one plain value. Put its label and units outside the fence.
- cue-chart, cue-map or cue-diagram: a Markdown image or link to the finished visual, with an absolute HTTP(S) URL. Cue does not draw it from code or data.

For ordinary Markdown, optional labels are cue-table, cue-list, cue-checklist, cue-quote, cue-image, cue-link, cue-code and cue-diff. Use tilde fences inside backticks for code and diffs.
`;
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
    <p class="note">To use it in one project, save the text below as <strong>.agents/skills/reporting-cue-decisions/SKILL.md</strong> in that project. Review any existing file first. Cue won’t edit your rules.</p>
    <textarea readonly bind:this={preview} aria-label="Worker skill" rows="9" value={skill}></textarea>
    <div class="set"><span class="note" role="status">{message}</span><button onclick={copy}>Copy Skill</button></div>
  </details>
</section>

<style>
  summary { cursor: pointer; font-size: var(--text-s); }
  .note { overflow-wrap: anywhere; }
  textarea { box-sizing: border-box; width: 100%; margin: var(--sp-2) 0; resize: vertical; }
</style>
