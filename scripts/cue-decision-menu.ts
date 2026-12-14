import type { Candidate, TurnContext } from '../server/cue-router.ts';

/** Shared by offline evaluations so the same competing actions are scored together. */
export function decisionMenu(ctx: TurnContext) {
  const labels: string[] = [];
  const candidates: Candidate[] = [];
  function add(label: string, candidate: Candidate) {
    labels.push(label);
    candidates.push(candidate);
  }
  add('ask a question or discuss without sending', { kind: 'discuss', confidence: 0 });
  add('ambiguous or unclear intent', { kind: 'unsure', confidence: 0 });
  add('thinking aloud or tentative suggestion', { kind: 'thinking', confidence: 0 });
  add('instruction relying on unstated context', { kind: 'shorthand', confidence: 0 });
  add('direct multiple threads or recipients', { kind: 'group', confidence: 0 });
  add('start a new work thread', { kind: 'start', confidence: 0 });
  for (const askId of ctx.openAskIds) {
    if (askId === ctx.askId && ctx.dialog) {
      const { requestId, options } = ctx.dialog;
      for (const option of options) {
        add(`choose ${option}`, { kind: 'answer', askId, choice: { requestId, option }, confidence: 0 });
      }
    } else {
      if (askId === ctx.askId) add('send the worker a question without deciding', { kind: 'askWorker', askId, confidence: 0 });
      add(askId === ctx.askId ? 'answer the current question' : `answer other request ${askId}`,
        { kind: 'answer', askId, confidence: 0 });
    }
  }
  if (ctx.previousAskId) {
    add('correct the previous answer', { kind: 'correct', askId: ctx.previousAskId, confidence: 0 });
  }
  for (const threadId of ctx.threadIds ?? []) {
    add(`send a message to ${threadId}`, { kind: 'tell', threadId, confidence: 0 });
  }
  for (const { action, targetId } of ctx.commands ?? []) {
    add(`screen command: ${action} ${targetId}`, { kind: 'command', action, targetId, confidence: 0 });
  }
  return { labels, candidates, unique: new Set(labels).size === labels.length };
}
