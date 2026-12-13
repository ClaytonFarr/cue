<script lang="ts">
  import type { ScreenMove, ScreenReport, StageChoice } from '../lib/cue-screen.ts';
  import CueEvidence from './CueEvidence.svelte';

  let { text, message, revision, move, stage = false, choice, onpick, onmanual }: ScreenReport & {
    move?: ScreenMove;
    stage?: boolean;
    choice?: StageChoice;
    onpick?: (choice: StageChoice) => void;
    onmanual?: () => void;
  } = $props();
</script>

<!-- Keep manual expansion and media state across moves, never across revisions. -->
{#key `${message.length}:${message}${revision || text}`}
  <CueEvidence {text} messageId={message} {revision} {move} {stage} {choice} {onpick} {onmanual} />
{/key}
