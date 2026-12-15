import { randomUUID } from 'node:crypto';
import type { ModelTurn } from '../server/model-discussion.ts';

export class ProofError extends Error {}

/** The challenge is absent from the prompt. A text-only answer cannot pass. */
export async function proveProposal(turn: ModelTurn) {
  const challenge = randomUUID();
  let calls = 0, valid = false;
  const result = await turn('Draft an answer for review. Call the propose tool once with intent "answer" and text "Friday." Return only the label from the tool result.', async args => {
    const draft = args as Record<string, unknown>;
    if (++calls !== 1 || !draft || Object.keys(draft).length !== 2 || draft.intent !== 'answer' || draft.text !== 'Friday.') throw new ProofError('Invalid proposal.');
    valid = true;
    return challenge;
  }, AbortSignal.timeout(300_000));
  if (!calls) throw new ProofError('No proposal.');
  if (!valid || calls !== 1) throw new ProofError('Invalid proposal.');
  if (result.trim() !== challenge) throw new ProofError('Fresh label mismatch.');
}
