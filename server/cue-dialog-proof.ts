import { createHash } from 'node:crypto';

type Scope = { ownerId: string; thread: string };
type Request = { requestId: string; revision: string };
type Answer = string | boolean;
type Claim = Scope & Request & { result: Answer; clicked: boolean };
type Binding = { toolUseID: string; useMessage: string };

// Cue evidence contract, NOT Amp wire fields. I: neither a one-to-one link
// from a request revision to a tool call nor a dialog answer codec has been
// verified. No live adapter yet. Never construct links from order or wording.
export type DialogEvidence = Scope & {
  // All independently verified links at claim, before responding.
  links: readonly (Request & Binding)[];
  // Complete, identity-checked history (cue-transport.history), oldest first.
  messages: ReadonlyMap<string, any>;
  // Decode only a known dialog tool's actual answer, not its display text.
  decodeAnswer: (tool: unknown, payload: unknown) => Answer | undefined;
};

const valid = (id: unknown): id is string => typeof id === 'string' && !!id && id.trim() === id;

// Same revision as ChatView and cueDialogs. A trusted click is a separate
// precondition, never inferred from a boolean answer or from tool history.
export function dialogAnswerAllowed(revision: string, result: unknown, clicked: boolean): result is Answer {
  let tuple;
  try { tuple = JSON.parse(revision); } catch { return false; }
  if (!Array.isArray(tuple) || tuple.length !== 2 || JSON.stringify(tuple) !== revision) return false;
  const [method, options] = tuple;
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      ('requireHuman' in options && typeof options.requireHuman !== 'boolean') ||
      (options.requireHuman && clicked !== true)) return false;
  if (method === 'ui.confirm') return typeof result === 'boolean';
  if (typeof result !== 'string' || !result.trim()) return false;
  if (method === 'ui.input') return true;
  const labels = options.options;
  return method === 'ui.select' && Array.isArray(labels) && labels.length > 0 &&
    labels.every(valid) && new Set(labels).size === labels.length &&
    (!('allowOther' in options) || typeof options.allowOther === 'boolean') &&
    (labels.includes(result) || options.allowOther === true);
}

function inspect(claim: Claim, evidence: DialogEvidence) {
  const { ownerId, thread, requestId, revision, result } = claim;
  if (ownerId !== evidence.ownerId || thread !== evidence.thread ||
      ![ownerId, thread, requestId, revision].every(valid) || requestId.length > 300 ||
      !dialogAnswerAllowed(revision, result, claim.clicked)) return;

  const matches = evidence.links.filter(link => link.requestId === requestId);
  if (matches.length !== 1 || matches[0].revision !== revision) return;
  const { toolUseID, useMessage } = matches[0];
  if (!valid(toolUseID) || !valid(useMessage) || !/^M-[\w-]+$/.test(useMessage) ||
      evidence.links.some(link => link !== matches[0] && link.toolUseID === toolUseID)) return;

  let tool: unknown, payload: unknown, resultMessage: string | undefined;
  for (const [id, message] of evidence.messages) {
    if ((message?.protocolMessageID ?? message?.messageId) !== id ||
        (message.messageId != null && message.messageId !== id && !Number.isSafeInteger(message.messageId))) return;
    if (message.role === 'info') {
      if (Array.isArray(message.content) && message.content.some((b: any) => b?.type === 'tool_result' || b?.type === 'tool_use')) return;
      continue;
    }
    if (!Array.isArray(message.content)) return;
    for (const block of message.content) {
      // An unidentified call or result could be a second match.
      if ((block?.type === 'tool_use' && !valid(block.id)) ||
          (block?.type === 'tool_result' && !valid(block.toolUseID))) return;
      const call = block?.type === 'tool_use' && block.id === toolUseID;
      const answer = block?.type === 'tool_result' && block.toolUseID === toolUseID;
      if (!call && !answer) continue;
      const { meta, content } = message;
      if (message.state?.type !== 'complete' || block.hidden ||
          (meta != null && (typeof meta !== 'object' || Array.isArray(meta))) ||
          meta?.fromExecutorThreadID != null || meta?.fromToolUseID != null || meta?.fromSubagentToolUseID != null ||
          meta?.fromAutomation || meta?.automationType != null || meta?.fromPuck || meta?.generatedByPlugin ||
          (meta?.fromUserID != null && meta.fromUserID !== ownerId)) return;
      if (call) {
        if (tool || id !== useMessage || message.role !== 'assistant') return;
        tool = block;
        continue;
      }
      if (!tool || resultMessage || !/^M-[\w-]+$/.test(id) || message.role !== 'user' ||
          !content.every((b: any) => b?.type === 'tool_result') ||
          block.run?.status !== 'done' || block.run.error != null || block.run.result == null) return;
      resultMessage = id;
      payload = block.run.result;
    }
  }
  if (tool) return { toolUseID, useMessage, tool, payload, resultMessage,
    toolHash: createHash('sha256').update(JSON.stringify(tool)).digest('hex') };
}

/** Before any effect: require an unambiguous current request, the linked
 * call in complete history and no result yet. Save this binding with the claim. */
export function bindDialog(claim: Claim, pending: readonly Request[], evidence: DialogEvidence) {
  const matches = pending.filter(r => r.requestId === claim.requestId);
  if (matches.length !== 1 || matches[0].revision !== claim.revision) return;
  const observed = inspect(claim, evidence);
  if (!observed || observed.resultMessage) return;
  return { ...claim, toolUseID: observed.toolUseID, useMessage: observed.useMessage, toolHash: observed.toolHash };
}

/** Undefined means uncertain, never retry. Proves the request's answer,
 * not the responder's identity or human consent. */
export function dialogProof(claim: Claim & Binding & { toolHash: string }, evidence?: DialogEvidence) {
  if (!evidence) return;
  const observed = inspect(claim, evidence);
  if (!observed?.resultMessage || observed.toolUseID !== claim.toolUseID || observed.useMessage !== claim.useMessage ||
      observed.toolHash !== claim.toolHash) return;
  try {
    if (evidence.decodeAnswer(observed.tool, observed.payload) !== claim.result) return;
  } catch { return; } // An unreadable result cannot prove delivery.
  return { ...claim, resultMessage: observed.resultMessage };
}
