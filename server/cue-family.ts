import type { Item } from './sidebar.ts';
import { cueSourceKey, type CueSource } from './cue-store.ts';

// O: sidebar.ts and amp/history.ts read these fields. I: none establishes who
// should receive a child's answer, or who can see a post. Keep links as evidence.
type Sharing = { multiplayerExpiresAt?: unknown; visibility?: string; sharedUserIDs?: unknown };
type Thread = Sharing & {
  id: string; creatorUserID?: string; archived?: boolean; agentMode?: string;
  createdByThreadID?: string; startedBy?: string;
  parentThreadID?: string | null; parentSetByUser?: boolean; joinedSpaceThreadID?: string | null;
  origin?: { sourceThreadID?: string; sourceToolUseID?: string }; meta?: Sharing & { agentMode?: string; deleted?: boolean };
};
export function sharingConflict(row: Sharing & { meta?: Sharing }) {
  return [row, row.meta].some(m => m && ((m.visibility !== undefined && m.visibility !== 'private') ||
    m.multiplayerExpiresAt != null || (m.sharedUserIDs !== undefined && (!Array.isArray(m.sharedUserIDs) || m.sharedUserIDs.length > 0))));
}
type Message = {
  role: string; protocolMessageID?: string; messageId?: string;
  content?: { type: string; text?: string; hidden?: boolean }[];
  meta?: { fromUserID?: string; fromExecutorThreadID?: string; fromToolUseID?: string;
    fromSubagentToolUseID?: string; fromAutomation?: boolean; fromPuck?: boolean; generatedByPlugin?: boolean };
};
const valid = (s: unknown): s is string => typeof s === 'string' && !!s && s.trim() === s;
const unique = (ids: readonly string[]) => [...new Set(ids)].sort();

// Only known tool results can be skipped. An unidentified turn must not make
// the previous owner's prompt appear to be the one a report answers.
export function promptOrigin(ownerId: string, m: Message | undefined) {
  if (!valid(ownerId) || m?.role !== 'user') return 'unknown';
  const { meta, content } = m;
  if (meta?.fromAutomation || meta?.generatedByPlugin || meta?.fromPuck ||
      (meta?.fromUserID != null && meta.fromUserID !== ownerId)) return 'unknown';
  const relay = meta?.fromExecutorThreadID != null || meta?.fromToolUseID != null;
  if (!relay && (valid(meta?.fromSubagentToolUseID) ||
      (Array.isArray(content) && content.length && content.every(b => b.type === 'tool_result')))) return 'result';
  if (!Array.isArray(content) || !content.some(b => b.type === 'text' && !b.hidden && typeof b.text === 'string' && b.text.trim())) return 'unknown';
  if (relay) return valid(meta?.fromExecutorThreadID) || valid(meta?.fromToolUseID) ? 'relay' : 'unknown';
  return meta?.fromUserID === ownerId ? 'owner' : 'unknown';
}

/** Use the exact listThreads row, recentThreads row, sidebar.work item (includes
 * startedThreads), and message at index zero. A missing row isn't a negative. */
export function collectFamilyFacts(input: {
  ownerId: string; id: string; thread?: Thread; recent?: Thread; ancestors?: readonly string[];
  item?: Pick<Item, 'id' | 'ownerId' | 'model' | 'kind' | 'startedBy' | 'archived'>; first?: Message;
}) {
  const { id, ownerId, thread, recent, item, first } = input;
  const rows = [thread, recent];
  const links = [item?.startedBy, first?.meta?.fromExecutorThreadID, ...input.ancestors ?? [],
    ...rows.flatMap(t => [t?.parentThreadID, t?.origin?.sourceThreadID, t?.joinedSpaceThreadID, t?.createdByThreadID, t?.startedBy])];
  const related = unique(links.filter(valid));
  const modes = rows.flatMap(t => [t?.agentMode, t?.meta?.agentMode]).filter(m => m != null);
  const handAdded = rows.some(t => t?.parentSetByUser === true);
  const space = item?.kind === 'space' || modes.includes('project-puck');
  const standalone = valid(id) && valid(ownerId) && thread?.id === id && recent?.id === id && item?.id === id &&
    thread.creatorUserID === ownerId && (recent.creatorUserID == null || recent.creatorUserID === ownerId) &&
    thread.archived === false && item.archived === false && !recent.archived && !rows.some(t => t?.meta?.deleted) &&
    item.kind === 'chat' && item.ownerId === ownerId && item.model === thread.agentMode && valid(thread.agentMode) && modes.every(m => m === thread.agentMode) &&
    !['puck', 'project-puck', 'subagent'].includes(thread.agentMode) && !handAdded &&
    item.startedBy === null && links.every(link => link == null) &&
    rows.every(t => t && t.origin?.sourceToolUseID == null && !sharingConflict(t));
  return { id, ownerId, related, handAdded, space, standalone, independent: standalone && promptOrigin(ownerId, first) === 'owner' };
}
export type FamilyFacts = ReturnType<typeof collectFamilyFacts>;

