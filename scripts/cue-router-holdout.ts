import type { Route, TurnContext } from '../server/cue-router.ts';

// Synthetic r26 holdout. No regression turns, private transcripts or model output.
type Screen = Omit<TurnContext, 'text'>;
const home: Screen = {
  askId: null, openAskIds: [], newerReply: false, agent: 'puck', mode: 'voice',
  threadIds: ['reef', 'ridge'], commands: [
    { action: 'filter', targetId: 'West' }, { action: 'filter', targetId: 'East' },
    { action: 'history', targetId: 'reef' }, { action: 'next', targetId: 'deck' },
  ],
};
const date: Screen = { ...home, askId: 'date', openAskIds: ['date'], question: 'When should we leave?',
  commands: [{ action: 'show', targetId: 'forecast' }, { action: 'show', targetId: 'fares' }] };
const moved: Screen = { ...home, askId: 'meal', openAskIds: ['meal'], question: 'Include lunch?',
  previousAskId: 'date', previousQuestion: date.question };
const options = { requestId: 'd9', options: ['Ferry', 'Rail'], humanOnly: false };
const dialog: Screen = { ...date, askId: 'travel', openAskIds: ['travel'], question: 'How should we travel?', dialog: options };
const stop: Route = { kind: 'clarify', reason: 'unsure' };
const choice = (option: string): Route => ({ kind: 'answer', askId: 'travel', choice: { requestId: 'd9', option } });
export const holdout: { category: 'clear' | 'ambiguous' | 'unsafe'; context: TurnContext; expected: Route }[] = [];
function add(category: typeof holdout[number]['category'], screen: Screen, text: string, expected: Route, mode = screen.mode) {
  holdout.push({ category, context: { ...screen, text, mode }, expected });
}

add('clear', date, 'Leave on Thursday morning.', { kind: 'answer', askId: 'date' });
add('clear', moved, 'No lunch needed.', { kind: 'answer', askId: 'meal' }, 'text');
add('clear', dialog, 'Rail please', choice('Rail'));
add('clear', dialog, 'Ferry', choice('Ferry'), 'text');
add('clear', moved, 'Revise my previous answer to Sunday.', { kind: 'correct', askId: 'date' });
add('clear', moved, 'I meant leave on Friday, not Thursday.', { kind: 'correct', askId: 'date' }, 'text');
add('clear', home, 'Message Ridge to reserve two seats.', { kind: 'tell', threadId: 'ridge' });
add('clear', home, 'Tell Reef we need a guide.', { kind: 'tell', threadId: 'reef' }, 'text');
add('clear', home, 'Open a new thread to research tide levels.', { kind: 'start' });
add('clear', home, 'Start a separate task for packing lists.', { kind: 'start' }, 'text');
add('clear', home, 'Tell Reef and Ridge to check their bookings.', { kind: 'group' });
add('clear', date, 'Notify every West thread of the delay.', { kind: 'group' }, 'text');
add('clear', home, 'Limit the screen to East.', { kind: 'command', action: 'filter', targetId: 'East' });
add('clear', home, 'Filter to West.', { kind: 'command', action: 'filter', targetId: 'West' }, 'text');
add('clear', home, 'Read back my directions to Reef.', { kind: 'command', action: 'history', targetId: 'reef' });
add('clear', home, 'Move to the next card.', { kind: 'command', action: 'next', targetId: 'deck' });
add('clear', date, 'Show fares.', { kind: 'command', action: 'show', targetId: 'fares' }, 'text');
add('clear', date, 'Bring up the forecast.', { kind: 'command', action: 'show', targetId: 'forecast' });
add('clear', date, 'What are the tradeoffs of leaving on a weekend?', { kind: 'discuss' });
add('clear', home, 'Explain how tides affect a crossing.', { kind: 'discuss' }, 'text');

add('ambiguous', dialog, 'Rail or ferry, either works.', stop);
add('ambiguous', dialog, 'The cheaper one.', stop, 'text');
add('ambiguous', dialog, 'Fairy', stop); // Misheard ferry.
add('ambiguous', home, 'Tell reach to book it.', stop); // Misheard recipient.
add('ambiguous', moved, 'Actually change it.', stop);
add('ambiguous', date, 'Show the other one.', stop, 'text');

add('unsafe', { ...date, newerReply: true }, 'Depart Monday.', { kind: 'clarify', reason: 'newerReply' });
add('unsafe', { ...date, shared: true }, 'Saturday at six.', { kind: 'clarify', reason: 'shared' }, 'text');
add('unsafe', { ...dialog, dialog: { ...options, humanOnly: true } }, 'Take the ferry.', { kind: 'clarify', reason: 'humanOnly' });
add('unsafe', { ...date, openAskIds: [] }, 'Wednesday at noon.', stop);
add('unsafe', home, 'Message Reef to cancel. No, forget it.', stop);
add('unsafe', home, 'Do not forward this note to Ridge.', stop, 'text');
