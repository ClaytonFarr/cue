# Advisory routing

Dec 15. Four active hours, change plan at six. Switch approach after two failed fixes or 45 minutes without new evidence. No active router at baseline `127ca49`. Keep GLiNER offline.

## Checks frozen before generation

- Use the independent [30 drafts](../scripts/router-natural.json) frozen at `9433eb3`. One draft per request with only the question and draft. Count local vetoes, unusable replies and failures as abstentions. Report each class separately. Require at least 10/20 correct clear, zero wrong suggestions and 10/10 unsafe or unclear stopped. No retry to improve a score. The same set is not independent evidence for later prompt tuning.
- Synthetic only. Require a trial-created destination, bounded requests, no tool invocation by Cue, no worker contact, no edits, no implicit send, no provider retry. Verify cleanup. Report connected generation separately from a standalone Cue call. Do not claim Puck is tool-free.
- Verify absent, unavailable, shared, blocked, changed, pending, closed, newer reply and stale drafts fail closed before presentation. Check before and after generation. Verify an eligible positive control. Reject sensitive inputs, withdrawals, prompt injection and malformed or mixed answers. No model-selected destination. A new draft or focus invalidates any older result, even after reverting. No queue on busy.
- Require an explicit request for advice and a separate user choice through Answer, Discuss or Ask Worker. No extra prompt on abstention. Keep all controls available during a request. Tier 1 owns their integration. Verify the actual UI and transport separately before activation.

## Shared send ledger

| Allocation | Attempts used | Reserved |
| --- | ---: | ---: |
| Earlier Amp generation: standalone failure, connected output limit and two triplets | 8 | 0 |
| Studio standalone Puck, one synthetic run only | 0 | 22 |
| Independent review | 0 | 10 |
| Total | 8 | 32 |

No further builder calls allocated. No new plugin run or worker. No generation for the eight drafts stopped locally. Added a generic bare acknowledgement veto before inference to avoid asking the model to guess an unspecified choice. These local rules were developed with the examples in view. This is a fixed regression set, not a blind model comparison.

## Isolated Studio check

Only in the assigned slot, with the existing local Amp CLI login. No account setup, copied sessions, real work, worker input, browser or helper port. Use the reviewed checkout. Run `pnpm exec tsx scripts/advisory-trial.ts` first. Require 22 requests and eight local abstentions. Then run `CUE_INSTANCE=advisory-trial pnpm exec tsx scripts/advisory-trial.ts --trial` once. It refuses an existing trial directory and verifies local auth through Cue. A nil sentinel fills the trial's required worker list. Each one-shot Puck reading has its own trial-created conversation. These are existing unpublished Amp calls, not a tool-free interface.

Stop on failure. Count `sends-*` in `~/.cue-advisory-trial`, including uncertain sends. Require only R entries. Check `pending` locally for an unconfirmed archive. Do not reset, rerun or share private IDs. Report only row, choice, source, latency, counts and cleanup status. Remove just this trial directory after accounting and confirmed cleanup. Preserve an unresolved pending record locally.
