<script lang="ts">
  import { waitingQuestions, orderedWork, workStatus, type CoordinatorRead } from '../lib/coordinator.ts';

  async function load() {
    const response = await fetch('/api/coordinator?workOnly=1');
    if (!response.ok) throw new Error();
    const read: Pick<CoordinatorRead, 'scope' | 'work' | 'observedAt'> | {
      report: { title: string; message: string; text: string; relayedOpening: boolean }
    } = await response.json();
    if ('report' in read) return read;
    const waiting = waitingQuestions(read, () => false);
    const ids = new Set(waiting.map(w => w.id));
    return { waiting, other: orderedWork(read.work.filter(w => !ids.has(w.id))), at: new Date(read.observedAt) };
  }
</script>

<section class="cue">
  <main>
    <p>Cue · Read-only trial</p>
    {#await load()}
      <p role="status">Checking work…</p>
    {:then snapshot}
      {#if 'report' in snapshot}
        <h1>{snapshot.report.title}</h1>
        <p>Current waiting status unknown. {snapshot.report.relayedOpening ? 'Another thread relayed the opening request.' : ''}</p>
        <h2>Latest Report</h2>
        <article class="report">{snapshot.report.text}</article>
        <p>Source message: {snapshot.report.message}</p>
      {:else}
        <h1>What’s in play</h1>
        <p>Recent work at {snapshot.at.toLocaleTimeString()}. Older work may be missing.</p>
        <h2>Waiting for input · {snapshot.waiting.length}</h2>
        {#if snapshot.waiting.length}
          <p>Check who should answer in Amp. Cue hasn’t opened these chats.</p>
          {#each snapshot.waiting as row}
            {@const group = row.parentTitle ?? row.projectName}
            <article><strong>{group ? `${group} / ` : ''}{row.title}</strong><div>{row.asking}</div></article>
          {/each}
        {:else}<p>No current waiting flags in this list.</p>{/if}
        {#if snapshot.other.length}
          <h2>Other recent work</h2>
          {#each snapshot.other as row}
            <article>{row.title} · {workStatus(row).label}</article>
          {/each}
        {/if}
      {/if}
    {:catch}
      <p role="alert">Cue couldn’t verify the saved Amp CLI login or load work. Check your connection and reopen the trial.</p>
    {/await}
  </main>
</section>

<style>
  section { width:100%; height:100%; overflow:auto; color:var(--fg); background:var(--bg); }
  main { max-width:var(--measure); margin:auto; padding:clamp(20px,6vw,60px) 24px; overflow-wrap:anywhere; }
  p { color:var(--muted); margin:0 0 12px; }
  h2 { margin:32px 0 8px; font-size:18px; font-weight:500; }
  article { padding:12px 0; border-top:1px solid var(--rule); }
  .report { white-space:pre-wrap; }
  strong { font-weight:500; }
</style>
