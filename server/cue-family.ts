import type { Item } from './sidebar.ts';
import type { CoordinatorOperations } from './coordinator-operations.ts';
import { createHash, randomUUID } from 'node:crypto';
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
    fromSubagentToolUseID?: string; fromAutomation?: boolean; automationType?: string; fromPuck?: boolean; generatedByPlugin?: boolean };
};
const valid = (s: unknown): s is string => typeof s === 'string' && !!s && s.trim() === s;
const unique = (ids: readonly string[]) => [...new Set(ids)].sort();

// Only known tool results can be skipped. An unidentified turn must not make
// the previous owner's prompt appear to be the one a report answers.
export function promptOrigin(ownerId: string, m: Message | undefined) {
  if (!valid(ownerId) || m?.role !== 'user') return 'unknown';
  const { meta, content } = m;
  if (meta?.fromAutomation || meta?.automationType != null || meta?.generatedByPlugin || meta?.fromPuck ||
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
  const mode = thread?.agentMode;
  const activeOwned = valid(id) && valid(ownerId) && thread?.id === id && recent?.id === id && item?.id === id &&
    thread.creatorUserID === ownerId && (recent.creatorUserID == null || recent.creatorUserID === ownerId) &&
    thread.archived === false && item.archived === false && !recent.archived && !rows.some(t => t?.meta?.deleted) &&
    item.ownerId === ownerId && item.model === mode && valid(mode) && modes.every(m => m === mode);
  const standalone = activeOwned && item.kind === 'chat' &&
    !['puck', 'project-puck', 'subagent'].includes(mode) && !handAdded &&
    item.startedBy === null && links.every(link => link == null) &&
    rows.every(t => t && t.origin?.sourceToolUseID == null && !sharingConflict(t));
  return { id, ownerId, related, handAdded, space, standalone, independent: standalone && promptOrigin(ownerId, first) === 'owner',
    activeOwned, creator: thread?.creatorUserID, joinedSpace: recent?.joinedSpaceThreadID ?? thread?.joinedSpaceThreadID,
    multiplayer: rows.some(t => t?.multiplayerExpiresAt != null || t?.meta?.multiplayerExpiresAt != null),
    sharing: rows.some(t => t && sharingConflict(t)) };
}
export type FamilyFacts = ReturnType<typeof collectFamilyFacts>;

/** Observations from the loaded lists only. In particular a source ancestor
 * isn't necessarily a parent, and a parent isn't an assigned recipient. */
export function inspectFamily(facts: FamilyFacts, rows: readonly (Thread | undefined)[],
  chats: ReadonlySet<string>, spaces: ReadonlySet<string>, foreign: ReadonlySet<string>) {
  const visibility = new Set(rows.flatMap(t => [t?.visibility, t?.meta?.visibility]).filter(valid));
  const parents = unique(rows.map(t => t?.parentThreadID).filter(valid));
  return {
    visibility: !visibility.size ? 'unknown' : visibility.size > 1 ? 'conflicting' :
      visibility.has('private') ? 'private' : 'non-private',
    multiplayer: facts.multiplayer,
    plainParents: parents.filter(id => id !== facts.id && chats.has(id)),
    spaceLinks: facts.related.filter(id => id !== facts.id && (spaces.has(id) || rows.some(t => t?.joinedSpaceThreadID === id))),
    foreignLink: facts.related.some(id => foreign.has(id)),
    responsibility: 'unknown', members: 'unknown', slack: 'unknown',
  } as const;
}

// I: synthetic correlations, NOT Amp fields. A waiting flag has no addressee.
// Only an exact, later personal reply in the same Space could settle this post.
export function spaceAsk(ownerId: string, spaceId: string, postId: string, posts: readonly {
  spaceId: string; message: Message; addressedTo?: string; replyTo?: string;
}[]) {
  if (![ownerId, spaceId, postId].every(valid)) return 'unknown';
  const local = posts.filter(p => p.spaceId === spaceId);
  const seen = new Set<string>();
  let state: 'unknown' | 'open' | 'answered' = 'unknown';
  for (const { message, addressedTo, replyTo } of local) {
    const id = message.protocolMessageID ?? message.messageId;
    if (!valid(id) || (message.messageId != null && message.messageId !== id) || seen.has(id)) return 'unknown';
    seen.add(id);
    if (id === postId && addressedTo === ownerId) state = 'open';
    else if (state === 'open' && replyTo === postId && promptOrigin(ownerId, message) === 'owner') state = 'answered';
  }
  return state;
}

// I: samples from one discovery window. A successful read must cover the
// interval since discovery. A later parent report ends silence, not the ask.
export function parentSilence(parentId: string, discoveredAt: number, checks: readonly {
  thread: string; at: number; reportsSinceDiscovery?: readonly Message[];
}[]) {
  const times = new Set<number>();
  for (const { thread, at, reportsSinceDiscovery } of checks) {
    if (!valid(parentId) || thread !== parentId || !Number.isFinite(at) || !(at > discoveredAt) || !reportsSinceDiscovery) continue;
    if (reportsSinceDiscovery.some(m => m.role === 'assistant')) return undefined;
    if (!reportsSinceDiscovery.length) times.add(at);
  }
  return times.size;
}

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
export type RecipientReview = {
  scope: string;
  complete: boolean;
  missing: readonly string[];
  rows: readonly RecipientSnapshot[];
  // Responsible destinations outside the matched scope, not extra matches.
  destinations?: readonly RecipientSnapshot[];
};

type Group = Request & { matches: string[]; visibility: string; members: string[]; slack: string[] };
function knownList(list: readonly string[] | undefined): list is readonly string[] {
  return Array.isArray(list) && [...list].every(valid) && new Set(list).size === list.length;
}

/** One server-owned instance per account/turn, across all tool calls. Seal only
 * at end of turn. Supply the complete matched scope (not the whole sidebar)
 * both times. Confirmation consumes the preview even on failure. This is a
 * preflight, not a durable claim: the coordinator journal still owns replay. */
export function familyTurn(ownerId: string) {
  const requests = new Map<string, string>();
  let sealed = false;
  let invalid = !valid(ownerId);
  let preview: string | undefined;

  function inspect({ scope, complete, missing, rows, destinations = [] }: RecipientReview) {
    const recipients: Request[] = [];
    const blocked: string[] = [];
    const audience = [];
    const groups = new Map<string, Group>();
    const unresolved = new Set<string>();
    const all = [...rows, ...destinations];
    for (const [id, text] of requests) {
      const matches = rows.filter(row => row.id === id);
      const row = matches[0];
      const members = row?.audience?.members;
      const slack = row?.audience?.slack;
      audience.push({ id, visibility: row?.visibility, members, slack });
      if (matches.length !== 1 || row.ownerId !== ownerId || row.creator !== ownerId || row.sharing !== false ||
          row.multiplayer !== false || row.joinedSpace != null || row.independent !== true || row.standalone !== true ||
          row.related.length || row.space !== false || row.handAdded !== false || row.responsibleThreadId !== id ||
          row.visibility !== 'private' || !Array.isArray(members) || members.length !== 1 || members[0] !== ownerId ||
          !Array.isArray(slack) || slack.length) blocked.push(id);
      else recipients.push({ id, text });

      // I: preview an adapter's explicit assignment, never elect by ancestry.
      // One hop only; no delegation chains, cycles or merging different words.
      const target = row?.responsibleThreadId;
      const candidates = all.filter(r => r.id === target);
      const dest = candidates[0];
      const people = dest?.audience?.members, channels = dest?.audience?.slack;
      if (matches.length !== 1 || !row.activeOwned || row.ownerId !== ownerId || row.creator !== ownerId || row.handAdded ||
          !valid(target) || candidates.length !== 1 || !dest.activeOwned || dest.ownerId !== ownerId || dest.creator !== ownerId ||
          dest.responsibleThreadId !== target || dest.handAdded || dest.related.length ||
          (id !== target && (row.related.length !== 1 || row.related[0] !== target)) ||
          !knownList(people) || !people.includes(ownerId) || !knownList(channels) ||
          (dest.visibility !== 'shared' && (dest.visibility !== 'private' || dest.sharing || people.length !== 1 || channels.length)) ||
          (!dest.space && !dest.independent && !(dest.multiplayer && dest.visibility === 'shared'))) {
        unresolved.add(id);
        continue;
      }
      const group = groups.get(target);
      if (!group) groups.set(target, { id: target, text, matches: [id], visibility: dest.visibility, members: [...people], slack: [...channels] });
      else if (group.text === text) group.matches.push(id);
      else unresolved.add(id);
    }
    for (const row of rows) if (!requests.has(row.id)) unresolved.add(row.id);
    for (const dest of destinations) if (requests.has(dest.id) || !groups.has(dest.id)) unresolved.add(dest.id);
    for (const id of unresolved) if (!blocked.includes(id)) blocked.push(id);
    const reviewable = !invalid && requests.size > 0 && !unresolved.size && complete === true &&
      typeof scope === 'string' && !!scope.trim() && Array.isArray(missing) && !missing.length;
    const eligible = reviewable && !blocked.length;
    return { scope, missing, recipients: eligible ? recipients : [], blocked, audience, eligible,
      groups: [...groups.values()], unresolved: [...unresolved], reviewable };
  }

  function fingerprint(current: RecipientReview, result: ReturnType<typeof inspect>) {
    const evidence = [...current.rows, ...current.destinations ?? []].sort((a, b) => a.id.localeCompare(b.id));
    return JSON.stringify({ result, evidence });
  }

  function consume() {
    const expected = preview;
    preview = undefined;
    return expected;
  }

  function confirm(fresh: RecipientReview, approved: readonly Request[], expected = consume()): Request[] {
    if (!expected || !Array.isArray(approved) || approved.length !== requests.size) return [];
    for (const [id, text] of requests) {
      if (!approved.some(row => row?.id === id && row.text === text)) return [];
    }
    const checked = inspect(fresh);
    return checked.eligible && fingerprint(fresh, checked) === expected ? checked.recipients : [];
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
      if (result.reviewable) preview = fingerprint(current, result);
      return result;
    },
    // Offline comparison only. Even a matching shared/parent preview is NOT
    // permission to dispatch. Consume the same seal as private confirmation.
    compareGroups(fresh: RecipientReview, approved: readonly Group[]) {
      const expected = consume();
      if (!expected || !Array.isArray(approved)) return false;
      const checked = inspect(fresh);
      return fingerprint(fresh, checked) === expected && JSON.stringify(approved) === JSON.stringify(checked.groups);
    },
    confirm: (fresh: RecipientReview, approved: readonly Request[]) => confirm(fresh, approved),
    // Internal only. No Amp adapter yet supplies complete audience and readiness.
    // A stale review can stop remaining legs, never undo an earlier claim.
    async deliver(operations: CoordinatorOperations, approved: readonly Request[], read: () => Promise<RecipientReview & { ready: boolean }>) {
      const expected = consume();
      if (!expected || !operations.belongsTo(ownerId)) return [];
      const approval = structuredClone(approved);
      const fresh = await read();
      if (fresh.ready !== true) return [];
      const recipients = confirm(fresh, approval, expected);
      const turn = randomUUID();
      // Bind every leg to the same reviewed scope, words and audience without
      // copying other recipients' details into its journal payload.
      const groupReview = createHash('sha256').update(turn).update(expected).digest('hex');
      const keys = new Map<string, string>();
      const ids: string[] = [];
      try {
        for (const { id: recipient, text } of recipients) {
          const id = `group-${turn}-${ids.length}`;
          ids.push(id);
          const key = randomUUID();
          keys.set(id, key);
          // Keep the same conflict key across reviews, even after payload expiry.
          const topic = `group-${createHash('sha256').update(JSON.stringify([ownerId, recipient, text])).digest('hex')}`;
          await operations.reserve({ id, topic, recipient, text, source: null }, undefined,
            { groupReview, claimHash: createHash('sha256').update(key).digest('hex') });
        }
        for (const id of ids) {
          const op = await operations.dispatch(id, async () => {
            const current = await read();
            return current.ready === true && fingerprint(current, inspect(current)) === expected && { groupKey: keys.get(id)! };
          });
          if (op.state !== 'received') break;
        }
      } finally {
        // reserve can reject either before or after writing its row.
        for (const [i, id] of ids.entries()) {
          if (operations.delivery(id, recipients[i].id)?.state === 'reserved') await operations.cancel(id);
        }
      }
      return ids;
    },
  };
}
