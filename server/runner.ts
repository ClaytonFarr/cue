import { amp } from './amp/cli.ts';
import { LABEL_PREFIX, RUNNER_ID } from './config.ts';
import { appSettings } from './settings.ts';
import { jobInfo, loadJob, unloadJob } from './supervisor.ts';

/**
 * The Mac runner (docs/build-plan.md, "Runner"). New Chat on the Mac runs on one runner on this Mac: the client's own
 * (`amc-<LocalHostName>`, a launchd job the helper starts, so it runs while the Mac app is open: the app stops every
 * job when it quits; launchd restarts it when it crashes), or Amp's app's (`<LocalHostName>-amp-app`, which runs while
 * Amp's app is open). The `runner` setting says which; while it is unset the client's own runs, and the page asks once
 * when Amp's app runner is live too.
 */

const LABEL = `${LABEL_PREFIX}.runner`;

let seen: { at: number; id: string | null } | null = null;
/** Amp's app runner when it runs on this Mac: the running runner whose ID ends in -amp-app (`amp runner list`). */
export async function ampAppRunner(): Promise<string | null> {
  if (seen && Date.now() - seen.at < 15_000) return seen.id;
  let id: string | null = null;
  try {
    const { runners } = JSON.parse(await amp(['runner', 'list', '--json'], { timeoutMs: 10_000 })) as { runners: { runnerId: string }[] };
    id = runners.map((r) => r.runnerId).find((r) => /-amp-app$/.test(r)) ?? null;
  } catch {}
  seen = { at: Date.now(), id };
  return id;
}

/** The runner New Chat on the Mac uses now. */
export async function macRunnerId(): Promise<string> {
  if (appSettings().runner !== 'amp-app') return RUNNER_ID;
  const id = await ampAppRunner();
  if (!id) throw Object.assign(new Error("The Amp desktop app's runner is not running. Open the Amp desktop app, or choose Cue in Settings > This Mac."), { status: 409 });
  return id;
}

/** Starts the client's own runner job, or stops it when Amp's app runner is chosen. The job file stays. */
export async function ensureRunner() {
  const own = appSettings().runner !== 'amp-app';
  const job = await jobInfo(LABEL);
  if (own && !job.loaded) {
    if (await loadJob(LABEL)) console.log(`runner ${RUNNER_ID} started`);
    else console.error(`runner: no job file for ${LABEL}; run pnpm install-app`);
  } else if (!own && job.loaded) {
    await unloadJob(LABEL);
    console.log(`runner ${RUNNER_ID} stopped: New Chat on the Mac uses Amp's app runner`);
  }
}

/** What the page shows: the choice, both runners, and whether to ask. */
export async function runnerState() {
  const choice = appSettings().runner;
  const ampApp = await ampAppRunner();
  const job = await jobInfo(LABEL);
  return {
    choice,
    own: { id: RUNNER_ID, running: Boolean(job.pid) },
    ampApp,
    using: choice === 'amp-app' ? ampApp : RUNNER_ID,
    ask: choice === null && ampApp !== null,
  };
}
