import type { CueLegState } from '../../server/cue-direction.ts';

export function routeLabel(intent: 'answer' | 'ask-worker' | undefined, state: CueLegState) {
  if (!intent || state !== 'received') return '';
  return intent === 'answer' ? 'Answered' : 'Asked Worker';
}
