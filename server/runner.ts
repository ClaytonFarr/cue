import { LABEL_PREFIX, RUNNER_ID } from './config.ts';
import { jobInfo, loadJob } from './supervisor.ts';

/**
 * The Mac runner (docs/build-plan.md, "Runner"). New Chat on the Mac runs on the client's own runner
 * (`cue-<LocalHostName>`; `amc-<LocalHostName>` on a Mac installed before the rename), a launchd job the helper starts, so it runs while the Mac app is open: the app stops every job
 * when it quits; launchd restarts it when it crashes. Decided 2026-12-09 (owner): always this runner; the choice of
 * Amp's app runner (Settings > This Mac) is gone.
 */

const LABEL = `${LABEL_PREFIX}.runner`;

/** Starts the client's own runner job. */
export async function ensureRunner() {
  const job = await jobInfo(LABEL);
  if (job.loaded) return;
  if (await loadJob(LABEL)) console.log(`runner ${RUNNER_ID} started`);
  else console.error(`runner: no job file for ${LABEL}; run pnpm install-app`);
}
