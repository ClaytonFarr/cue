/**
 * Cue's first spoken line when Talk starts on Home (docs/voice-input-design.md, Talk opening): what is on deck, in
 * Home's own order, one decision at a time, then the choice to take it or go elsewhere. No model writes it, so Puck
 * speaks it about a second after the call connects; Puck's chat gets the same words with the first turn.
 */
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const count = (n: number) => WORDS[n] ?? String(n);

/** A spoken sentence: one line, ending in a stop or question mark, at most `max` characters. */
function sentence(text: string, max = 300) {
  let t = text.replace(/\s+/g, ' ').trim();
  if (t.length > max) t = `${t.slice(0, max).replace(/\s+\S*$/, '')}…`;
  return !t ? '' : /[.?!…]$/.test(t) ? t : `${t}.`;
}

export type OnDeck = { project: string | null; question: string };

/** `asks`: the open asks in Home's order. `working`: his chats running now. */
export function talkOpening(asks: OnDeck[], working: number) {
  if (asks.length) {
    const [first] = asks;
    // Short enough for the bridge's 600-character limit with the longest question and name.
    const where = first.project ? ` in ${first.project.slice(0, 80)}` : '';
    const lead = asks.length === 1 ? `One thing needs you${where}:` : `${count(asks.length)} things need you. The first is${where}:`;
    return `Hi. ${lead} ${sentence(first.question)} Want to take that, or go somewhere else?`;
  }
  const busy = working === 1 ? ' One chat is working.' : working > 1 ? ` ${count(working)} chats are working.` : '';
  return `Hi. Nothing needs you right now.${busy} What do you want to talk about?`;
}
