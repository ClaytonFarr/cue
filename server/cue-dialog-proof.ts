type Scope = { ownerId: string; thread: string };
type Request = { requestId: string; revision: string };
type Answer = string | boolean;

// Cue evidence contract, NOT Amp wire fields. I: neither a one-to-one link
// from a request revision to a tool call nor a dialog answer codec has been
// verified. No live adapter yet. Never construct links from order or wording.
export type DialogEvidence = Scope & {
  // All independently verified links at claim, before responding.
  links: readonly (Request & { toolUseID: string; useMessage: string })[];
  // Complete, identity-checked history (cue-transport.history), oldest first.
  messages: ReadonlyMap<string, any>;
  // Decode only a known dialog tool's actual answer, not its display text.
  decodeAnswer: (tool: unknown, payload: unknown) => Answer | undefined;
};

const valid = (id: unknown): id is string => typeof id === 'string' && !!id && id.trim() === id;

/** Reconcile a validated, claimed answer. Undefined means uncertain, never retry.
 * Proves the request's answer, not the responder's identity or human consent. */
export function dialogProof(claim: Scope & Request & { result: Answer }, evidence?: DialogEvidence) {
  const { ownerId, thread, requestId, revision, result } = claim;
  if (!evidence || ownerId !== evidence.ownerId || thread !== evidence.thread ||
      ![ownerId, thread, requestId, revision].every(valid) ||
      !(typeof result === 'boolean' || (typeof result === 'string' && result.trim()))) return;

  const matches = evidence.links.filter(link => link.requestId === requestId);
  if (matches.length !== 1 || matches[0].revision !== revision) return;
  const { toolUseID, useMessage } = matches[0];
  if (!valid(toolUseID) || !valid(useMessage) || !/^M-[\w-]+$/.test(useMessage) ||
      evidence.links.some(link => link !== matches[0] && link.toolUseID === toolUseID)) return;

  let tool: unknown, payload: unknown, resultMessage: string | undefined;
  for (const [id, message] of evidence.messages) {
    if (message?.role === 'info') continue;
    if (!Array.isArray(message?.content)) return;
    for (const block of message.content) {
      // An unidentified call or result could be a second match.
      if ((block?.type === 'tool_use' && !valid(block.id)) ||
          (block?.type === 'tool_result' && !valid(block.toolUseID))) return;
      if (block?.type === 'tool_use' && block.id === toolUseID) {
        if (tool || id !== useMessage || message.role !== 'assistant' || message.state?.type !== 'complete') return;
        tool = block;
      }
      if (block?.type !== 'tool_result' || block.toolUseID !== toolUseID) continue;
      const { meta, content } = message;
      if (!tool || resultMessage || !/^M-[\w-]+$/.test(id) || message.role !== 'user' || message.state?.type !== 'complete' ||
          !content.every((b: any) => b?.type === 'tool_result') || meta?.fromExecutorThreadID != null ||
          meta?.fromToolUseID != null || meta?.fromSubagentToolUseID != null || meta?.fromAutomation || meta?.automationType != null ||
          meta?.fromPuck || meta?.generatedByPlugin || (meta?.fromUserID != null && meta.fromUserID !== ownerId) ||
          block.run?.status !== 'done' || block.run.error != null || block.run.result == null) return;
      resultMessage = id;
      payload = block.run.result;
    }
  }
  if (!resultMessage) return;
  try {
    if (evidence.decodeAnswer(tool, payload) !== result) return;
  } catch { return; } // An unreadable result cannot prove delivery.
  return { ownerId, thread, requestId, revision, toolUseID, useMessage, resultMessage, result };
}
