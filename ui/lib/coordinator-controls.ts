/** CueView supplies these to setCoordinatorAsk(askOrHome, controls) on each change.
 * Home = null. Call suspendCoordinator() instead on Work, stale evidence or teardown.
 * Ask has binding: string (same key as below), message: source.message, revision: source.hash.
 * startCall's onDraft(id, words, binding) must check the binding before appending.
 * Pass binding on startCall (including Home) and to coordinatorReply(id, binding). */
export type CoordinatorControls = {
  binding: string;
  draft: string;
  edit: (text: string) => void;
  busy: boolean;
  notice?: string;
  history?: { label: string; text: string; at: number }[];
  move?: import('./cue-screen.ts').ScreenMove;
  command?: () => void;
  discuss?: () => void;
  discussDirect?: () => void;
  askWorker?: () => void;
  send?: () => void;
  ambiguous?: boolean;
  review?: boolean;
  destination?: string;
  correcting?: boolean;
};
