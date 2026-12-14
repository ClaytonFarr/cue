// Offline evidence rules, not senders or wire decoders. Missing proof means
// Uncertain. These inputs must come from the claimed operation and verified
// account reads, never from model arguments or a delivery report.
const id = (s: unknown): s is string => typeof s === 'string' && !!s && s.trim() === s;
const words = (s: unknown): s is string => typeof s === 'string' && !!s.trim();

type Scope = { ownerId: string; thread: string };
type V2Claim = Scope & { messageID: string; text: string };

/** Route eligibility only. This does not authorize a recipient or audience.
 * null means a verified unrestricted personal grant, not an unknown limit. */
export function v2Eligible(claim: V2Claim, target: Scope & { kind: string; workspace: string }, grant: {
  actor: string; kind: string; workspace: string | null; scopes: readonly string[];
}) {
  return id(claim.ownerId) && id(claim.thread) && id(claim.messageID) && words(claim.text) &&
    claim.ownerId === target.ownerId && claim.thread === target.thread && target.kind === 'orb' &&
    grant.actor === claim.ownerId && Array.isArray(grant.scopes) && grant.scopes.includes('amp.api:threads:write') &&
    (grant.kind === 'personal' || grant.kind === 'sign-in-with-amp') &&
    ((grant.kind === 'personal' && grant.workspace === null) || (id(target.workspace) && grant.workspace === target.workspace));
}

// Evidence for an already eligible, claimed POST. Queue movement is separate
// from receipt. Recovery needs complete history and verified human authorship.
export function v2Proof(claim: V2Claim, evidence: Scope & ({
  kind: 'response'; status: number; body: { thread?: { id?: string }; messageID?: string }; queued?: boolean;
} | {
  kind: 'history'; complete: boolean; messages: readonly { messageID: string; authorUserID?: string; text?: string }[];
})) {
  const { ownerId, thread, messageID, text } = claim;
  if (![ownerId, thread, messageID].every(id) || !words(text) || ownerId !== evidence.ownerId || thread !== evidence.thread) return;
  if (evidence.kind === 'response') {
    if (evidence.status !== 202 || evidence.body?.thread?.id !== thread || evidence.body.messageID !== messageID) return;
    return { ownerId, thread, messageID, queued: evidence.queued };
  }
  if (evidence.kind !== 'history' || evidence.complete !== true || !Array.isArray(evidence.messages)) return;
  const matches = evidence.messages.filter(m => m?.messageID === messageID);
  if (matches.length === 1 && matches[0].authorUserID === ownerId && matches[0].text === text) return { ownerId, thread, messageID };
}

type SpaceScope = { ownerId: string; spaceId: string };
type SpaceClaim = SpaceScope & { proposedId: string; answer: string; openAsks: number; question?: string;
  before: SpaceScope & { complete: boolean; postIds: readonly string[] } };

/** Preview and save these exact words before posting. */
export function spacePostText({ answer, openAsks, question }: SpaceClaim) {
  if (!words(answer) || !Number.isSafeInteger(openAsks) || openAsks < 1) return;
  if (openAsks === 1) return answer;
  if (words(question)) return `> ${question.replace(/\r\n?|\n/g, '\n> ')}\n\n${answer}`;
}

/** Bind only a verified return for this submission. I: the actual return
 * shape is unverified. Never substitute the proposed ID after a lost ack. */
export function bindSpacePost(claim: SpaceClaim, ack?: SpaceScope & { proposedId: string; postId: string }) {
  const text = spacePostText(claim);
  const before = claim.before;
  if (!before || before.complete !== true || before.ownerId !== claim.ownerId || before.spaceId !== claim.spaceId ||
      !Array.isArray(before.postIds) || !before.postIds.every(id) || before.postIds.includes(ack?.postId ?? '')) return;
  if (!text || !ack || ![ack.ownerId, ack.spaceId, ack.proposedId, ack.postId].every(id) ||
      claim.ownerId !== ack.ownerId || claim.spaceId !== ack.spaceId || claim.proposedId !== ack.proposedId) return;
  return { ownerId: claim.ownerId, spaceId: claim.spaceId, postId: ack.postId, text };
}

// Only the Space chat feed, not its agent thread. A missing post in an
// incremental event cannot establish absence. Refuse edited or mixed posts.
export function spacePostProof(bound: SpaceScope & { postId: string; text: string }, feed: SpaceScope & {
  method: string; params: { messages: readonly { messageId: string; author: { type: string; userId?: string };
    editedAt?: string; content: readonly { type: string; text?: string; hidden?: boolean }[] }[] };
}) {
  const { ownerId, spaceId, postId, text } = bound;
  if (![ownerId, spaceId, postId].every(id) || !words(text) || ownerId !== feed.ownerId || spaceId !== feed.spaceId ||
      feed.method !== 'space_chat' || !Array.isArray(feed.params?.messages)) return;
  const matches = feed.params.messages.filter(m => m?.messageId === postId);
  const [post] = matches;
  if (matches.length !== 1 || post.editedAt != null || post.author?.type !== 'user' || post.author.userId !== ownerId ||
      !Array.isArray(post.content) || post.content.length !== 1 || post.content[0]?.type !== 'text' ||
      post.content[0].hidden || post.content[0].text !== text) return;
  return { ownerId, spaceId, postId };
}
