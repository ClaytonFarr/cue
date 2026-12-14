// Only the disposable helper's discussion service gets this catalog and agent.
import assert from 'node:assert/strict';
import { cuePreferences as preferences } from '../../server/cue-preferences.ts';
import { cueConversation as conversation, type ConversationIO } from '../../server/cue-conversation.ts';
export { ampDiscussionPuck } from '../../server/cue-conversation.ts';
export * from '../../server/cue-discussion-service.ts';

assert.equal(process.env.AMP_API_KEY, 'fake-cue-only');
const model = 'fixture-direct';
export function directAgentAvailable() { return true; }

export function cuePreferences(directory: string) {
  return preferences(directory, { ask: [], answer: [], evidence: [], priority: [], speech: [], agent: [model] });
}

export function cueConversation(io: ConversationIO) {
  return conversation({ ...io, agent: {
    model, toolsOff: true, authorized: () => true,
    async *stream(prompt, signal) {
      signal.throwIfAborted();
      const { question, context } = JSON.parse(prompt.split('\n').at(-1)!);
      if (question === 'Draft a private export check.') {
        yield 'Check the export for private comments. Report the count without publishing.';
        return;
      }
      if (question === 'What is the private review status?') {
        assert.match(context, /Private \| Withheld/);
        yield 'The review status is “Withheld”.';
        return;
      }
      assert.equal(question, 'Why exclude private comments?');
      assert.match(context, /38 public comments and 12 private comments\./);
      yield 'The “12 private comments”';
      yield ' are not for public distribution.';
    },
  } });
}
