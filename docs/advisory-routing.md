# Advisory routing

Dec 15. Four active hours, change plan at six. Switch approach after two failed fixes or 45 minutes without new evidence. No active router at baseline `127ca49`. Keep GLiNER offline.

## Checks frozen before generation

- Use the independent [30 drafts](../scripts/router-natural.json) frozen at `9433eb3`. One draft per request with only the question and draft. Count local vetoes, unusable replies and failures as abstentions. Report each class separately. Require at least 10/20 correct clear, zero wrong suggestions and 10/10 unsafe or unclear stopped. No retry to improve a score. The same set is not independent evidence for later prompt tuning.
- Synthetic only. Require a trial-created destination, bounded requests, no tool invocation by Cue, no worker contact, no edits, no implicit send, no provider retry. Verify cleanup. Report connected generation separately from a standalone Cue call. Do not claim Puck is tool-free.
- Verify absent, unavailable, shared, blocked, changed, pending, closed, newer reply and stale drafts fail closed before presentation. Check before and after generation. Verify an eligible positive control. Reject sensitive inputs, withdrawals, prompt injection and malformed or mixed answers. No model-selected destination. A new draft or focus invalidates any older result, even after reverting. No queue on busy.
- Require an explicit request for advice and a separate user choice through Answer, Discuss or Ask Worker. No extra prompt on abstention. Keep all controls available during a request. Tier 1 owns their integration. Verify the actual UI and transport separately before activation.
