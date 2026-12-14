import { amp } from './amp/internal.ts';
import { sharingConflict } from './cue-family.ts';
import { history } from './cue-transport.ts';
import type { Operation } from './coordinator-journal.ts';
import { cueMessageMatch } from './coordinator-operations.ts';
import type { CueReport } from './cue-producer.ts';
import type { CueDirection } from './cue-store.ts';
import { matchesWorkerPrompt, workerReceipt } from './cue-worker.ts';

type Work = { id: string; title: string; updatedAt: string; finished?: string | null; projectId: string | null; projectName: string | null;
  ownerId?: string; kind?: string; model?: string | null; startedBy?: string | null; standalone?: boolean };
type Parent = { operation: string; messageId: string; text: string } | NonNullable<ReturnType<typeof workerReceipt>>;
const special = (mode: string) => ['puck', 'project-puck', 'subagent'].includes(mode);

// A journal destination can outlive the bounded sidebar. Recheck authority before
// each use, even when its last successful history scan is still cached.
export async function outsideSidebar(owner: string, id: string): Promise<Work | undefined> {
  const { threads } = await amp.threads({ limit: 1, threadIDs: [id], includeArchived: true });
  const [t, duplicate] = threads.filter(t => t.id === id);
  if (!t || duplicate) throw new Error('Cue could not verify the follow-up destination');
  if (t.creatorUserID !== owner || typeof t.agentMode !== 'string' || !t.agentMode.trim() || special(t.agentMode) ||
      (t.meta?.agentMode && t.meta.agentMode !== t.agentMode) || t.meta?.deleted || t.startedBy || t.parentThreadID ||
      t.parentSetByUser || t.origin?.sourceThreadID || t.origin?.sourceToolUseID || t.joinedSpaceThreadID || t.createdByThreadID || sharingConflict(t)) return;
  // User interaction alone is not a change signal for an assistant reply.
  return { id, title: t.title || 'Untitled', projectId: t.project?.id ?? null, projectName: t.project?.name ?? null,
    updatedAt: t.updatedAt || t.v != null ? JSON.stringify([t.updatedAt, t.v]) : '' };
}

// Like lastReply, follow a prompt through tool and subagent results, not through another prompt.
async function replies(owner: string, work: Work, parents: Parent[], found: Set<string>, operations: Map<string, Operation>): Promise<CueReport[]> {
  const out: CueReport[] = [];
  let parent: string | null | undefined;
  const messages = await history(work.id);
  const first = messages.values().next().value;
  if (first?.meta?.fromExecutorThreadID || first?.meta?.fromToolUseID || first?.meta?.fromSubagentToolUseID) return [];
  let previous: string | undefined;
  for (const [message, m] of messages) {
    const source = previous;
    if (m.role !== 'info') previous = m.role === 'assistant' && m.state?.type === 'complete' ? message : undefined;
    const blocks = m.content ?? [];
    const meta = m.meta;
    if (meta?.fromAutomation || meta?.automationType != null || meta?.fromPuck || meta?.generatedByPlugin || meta?.fromExecutorThreadID || meta?.fromToolUseID) {
      parent = undefined;
      continue;
    }
    if (m.role === 'user') {
      if (meta?.fromSubagentToolUseID || (blocks.length && blocks.every((b: any) => b.type === 'tool_result'))) continue;
      parent = undefined;
      for (const p of parents) {
        if (p.messageId !== message) continue;
        if ('hash' in p) {
          const text = blocks[0]?.text;
          if (typeof text === 'string' && cueMessageMatch(m, owner, p.messageId, text) === 'present' &&
              matchesWorkerPrompt(p, text, m === first, source)) parent = p.operation;
          continue;
        }
        const match = cueMessageMatch(m, owner, p.messageId, p.text);
        if (!match) continue;
        found.add(p.operation);
        // Keep the source report without crediting an unidentified author.
        parent = match === 'present' || operations.get(p.operation)?.state === 'received' ? p.operation : null;
        break;
      }
      continue;
    }
    if (parent === undefined || m.role !== 'assistant') continue;
    if (m.state?.type === 'complete' && blocks.some((b: any) => b.type === 'tool_use')) continue;
    const replyTo = parent;
    parent = undefined;
    if (m.state?.type !== 'complete') continue;
    const text = blocks.filter((b: any) => b.type === 'text' && !b.hidden).map((b: any) => b.text ?? '').join('\n\n').trim();
    if (!text) continue;
    const at = Date.parse(m.createdAt);
    out.push({ thread: work.id, title: work.title, project: work.projectName ? { id: work.projectId, name: work.projectName } : null,
      message, content: m.content, text, ...(replyTo && { replyTo }), ...(Number.isFinite(at) && { at }) });
  }
  return out;
}

// Keep matches, never entire histories. Replay them until the producer has durably linked each
// message + content hash: a failed write must not turn a cache hit into a missed report.
const cache = new Map<string, { signal: string; reports: CueReport[]; found: Set<string>; awaiting: string[] }>();

export async function followups(ownerId: string, directions: CueDirection[], operations: Operation[], work: Work[],
  onGap?: (thread: string) => void, recover?: (thread: string) => Promise<void>): Promise<CueReport[]> {
  if (!ownerId?.trim()) return [];
  const byId = new Map(operations.map(o => [o.id, o]));
  const affected = new Map<string, Parent[]>();
  for (const { legs } of directions) for (const { operation, destination, text } of legs) {
    const op = byId.get(operation);
    if (op?.recipient !== destination || !op.messageId?.trim() || op.state === 'reserved' || (op.state === 'cancelled' && !op.notSent)) continue;
    const parents = affected.get(destination) ?? [];
    parents.push({ operation, messageId: op.messageId, text });
    affected.set(destination, parents);
  }
  const out: CueReport[] = [];
  const listed = new Map(work.map(w => [w.id, w]));
  for (const op of operations) {
    const receipt = workerReceipt(op);
    if (!receipt) continue;
    const item = listed.get(receipt.destination);
    if (item && (!item.standalone || item.ownerId !== ownerId)) continue;
    const parents = affected.get(receipt.destination) ?? [];
    parents.push(receipt);
    affected.set(receipt.destination, parents);
  }
  for (const [thread, parents] of affected) {
    try {
      const item = listed.get(thread) ?? await outsideSidebar(ownerId, thread);
      if (!item || item.standalone === false || ('ownerId' in item && item.ownerId !== ownerId) || item.startedBy || (item.kind && item.kind !== 'chat') ||
          ('model' in item && (!item.model || special(item.model)))) continue;
      const key = JSON.stringify([ownerId, thread]);
      // A correction can change updatedAt without changing the newest completed message ID.
      const signal = JSON.stringify([item.updatedAt, item.finished, parents]);
      let hit = cache.get(key);
      if (!item.updatedAt || hit?.signal !== signal || hit.awaiting.some(id => byId.get(id)?.state === 'received')) {
        const found = new Set<string>();
        const reports = await replies(ownerId, item, parents, found, byId);
        // A late receipt can supply missing author evidence without a new sidebar signal.
        const awaiting = parents.map(p => p.operation).filter(id => byId.get(id)?.state !== 'received' && !reports.some(r => r.replyTo === id));
        hit = { signal, found, reports, awaiting };
        if (item.updatedAt) cache.set(key, hit);
      }
      out.push(...hit.reports);
      // Not Sent has no timer. A later exact match warrants a fresh journal check, never a resend.
      if ([...hit.found].some(id => byId.get(id)?.notSent)) await recover?.(thread);
    } catch (error) {
      if (!onGap) throw error;
      onGap(thread);
    }
  }
  return out;
}
