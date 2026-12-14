import type { CoordinatorRead } from './coordinator.ts';

export type Work = Pick<CoordinatorRead['work'][number], 'id' | 'title' | 'ownerId' | 'archived' | 'projectId' | 'projectName' |
  'startedBy' | 'kind' | 'standalone' | 'related' | 'handAdded' | 'sharing' | 'privateVisibility' | 'family'> &
  Partial<Pick<CoordinatorRead['work'][number], 'asking'>>;

/** Group observed links, never choose a destination. Walk through unmatched rows too. */
export function reviewScope(work: readonly Work[], scope: string, ownerId?: string) {
  const rows = new Map(work.filter(row => ownerId === undefined || (ownerId && row.ownerId === ownerId)).map(row => [row.id, row]));
  const terms = new Set(scope.split('\n').map(line => line.trim()).filter(Boolean));
  const missing: string[] = [];
  const matched = new Set<string>();
  for (const term of terms) {
    const name = term.toLowerCase();
    let found = false;
    for (const row of rows.values()) {
      if (row.id === term || row.title.toLowerCase() === name || row.projectName?.toLowerCase() === name) {
        matched.add(row.id);
        found = true;
      }
    }
    if (!found) missing.push(term);
  }

  const groups = new Map<string, Work[]>();
  const outside = new Map<string, Work[]>();
  let unavailable = 0;
  const linked = new Set<Work>();
  const plainParents = new Set<string>();
  const edges = new Map<string, Set<string>>();
  function connect(a: string, b: string) {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  }
  for (const row of rows.values()) {
    for (const id of row.family?.plainParents ?? []) plainParents.add(id);
    for (const id of [row.startedBy, ...row.related ?? []]) if (id && rows.has(id)) {
      connect(row.id, id);
      connect(id, row.id);
    }
  }
  const component = new Map<string, string>();
  for (const id of matched) {
    const key = component.get(id) ?? id;
    const pending = [id];
    while (pending.length) {
      const next = pending.pop()!;
      if (component.has(next)) continue;
      component.set(next, key);
      const row = rows.get(next)!;
      linked.add(row);
      if (!matched.has(next)) {
        if (!outside.has(key)) outside.set(key, []);
        outside.get(key)!.push(row);
      } else if (row.archived) unavailable++;
      for (const neighbor of edges.get(next) ?? []) pending.push(neighbor);
    }
    const group = groups.get(key) ?? [];
    group.push(rows.get(id)!);
    groups.set(key, group);
  }
  return { groups, outside, linked, plainParents, missing, count: matched.size, unavailable, excluded: rows.size - matched.size };
}

/** Loaded rows only support inspection. Even a unique exact ID and a standalone
 * hint provide no authoritative audience or responsibility evidence. */
export function localRecipientReview(work: readonly Work[], scope: string, wording: string, ownerId?: string) {
  if (!scope.trim() || !wording.trim()) return null;
  const { linked, missing } = reviewScope(work, scope, ownerId);
  const observed = [...linked].map(
    ({ id, title, ownerId, archived, projectId, projectName, kind, startedBy, standalone, related, handAdded, sharing, privateVisibility, family, asking }) =>
      ({ id, title, ownerId, archived, projectId, projectName, kind, startedBy, standalone, related, handAdded, sharing, privateVisibility, family, asking }),
  );
  return { ownerId, scope, wording, missing, observed, eligible: false as const };
}
