import type { CoordinatorRead } from './coordinator.ts';

type Work = Pick<CoordinatorRead['work'][number], 'id' | 'title' | 'ownerId' | 'archived' | 'projectId' | 'projectName' | 'startedBy' | 'kind' | 'standalone'>;

/** Group observed links, never choose a destination. Walk through unmatched rows too. */
export function reviewScope(work: readonly Work[], scope: string) {
  const rows = new Map(work.map(row => [row.id, row]));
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
  const linked = new Set<Work>();
  for (const id of matched) {
    const path = new Set<string>();
    let key = id;
    while (!path.has(key)) {
      path.add(key);
      const row = rows.get(key);
      if (!row) break;
      linked.add(row);
      const next = row.startedBy;
      if (!next) break;
      key = next;
    }
    // A cycle has no root. Give all paths into it the same display key.
    if (rows.get(key)?.startedBy) {
      const chain = [...path];
      key = chain.slice(chain.indexOf(key)).sort()[0];
    }
    const group = groups.get(key) ?? [];
    group.push(rows.get(id)!);
    groups.set(key, group);
  }
  return { groups, linked, missing, count: matched.size, excluded: rows.size - matched.size };
}

/** Loaded rows only support inspection. Even a unique exact ID and a standalone
 * hint provide no authoritative audience or responsibility evidence. */
export function localRecipientReview(work: readonly Work[], scope: string, wording: string) {
  if (!scope.trim() || !wording.trim()) return null;
  const { linked, missing } = reviewScope(work, scope);
  const observed = [...linked].map(
    ({ id, title, ownerId, archived, projectId, projectName, kind, startedBy, standalone }) =>
      ({ id, title, ownerId, archived, projectId, projectName, kind, startedBy, standalone }),
  );
  return { scope, wording, missing, observed, eligible: false as const };
}
