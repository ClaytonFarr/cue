import type { Item, PuckConversation } from '../../server/sidebar.ts';
import type { CueDirectionView, CueLegView } from '../../server/cue-direction.ts';

/** Receipt questions stay local even when no record matches. Never ask Puck to infer delivery. */
export function receiptQuery(text: string) {
  if (/^did (?:it|that|my (?:reply|answer|message)) (?:arrive|go through)\??$/i.test(text)) return { name: null };
  const match = /^what did I (?:tell|send to) (.+?)\??$/i.exec(text);
  return match ? { name: match[1].trim().toLowerCase() } : undefined;
}

export function receiptFor(query: { name: string | null }, ask: string | null, directions: CueDirectionView[],
  work: (thread: string) => { title: string; project: { name: string } | null }) {
  if (!query.name) {
    const latest = directions.filter(d => !ask || d.ask === ask).at(-1);
    return latest && latest.legs.length !== 1 ? 'ambiguous' : latest;
  }
  let match: CueDirectionView | undefined;
  for (const direction of directions) for (const leg of direction.legs) {
    const row = work(leg.destination);
    if (![row.title, row.project?.name, leg.destination].some(name => name?.toLowerCase() === query.name)) continue;
    if (match && match.legs[0].destination !== leg.destination) return 'ambiguous';
    match = direction.legs.length === 1 ? direction : { ...direction, text: leg.text, legs: [leg] };
  }
  return match;
}

export function receiptExplanation(leg: CueLegView, questionOnly = false) {
  if (leg.state !== 'unconfirmed' || leg.notSent) return '';
  if (leg.queued) return 'This message may still arrive. Check the thread before sending again';
  if (!leg.unattributed) return 'Cue can’t confirm delivery. Check the thread before sending again';
  return `The ${questionOnly ? 'question' : 'answer'} appeared in the thread, but Cue couldn’t verify who sent it`;
}

export function deliveryHold(leg: CueLegView) {
  if (leg.state !== 'reserved') return '';
  return leg.archived ? 'Waiting: work archived or unavailable' : leg.review ? 'On hold for review' : leg.held ? 'On hold' : '';
}

export function deliveryLabel(leg: CueLegView, question: boolean | undefined) {
  if (leg.state !== 'received') return question ? 'Question for' : 'Reply for';
  return question ? 'Question sent to' : 'Sent to';
}

export function receiptSummary(direction: CueDirectionView, name: (id: string) => string) {
  return direction.legs.map(leg => {
    const status = leg.notSent ? 'Not Sent' : ({
      received: 'Received', unconfirmed: 'Uncertain', reserved: deliveryHold(leg) || 'Waiting', dispatching: 'Sending…', cancelled: 'Cancelled', missing: 'Record unavailable',
    })[leg.state];
    const explanation = receiptExplanation(leg, direction.questionOnly);
    return `${name(leg.destination)} · ${status}${leg.queued ? ' · Queued' : ''}${explanation ? `. ${explanation}` : ''}`;
  }).join('; ');
}

export type CoordinatorRead = {
  scope: { kind: 'personal'; ownerId: string };
  helperId: string;
  work: Item[];
  coverage: { loaded: number; limit: number; complete: boolean };
  conversations: PuckConversation[];
  observedAt: string;
};

/** A flag is useful for navigation even when it cannot establish responsibility. */
export function waitingQuestions(read: Pick<CoordinatorRead, 'scope' | 'work'>, matched: (row: Item) => boolean) {
  const mine = read.work.filter(w => !w.archived && w.ownerId === read.scope.ownerId);
  const titles = new Map(mine.map(w => [w.id, w.title]));
  return orderedWork(mine.filter(w => w.asking && !matched(w)))
    .map(w => ({ ...w, parentTitle: w.startedBy && w.startedBy !== w.id ? titles.get(w.startedBy) : undefined }));
}

/** A raw waiting flag can outlive a reply. The sidebar dates `asking` against the latest user message. */
export function workStatus(row: Pick<Item, 'state' | 'asking' | 'status' | 'waitingOnInput'>) {
  if (row.state === 'error') return { label: 'Error', detail: row.status };
  if (row.asking) return { label: 'Waiting for input', detail: row.status };
  return { label: row.state === 'idle' ? 'Idle' : row.state ? 'Running' : 'State unknown',
    detail: row.waitingOnInput ? null : row.status };
}

/** Recency is a sample, never a priority ranking or a claim that other work is resolved. */
export function orderedWork<T extends { id: string; updatedAt: string }>(rows: T[]): T[] {
  const time = (s: string) => Number.isFinite(Date.parse(s)) ? Date.parse(s) : -Infinity;
  return [...new Map(rows.map(row => [row.id, row])).values()]
    .sort((a, b) => (time(b.updatedAt) - time(a.updatedAt) || a.id.localeCompare(b.id)));
}
