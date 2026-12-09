/**
 * Cue's first spoken line when Talk starts on Home (docs/voice-input-design.md, Talk opening): what is on deck, in
 * Home's own order, one decision at a time, then the choice to take it or go elsewhere. No model writes it, so Puck
 * speaks it about a second after the call connects. It names each ask by its short title, not its full question
 * (Clayton, 2026-12-09: the full question took 10 s to say); the deck, sent with his first turn, has the questions.
 */
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const count = (n: number) => WORDS[n] ?? String(n);
const clip = (t: string, max: number) => { const s = t.replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, ''); return s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')}…` : s; };

export type OnDeck = { project: string | null; title: string; question: string };

/** `asks`: the open asks in Home's order. `working`: his chats running now. */
export function talkOpening(asks: OnDeck[], working: number) {
  if (asks.length) {
    const [first] = asks;
    const what = [first.project && clip(first.project, 60), clip(first.title, 80)].filter(Boolean).join(': ') || 'one ask';
    const lead = asks.length === 1 ? 'One thing needs you.' : `${count(asks.length)} things need you. First,`;
    return `Hi. ${lead} ${what}. Take that, or go somewhere else?`;
  }
  const busy = working === 1 ? ' One chat is working.' : working > 1 ? ` ${count(working)} chats are working.` : '';
  return `Hi. Nothing needs you right now.${busy} What do you want to talk about?`;
}

/** What is on deck for Puck's chat, with the first spoken turn, so he need not look it up: up to five asks. */
export function talkDeck(asks: OnDeck[]) {
  return asks.slice(0, 5).map((a, i) => `${i + 1}. ${a.project ? `${clip(a.project, 60)}: ` : ''}${clip(a.title, 80)}. ${clip(a.question, 300)}`).join('\n');
}
