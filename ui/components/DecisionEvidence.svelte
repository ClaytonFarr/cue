<script lang="ts">
  import type { ScreenMove, ScreenReport } from '../lib/cue-screen.ts';
  import CueEvidence from './CueEvidence.svelte';

  let { text, message, revision, move, stage = false }: ScreenReport & {
    move?: ScreenMove;
    stage?: boolean;
  } = $props();
</script>

<!-- Keep manual expansion and media state across moves, never across revisions. -->
{#key `${message.length}:${message}${revision || text}`}
  <CueEvidence {text} messageId={message} {revision} {move} {stage} />
{/key}
