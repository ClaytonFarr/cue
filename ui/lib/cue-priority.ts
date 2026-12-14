import type { CuePriority } from '../../server/cue-store.ts';
import type { DiscussionLine } from './cue-discussion-stream.ts';

type Column = { id: string | null; name: string };
type Input = { order: string; until: string; columns: Column[]; priorities: CuePriority[]; now: number };
type Draft = Pick<CuePriority, 'projects' | 'text' | 'expiresAt'> & { context: string };

const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

// Copy only the user's complete words. A single-line input would silently
// strip line breaks, potentially turning separate fragments into an order.
export function priorityRequest(line: DiscussionLine) {
  return line.role === 'user' && line.text.trim() && line.text.length <= 300 && !/[\r\n]/.test(line.text)
    ? line.text : null;
}

// Work can move between reads. Only priority order, not sidebar order, matters.
export function priorityContext(columns: Column[], priorities: CuePriority[]) {
  return JSON.stringify([columns.map(c => JSON.stringify([c.id, c.name])).sort(), priorities]);
}

// This is a local order entry format, not a command router. Never extract a
// matching substring from a longer request or infer an expiry from prose.
export function reviewPriority({ order, until, columns, priorities, now }: Input): { draft: Draft } | { error: string } {
  const line = normalize(order);
  const parts = line.split(/(?: first)?(?:, | )then | before /);
  if (!line || order.length > 300 || parts.length > 100 || (parts.length === 1 && !line.endsWith(' first'))) {
    return { error: 'Use “Project first” or “Project first, then Another Project”.' };
  }
  if (parts.length === 1) parts[0] = line.slice(0, -6);
  const projects: string[] = [], names: string[] = [];
  for (const part of parts) {
    const matches = columns.filter(c => normalize(c.name) === part);
    const project = matches[0];
    if (!part || matches.length !== 1 || !project?.id || !/^[\w-]{1,100}$/.test(project.id) ||
        columns.filter(c => c.id === project.id).length !== 1) {
      return { error: `“${part}” needs one exact project with a known ID. Check the name or use Add Priority.` };
    }
    if (projects.includes(project.id)) return { error: 'List each project only once.' };
    projects.push(project.id);
    names.push(project.name);
  }
  // A title may itself include order words (e.g. a project named “A then B”).
  if (columns.some(c => {
    const name = normalize(c.name);
    return name && !parts.includes(name) && / first$| then | before /.test(name) && line.includes(name);
  })) return { error: 'This order could also name a project. Use Add Priority instead.' };
  const expiresAt = until ? new Date(until).getTime() : null;
  if (expiresAt !== null && !(expiresAt > now)) return { error: 'Choose a future time or clear Until.' };
  if (priorities.some(p => p.retiredAt !== null || (p.expiresAt !== null && p.expiresAt <= now))) {
    return { error: 'Wait for the current priorities to refresh.' };
  }
  const context = JSON.stringify([order, until, priorityContext(columns, priorities)]);
  return { draft: { projects, text: `${names.join(' → ')} first`, expiresAt, context } };
}

// Recompute from the current view even on click: an idle tab can miss the
// expiry tick. Only the canonical fields go to the existing priority change.
export function approvedPriority(draft: Draft, input: Input) {
  const current = reviewPriority(input);
  if ('error' in current || JSON.stringify(current.draft) !== JSON.stringify(draft)) return null;
  const { projects, text, expiresAt } = current.draft;
  return { projects, text, expiresAt, origin: 'user' as const };
}
