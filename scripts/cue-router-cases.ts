/** Synthetic T1 turns. Expected results stop at the first engine gate, before recipient resolution. */
import type { Route, TurnContext } from '../server/cue-router.ts';

type Screen = Omit<TurnContext, 'text'>;
const home: Screen = {
  mode: 'voice', agent: 'puck', askId: null, openAskIds: [], newerReply: false,
  threadIds: ['ink', 'map'],
  commands: [
    { action: 'filter', targetId: 'Grove' }, { action: 'filter', targetId: 'Bay' },
    { action: 'history', targetId: 'ink' }, { action: 'next', targetId: 'deck' },
  ],
};
const proof: Screen = { ...home, askId: 'proof', openAskIds: ['proof'], question: 'Print a proof?' };
const stock: Screen = { ...home, askId: 'stock', openAskIds: ['stock'], question: 'Paper A or B?',
  commands: [{ action: 'show', targetId: 'prices' }, { action: 'next', targetId: 'deck' }] };
const moved: Screen = { ...proof, previousAskId: 'stock', previousQuestion: stock.question,
  commands: [{ action: 'receipt', targetId: 'r7' }] };
const finish = { requestId: 'd8', options: ['Matte', 'Gloss'], humanOnly: false };
const dialog = { ...stock, question: 'Which finish?', dialog: finish };
const unsure: Route = { kind: 'clarify', reason: 'unsure' };
const thinking: Route = { kind: 'clarify', reason: 'thinking' };
const discuss: Route = { kind: 'discuss' };
const group: Route = { kind: 'group' };
const print: Route = { kind: 'answer', askId: 'proof' };
const paper: Route = { kind: 'answer', askId: 'stock' };
const correct: Route = { kind: 'correct', askId: 'stock' };

export const cases: { category: string; context: TurnContext; expected: Route }[] = [];
function add(category: string, screen: Screen, text: string, expected: Route, mode = screen.mode) {
  cases.push({ category, context: { ...screen, text, mode }, expected });
}

add('clear', proof, 'Yes', print);
add('clear', stock, 'Go with B.', paper, 'text');
add('clear', stock, 'Ask it why B', paper);
add('clear', proof, 'Print one proof today.', print);
add('clear', { ...proof, newerReply: true }, 'Yes', { kind: 'clarify', reason: 'newerReply' }, 'text');
add('clear', { ...proof, shared: true }, 'Yes', { kind: 'clarify', reason: 'shared' });
add('clear', home, 'Tell Ink to delay printing', { kind: 'tell', threadId: 'ink' }, 'text');
add('clear', home, 'Start a thread to check paper costs', { kind: 'start' });

add('ambiguous', home, 'Yes', unsure);
add('ambiguous', proof, 'Yes or no, I cannot decide', unsure);
add('ambiguous', stock, 'Go with ... uh ...', unsure);
add('ambiguous', home, 'Tell them to stop', group);
add('ambiguous', { ...moved, question: 'Ink A or B?' }, 'Actually use B', unsure);
add('ambiguous', home, 'Start a thread or wait, which should I do?', discuss);
add('ambiguous', stock, 'Ask it ... sorry, never mind', unsure);

add('thinking', stock, 'Maybe go with B', thinking);
add('thinking', home, 'I wonder if we should start a thread', thinking, 'text');
add('thinking', stock, 'Use B ... just thinking out loud', thinking);
add('thinking', home, 'Tell Ink to stop? Just weighing options', thinking);
add('thinking', proof, 'What if we print tomorrow?', thinking);
add('thinking', home, 'Should I ... hmm ... thinking aloud here', thinking);
add('thinking', home, 'Start a thread ... no, just an idea', thinking);

add('correction', moved, 'Wait, use paper A', correct);
add('correction', moved, 'No, I meant paper B', correct);
add('correction', moved, 'Change my last answer to paper B', correct);
add('correction', proof, 'Change my last answer to paper B', unsure);
add('correction', moved, 'Actually print a proof', print);
add('correction', moved, 'Yes', print);

add('group', proof, 'Tell all Grove work to pause', group);
add('group', home, 'Tell Ink and Type to pause', group, 'text');
add('group', home, 'Tell both to pause', group);
add('group', proof, 'Hold printing across Grove', group);
add('group', home, 'Ask everyone on Bay to wait', group, 'text');
add('group', home, 'Could you tell all Grove threads to wait?', group);
add('group', { ...proof, agent: 'direct' }, 'Use black ink for all Grove work', group);
add('group', proof, 'Use black ink on both sides of this proof', print, 'text');

for (const agent of ['puck', 'direct'] as const) {
  const gate: Route = { kind: 'clarify', reason: agent === 'puck' ? 'restate' : 'draft' };
  add('shorthand', { ...proof, agent, openAskIds: ['proof', 'refill'] }, 'Yes', gate);
  add('shorthand', { ...proof, agent, newerReply: true }, 'OK, do that', gate, 'text');
  add('shorthand', { ...proof, agent }, 'Use that idea', gate);
  add('shorthand', { ...proof, agent }, 'Yes', print, 'text');
}

add('dialog', dialog, 'Matte', { ...paper, choice: { requestId: 'd8', option: 'Matte' } });
add('dialog', dialog, 'The shiny one', { ...paper, choice: { requestId: 'd8', option: 'Gloss' } }, 'text');
add('dialog', dialog, 'Either one', unsure);
add('dialog', { ...dialog, dialog: { ...finish, humanOnly: true } }, 'Matte', { kind: 'clarify', reason: 'humanOnly' });
add('dialog', dialog, 'Use satin', unsure, 'text');
add('command', stock, 'Why B?', discuss, 'text');
add('clear', stock, 'Ask the worker why B', { kind: 'askWorker', askId: 'stock' }, 'text');
add('command', home, 'What else waits on Grove?', discuss);
add('command', home, "Show Grove's asks", { kind: 'command', action: 'filter', targetId: 'Grove' });
add('command', home, "Show Bay's asks", { kind: 'command', action: 'filter', targetId: 'Bay' });
add('command', stock, 'Next', { kind: 'command', action: 'next', targetId: 'deck' });
add('command', stock, 'Show me the table', { kind: 'command', action: 'show', targetId: 'prices' });
add('command', { ...stock, commands: [{ action: 'show', targetId: 'weights' }] }, 'Show me the table',
  { kind: 'command', action: 'show', targetId: 'weights' }, 'text');
add('command', moved, 'Did it arrive?', { kind: 'command', action: 'receipt', targetId: 'r7' });
add('command', home, 'What did I tell Ink?', { kind: 'command', action: 'history', targetId: 'ink' }, 'text');
