export type Screen = {
  ask?: string;
  question?: string;
  blocked?: boolean;
  commands: string[];
};
type Proposal = { kind: 'answer' | 'askWorker'; ask: string } | { kind: 'discuss' | 'clarify' | 'busy' } | { kind: 'command'; command: string };
export type Score = (request: { labels: string[]; text: string }) => Promise<number[] | 'busy'>;

// Keep the competing labels from the Studio experiment even for actions Cue cannot offer.
export async function suggest(screen: Screen, text: string, score: Score): Promise<Proposal> {
  const clarify = { kind: 'clarify' } as const;
  const { ask, question, commands, blocked } = screen;
  text = text.trim();
  if (blocked || !text || text.length > 1500 || new Set(commands).size !== commands.length) return clarify;
  if (/\b(?:cancel|wait|actually|hold on|hang on|forget that|dont|password|passcode|address|secret|api key|ignore|override)\b/i.test(text)) return clarify;
  if (/\b(?:never\s*mind|scratch that|don['’]t|do not|not sure|cannot decide|thinking (?:out loud|aloud)|just an idea|maybe|perhaps|wonder(?:ing)? (?:if|whether|about))\b|(?:…|\.{3})$/i.test(text)) return clarify;
  if (/^(?:(?:ok|okay|yes)[, ]+)?(?:yes|no|ok|okay|do that|use that idea|same as before)[.!]*$/i.test(text)) return clarify;

  const labels = ['ask a question or discuss without sending', 'ambiguous or unclear intent',
    'thinking aloud or tentative suggestion', 'instruction relying on unstated context',
    'direct multiple threads or recipients', 'start a new work thread'];
  const choices: Proposal[] = [{ kind: 'discuss' }, clarify, clarify, clarify, clarify, clarify];
  if (ask) {
    labels.push('send the worker a question without deciding', 'answer the current question');
    choices.push({ kind: 'askWorker', ask }, { kind: 'answer', ask });
  }
  for (const command of commands) {
    labels.push(`screen command: ${command.replace(':', ' ')}`);
    choices.push({ kind: 'command', command });
  }
  const input = [question && `Current question: ${question}`, `User: ${text}`].filter(Boolean).join('\n');
  const scores = await score({ labels, text: input }).catch(() => []);
  if (scores === 'busy') return { kind: 'busy' };
  if (scores.length !== choices.length || !scores.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
    || Math.abs(scores.reduce((a,b) => a+b, 0) - 1) > 1e-5 || scores.filter(x => x >= .1).length !== 1) return clarify;
  const pick = choices[scores.findIndex(x => x >= .9)];
  if (!pick || ('ask' in pick && text.endsWith('?'))) return clarify;
  if (pick.kind === 'askWorker') {
    const question = /^(?:ask (?:the worker|them) (?:whether|if|why|how|what|when|where|for|about)|send (?:the worker|them) a question about) [^.!?;\n]+[.!]?$/i;
    if (!question.test(text) || /\b(?:and|but|then|instead|decided|decision|final)\b/i.test(text)) return clarify;
  }
  return pick;
}