/** Offline reading policy only. History must be contiguous through the report;
 * count successful silent checks AFTER discovery, not elapsed time or retries.
 * A relay marker describes the prompt, not proof of onward delivery. */
export function familyProgress(ownerId: string, history: readonly Message[], message: string, directQuestion: boolean, silentChecks: number) {
  const matches = history.filter(m => m.protocolMessageID === message || m.messageId === message);
  const [report] = matches;
  if (!valid(message) || matches.length !== 1 || report.role !== 'assistant' ||
      (report.protocolMessageID ?? message) !== message || (report.messageId ?? message) !== message) return 'unknown';
  const prompt = history.slice(0, history.indexOf(report)).reverse().find(m => m.role === 'user' && promptOrigin(ownerId, m) !== 'result');
  const origin = promptOrigin(ownerId, prompt);
  if (origin !== 'relay') return origin === 'owner' ? 'read' : 'unknown';
  if (directQuestion) return 'read'; // Never infer this from waitingOnInput alone.
  return Number.isSafeInteger(silentChecks) && silentChecks >= 2 ? 'read' : 'hold';
}

type Decision = { decisionId: string; destination: string; question: string; sources: CueSource[] };
/** One account, saved decisions first. Only an already-established decision ID
 * is identity; equal words, sibling work or a model's proposed target are not. */
export function mergeFamilyDecisions(decisions: readonly Decision[]) {
  const merged = new Map<string, Decision>();
  for (const decision of decisions) {
    if (!valid(decision.decisionId)) throw new Error('Missing decision identity');
    const first: Decision = merged.get(decision.decisionId) ?? { ...decision, sources: [] };
    const seen = new Set(first.sources.map(cueSourceKey));
    for (const source of decision.sources) {
      const key = cueSourceKey(source);
      if (!seen.has(key)) first.sources.push({ ...source });
      seen.add(key);
    }
    merged.set(decision.decisionId, first);
  }
  return [...merged.values()];
}

// A complete audience must come from a trusted adapter, never from the tool,
// absence of sharing fields, or creatorUserID. No such Amp mapping assumed.
export type RecipientSnapshot = FamilyFacts & {
  visibility?: string;
  responsibleThreadId?: string;
  audience?: { members?: readonly string[]; slack?: readonly string[] };
};
type Request = { id: string; text: string };
type RecipientReview = {
  scope: string;
  complete: boolean;
  missing: readonly string[];
  rows: readonly RecipientSnapshot[];
};

/** One server-owned instance per account/turn, across all tool calls. Seal only
 * at end of turn. Supply the complete matched scope (not the whole sidebar)
 * both times. Confirmation consumes the preview even on failure. This is a
 * preflight, not a durable claim: the coordinator journal still owns replay. */
export function familyTurn(ownerId: string) {
  const requests = new Map<string, string>();
  let sealed = false;
  let invalid = !valid(ownerId);
  let preview: string | undefined;

  function inspect({ scope, complete, missing, rows }: RecipientReview) {
    const recipients: Request[] = [];
    const blocked: string[] = [];
    const audience = [];
    for (const [id, text] of requests) {
      const matches = rows.filter(row => row.id === id);
      const row = matches[0];
      const members = row?.audience?.members;
      const slack = row?.audience?.slack;
      audience.push({ id, visibility: row?.visibility, members, slack });
      if (matches.length !== 1 || row.ownerId !== ownerId || row.independent !== true || row.standalone !== true ||
          row.related.length || row.space !== false || row.handAdded !== false || row.responsibleThreadId !== id ||
          row.visibility !== 'private' || !Array.isArray(members) || members.length !== 1 || members[0] !== ownerId ||
          !Array.isArray(slack) || slack.length) blocked.push(id);
      else recipients.push({ id, text });
    }
    for (const row of rows) if (!requests.has(row.id)) blocked.push(row.id);
    const eligible = !invalid && requests.size > 0 && !blocked.length && complete === true &&
      typeof scope === 'string' && !!scope.trim() && Array.isArray(missing) && !missing.length;
    return { scope, missing, recipients: eligible ? recipients : [], blocked, audience, eligible };
  }

  return {
    add({ id, text }: Request) {
      if (sealed || !valid(id) || typeof text !== 'string' || !text.trim() || (requests.has(id) && requests.get(id) !== text)) {
        invalid = true;
        return;
      }
      requests.set(id, text);
    },
    finish(current: RecipientReview) {
      if (sealed) throw new Error('Turn already closed');
      sealed = true;
      const result = inspect(current);
      if (result.eligible) preview = JSON.stringify(result);
      return result;
    },
    confirm(fresh: RecipientReview, approved: readonly Request[]): Request[] {
      const expected = preview;
      preview = undefined;
      if (!expected || !Array.isArray(approved) || approved.length !== requests.size) return [];
      for (const [id, text] of requests) {
        if (!approved.some(row => row?.id === id && row.text === text)) return [];
      }
      const checked = inspect(fresh);
      return JSON.stringify(checked) === expected ? checked.recipients : [];
    },
  };
}
