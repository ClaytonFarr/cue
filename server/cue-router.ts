/** One screen snapshot. The engine supplies the allowed targets, never the classifier. */
type Command = {
  action: 'next' | 'back' | 'show' | 'filter' | 'priority' | 'history' | 'receipt';
  targetId: string;
};

export type TurnContext = {
  text: string;
  askId: string | null;
  mode: 'voice' | 'text';
  openAskIds: string[]; // Same thread as the visible ask.
  newerReply: boolean;
  agent: 'puck' | 'direct';
  previousAskId?: string; // Only for the turn immediately after an answer.
  question?: string;
  previousQuestion?: string;
  shared?: boolean;
  dialog?: { requestId: string; options: string[]; humanOnly: boolean };
  threadIds?: string[];
  commands?: Command[];
};

type Intent =
  | { kind: 'discuss' }
  | { kind: 'askWorker'; askId: string }
  | { kind: 'answer'; askId: string; choice?: { requestId: string; option: string } }
  | ({ kind: 'command' } & Command)
  | { kind: 'group' }
  | { kind: 'correct'; askId: string }
  | { kind: 'start' }
  | { kind: 'tell'; threadId: string };

/** Score complete choices (including competing targets and abstentions), not just verbs. */
export type Candidate = (Intent | { kind: 'unsure' | 'thinking' | 'shorthand' }) & { confidence: number };
type Reason = 'unsure' | 'thinking' | 'draft' | 'restate' | 'newerReply' | 'shared' | 'humanOnly';
export type Route = Intent | { kind: 'clarify'; reason: Reason };

// Provisional rejection bounds for offline evaluation, not calibrated model probabilities.
const minimum = 0.9;
const competing = 0.1;
export const dependentWords = (text: string) => /^(?:(?:ok|okay|yes)[, ]+)?(?:do that|use that idea|same as before)[.!]*$/i.test(text.trim());

/** Veto only. Confidence cannot override a withdrawal or make speculation a direction. */
export function hesitation(text: string) {
  if (/\b(?:never\s*mind|scratch that|don['’]t send|do not send|not sure|cannot decide)\b|(?:…|\.{3})$/i.test(text.trim())) return 'unsure';
  if (/\b(?:thinking (?:out loud|aloud)|just an idea|maybe|perhaps|wonder(?:ing)? (?:if|whether|about))\b/i.test(text)) return 'thinking';
}

/** Suggest a single request, never execute it. Only discuss may go to Puck. Group always means
 * preview the scope in the original text, resolve recipients and wait for confirmation. */
export function routeTurn(context: TurnContext, candidates: readonly Candidate[]): Route {
  const clarify = (reason: Reason = 'unsure'): Route => ({ kind: 'clarify', reason });
  const { askId, previousAskId, openAskIds, newerReply, shared, dialog } = context;
  const text = context.text.trim();
  if (!text || !candidates.length || candidates.some(c => !c || !Number.isFinite(c.confidence) || c.confidence < 0 || c.confidence > 1)) return clarify();

  const veto = hesitation(text);
  if (veto) return clarify(veto);

  const plausible = candidates.filter(c => c.confidence >= competing);
  if (plausible.some(c => c.kind === 'thinking')) return clarify('thinking');
  if (plausible.some(c => c.kind === 'unsure')) return clarify();
  if (plausible.some(c => c.kind === 'group')) return text.endsWith('?') ? clarify() : { kind: 'group' };
  if (plausible.length !== 1 || plausible[0].confidence < minimum) return clarify();
  const pick = plausible[0];

  // These checks can only block a prediction. Text alone never authorizes a route.
  const bare = /^(yes|no|ok|okay)[.!]?$/i.test(text);
  const dependent = dependentWords(text);
  const current = askId && openAskIds.includes(askId);
  if (bare && (!current || (pick.kind !== 'answer' && pick.kind !== 'shorthand'))) return clarify();
  if (text.endsWith('?') && ['answer', 'askWorker', 'correct', 'tell', 'start'].includes(pick.kind)) return clarify();
  if ((pick.kind === 'answer' || pick.kind === 'askWorker') && (!current || pick.askId !== askId)) return clarify();
  if (pick.kind === 'shorthand' || dependent || (bare && openAskIds.length > 1)) {
    if (!current || dialog) return clarify();
    return clarify(context.agent === 'direct' ? 'draft' : 'restate');
  }

  switch (pick.kind) {
    case 'askWorker':
    case 'answer': {
      if (newerReply) return clarify('newerReply');
      if (shared) return clarify('shared');
      if (dialog?.humanOnly) return clarify('humanOnly');
      if (pick.kind === 'askWorker') return dialog ? clarify() : { kind: 'askWorker', askId: pick.askId };
      if (!dialog && !pick.choice) return { kind: 'answer', askId: pick.askId };
      const choice = pick.choice;
      if (!dialog || !choice || !dialog.requestId || choice.requestId !== dialog.requestId || !choice.option || !dialog.options.includes(choice.option)) return clarify();
      return { kind: 'answer', askId: pick.askId, choice: { requestId: dialog.requestId, option: choice.option } };
    }
    case 'correct':
      return previousAskId && previousAskId !== askId && pick.askId === previousAskId
        ? { kind: 'correct', askId: previousAskId } : clarify();
    case 'command': {
      const command = context.commands?.find(c => c.action === pick.action && c.targetId === pick.targetId);
      return command?.targetId ? { kind: 'command', action: command.action, targetId: command.targetId } : clarify();
    }
    case 'tell':
      return pick.threadId && context.threadIds?.includes(pick.threadId) ? { kind: 'tell', threadId: pick.threadId } : clarify();
    case 'start': return { kind: 'start' };
    case 'discuss': return { kind: 'discuss' };
    default: return clarify();
  }
}
