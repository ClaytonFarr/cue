<script lang="ts">
  import type { ScreenMove, ScreenReport, StageChoice } from '../lib/cue-screen.ts';
  import CueEvidence from './CueEvidence.svelte';

  let { text, message, revision, move, stage = false, choice, onpick, onmanual, assistance }: ScreenReport & {
    assistance?: { generation: string; revision: number; source: { thread: string; message: string; hash: string } };
    move?: ScreenMove;
    stage?: boolean;
    choice?: StageChoice;
    onpick?: (choice: StageChoice) => void;
    onmanual?: () => void;
  } = $props();
</script>

<!-- Keep manual expansion and media state across moves, never across revisions. -->
{#key JSON.stringify([assistance?.generation, assistance?.source.thread, message, revision || text])}
  <CueEvidence {text} messageId={message} {revision} {move} {stage} {choice} {onpick} {onmanual} {assistance} />
{/key}
