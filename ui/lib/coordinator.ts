import type { Item, PuckConversation } from '../../server/sidebar.ts';

export type CoordinatorRead = {
  scope: { kind: 'personal'; ownerId: string };
  helperId: string;
  work: Item[];
  coverage: { loaded: number; limit: number; complete: boolean };
  conversations: PuckConversation[];
  observedAt: string;
};

/** Recency is a sample, never a priority ranking or a claim that other work is resolved. */
export function orderedWork<T extends { id: string; updatedAt: string }>(rows: T[]): T[] {
  const time = (s: string) => Number.isFinite(Date.parse(s)) ? Date.parse(s) : -Infinity;
  return [...new Map(rows.map(row => [row.id, row])).values()]
    .sort((a, b) => (time(b.updatedAt) - time(a.updatedAt) || a.id.localeCompare(b.id)));
}
