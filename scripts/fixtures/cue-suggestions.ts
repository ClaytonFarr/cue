// Loaded only by cue-amp.ts. Replace provider selection, not the model job or review logic.
import assert from 'node:assert/strict';
import { modelJobs } from '../../server/model-jobs.ts';
export * from '../../server/cue-discussion-service.ts';

assert.equal(process.env.AMP_API_KEY, 'fake-cue-only');
export function interactiveJobs(signal?: AbortSignal) {
  return modelJobs({ signal, selected: () => 'fixture', direct: {
    model: 'fixture', toolsOff: true, authorized: () => true,
    async call(job, prompt) {
      const data = JSON.parse(prompt.split('\n').at(-1)!);
      assert(job === 'priority' || job === 'evidence');
      const ids = job === 'priority' ? ['atlas'] : data.map((row: { id: string }) => row.id).reverse();
      return { toolCalls: [], text: JSON.stringify(ids) };
    },
  } });
}
