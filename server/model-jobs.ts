export type ModelJob = 'ask' | 'answer' | 'evidence' | 'priority' | 'speech';
type JobRoute = {
  model: string;
  // Connection-wide state even when this job has no selected model. Null
  // clears an earlier direct stop; absent means the router owns the latch.
  stop?: 'limit' | 'unsafe' | null;
  // Helper-owned, thread-free transports only. Recheck identity, grant,
  // background consent and the exact job/model qualification.
  authorized: (job: ModelJob) => boolean;
  toolsOff: true;
  call: (job: ModelJob, prompt: string, tools: readonly [], signal?: AbortSignal) => Promise<
    { toolCalls: readonly unknown[] } & ({ text: string } | { limited: true; outputStarted: boolean })>;
};

export type JobIO = {
  selected?: (job: ModelJob) => string | null;
  direct?: JobRoute | ((job: ModelJob) => JobRoute | undefined);
  amp?: JobRoute;
  // Existing interim readings only, never a substitute for a failed job.
  reading?: (job: 'ask' | 'answer', prompt: string) => Promise<string>;
  signal?: AbortSignal;
};

/** No default routes or synthetic grants. Null is missing evidence, not a negative finding. */
export function modelJobs(io: JobIO = {}) {
  let directStop: JobRoute['stop'], ampStopped = false, usedAmp = false;
  const failed = new Set<ModelJob>();
  const jobs: ModelJob[] = ['ask', 'answer', 'evidence', 'priority', 'speech'];
  function directFor(job: ModelJob) {
    const route = typeof io.direct === 'function' ? io.direct(job) : io.direct;
    const stop = route?.stop;
    if (stop !== undefined) {
      directStop = stop;
      if (stop !== 'limit') usedAmp = false;
    }
    return route;
  }
  const stopped = () => ampStopped || directStop === 'unsafe';
  function eligible(route: JobRoute | undefined, job: ModelJob): route is JobRoute {
    return !stopped() && !io.signal?.aborted && route?.toolsOff === true && !!route.model && io.selected?.(job) === route.model && route.authorized(job) === true;
  }
  function notice() {
    try {
      directFor('ask');
      if (stopped()) return 'Model jobs stopped: Cue could not verify tools stayed off.';
      if (directStop === 'limit') return usedAmp ? 'Direct usage limit reached. Cue used Amp instead.' : 'Direct usage limit reached.';
      if (!failed.size && (io.reading || jobs.some(job => eligible(directFor(job), job) || eligible(io.amp, job)))) return null;
    } catch { /* Unreadable provider state must not prevent Home from loading. */ }
    return 'Model help is unavailable. You can still see waiting threads and send answers.';
  }
  async function run(job: ModelJob, prompt: string, trigger: 'owner' | 'other' | 'unknown' = 'unknown'): Promise<string | null> {
    if (!jobs.includes(job)) throw new Error('Unknown model job');
    const fallback = job === 'speech' ? prompt : null;
    try {
      // Check the persistent stop before considering even an interim reading.
      const provider = directFor(job);
      // Sign in with ChatGPT terms §3.1: consent cannot authorize another user's activity.
      const direct = directStop || trigger !== 'owner' ? undefined : provider;
      for (const route of [direct, io.amp]) {
        if (!eligible(route, job)) continue;
        const result = await route.call(job, prompt, [], io.signal);
        if (!Array.isArray(result?.toolCalls) || result.toolCalls.length) {
          if (route === direct) directStop = 'unsafe';
          else ampStopped = true;
          return fallback;
        }
        if ('limited' in result) {
          if (stopped() || io.signal?.aborted || route !== direct || result.limited !== true) return fallback;
          directStop = 'limit';
          if (result.outputStarted !== false) return fallback;
          continue;
        }
        if (!eligible(route, job)) return fallback;
        if (!result.text.trim()) { failed.add(job); return fallback; }
        failed.delete(job);
        if (directStop === 'limit' && route === io.amp) usedAmp = true;
        return result.text;
      }
      if (!directStop && !ampStopped && !io.signal?.aborted && (job === 'ask' || job === 'answer')) {
        if (!io.reading) return fallback;
        const text = await io.reading(job, prompt);
        if (!text?.trim()) { failed.add(job); return fallback; }
        if (!io.signal?.aborted && !stopped()) {
          failed.delete(job);
          return text;
        }
      }
    } catch {
      // A successful ask reading cannot clear a failed answer check, or vice versa.
      if (!io.signal?.aborted) failed.add(job);
    }
    return fallback;
  }
  return { run, notice };
}
