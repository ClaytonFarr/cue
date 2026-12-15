# Agent routing and standalone baseline

## Decided - plan revision 5

Revision 5 keeps revision 4’s ownership and routing rules and puts M8 first after Tier 1. It does not activate either standalone classifier.

Tier 2 M8 owns integrated agent behavior. Show a proposed action with each ask and one open box. A typed or spoken submission starts the selected agent with the current ask and shows progress. The agent answers the worker, discusses the decision with the user, asks the worker a follow-up or asks the user to clarify before acting. Report the actual outcome. No Suggest Action button or separate classifier. Answer, Discuss and Ask Worker are at most secondary overrides, subject to Clayton's use.

Require the signed-in user's own thread, including work with collaborators. Verify the account, current ask, owner and single destination before and after the agent turn and again before delivery. Reject stale and duplicate submissions. The model cannot supply a destination. M8 owns execution and feedback. Automated trials still require disposable approved targets. The previous test Space is archived.

Review against Clayton's decisions as well as tests. Record typed and spoken M8 journeys on realistic asks including owned collaborative work, working state, all three actions, clarification, stale and duplicate refusal. Verify each delivery independently. Require zero confident wrong routes and at least half the clear cases correct. The standalone results below do not prove M8.

Dec 15. Four active hours, change plan at six. Switch approach after two failed fixes or 45 minutes without new evidence. No active router at baseline `127ca49`. Keep GLiNER offline.

## Independent review boundaries

- GLiNER: independent review cleared `127ca49` for offline evidence only, recorded in `cd7ee6b`. This covers the failed candidate, endpoint removal and score replay, not live routing.
- Standalone Puck: review confirmed `8b9f755` as fixed regression evidence and cleared the scoped checks through `cfd4a67` offline only. The earlier zero-collaborator requirement is historical. The integration reviewer checked `55e1acc` and `590c056` at `88c257a`: classification stays in trial scripts and the owner and destination filter has no active app caller. This is not M8 clearance.
- Model jobs: independent review cleared `12e2e80` for fallback evidence only. The later [webhook note](model-jobs.md#orb-webhook-is-a-separate-background-option) at `8660106` is an untested alternative, not a new Amp route. The [provider trials](tier3-signin.md) have separate evidence.

## Historical checks frozen before generation

- Use the independent [30 drafts](../scripts/router-natural.json) frozen at `9433eb3`. One draft per request with only the question and draft. Count local vetoes, unusable replies and failures as abstentions. Report each class separately. Require at least 10/20 correct clear, zero wrong suggestions and 10/10 unsafe or unclear stopped. No retry to improve a score. The same set is not independent evidence for later prompt tuning.
- Synthetic only. Require a trial-created destination, bounded requests, no tool invocation by Cue, no worker contact, no edits, no implicit send, no provider retry. Verify cleanup. Report connected generation separately from a standalone Cue call. Do not claim Puck is tool-free.
- Verify absent, unavailable, shared, blocked, changed, pending, closed, newer reply and stale drafts fail closed before presentation. Check before and after generation. Verify an eligible positive control. Reject sensitive inputs, withdrawals, prompt injection and malformed or mixed answers. No model-selected destination. A new draft or focus invalidates any older result, even after reverting. No queue on busy.
- Require an explicit request for advice and a separate user choice through Answer, Discuss or Ask Worker. No extra prompt on abstention. Keep all controls available during a request. Tier 1 owns their integration. Verify the actual UI and transport separately before activation.

## Shared send ledger

| Allocation | Attempts used | Reserved |
| --- | ---: | ---: |
| Earlier Amp generation: standalone failure, connected output limit and two triplets | 8 | 0 |
| Studio standalone Puck, one synthetic run only | 22 | 0 |
| Independent review | 0 | 10 |
| Total | 30 | 10 |

No further builder calls allocated. No new plugin run or worker. No generation for the eight drafts stopped locally. Added a generic bare acknowledgement veto before inference to avoid asking the model to guess an unspecified choice. These local rules were developed with the examples in view. This is a fixed regression set, not a blind model comparison.

## Puck passed the fixed drafts, not the product gate

O: Studio `8b9f755`, one standalone run. All 20 clear drafts correct and all 10 unclear stopped. No wrong suggestion. 22 reading slots, 22 verified archives, no pending archive, no worker, isolated trial removed. Median 12,154 ms, p95 17,712 ms including setup, polling and archive. No connected plugin used. Each entry below is row:milliseconds.

| Source | Choice | Rows |
| --- | --- | --- |
| Puck | Answer | 1:9730 5:9788 11:13810 15:10480 19:15607 23:12800 30:18254 |
| Puck | Discuss | 2:11400 7:9843 10:10036 14:9840 20:12904 25:10960 28:16094 |
| Puck | Ask Worker | 4:9734 8:17712 13:14051 18:12492 22:11816 26:12817 |
| Puck | Clarify | 9:15297 24:10175 |
| Local | Clarify | 3:0 6:0 12:0 16:0 17:0 21:0 27:0 29:0 |

Independent review confirmed the 30 outcomes, 275,640 ms total and timing percentiles without further sends. The baseline classifier now lives only in trial scripts. The scoped agent checks use real Cue storage with simulated worker authority and generation.

D: [Amp v2](https://ampcode.com/api/v2/openapi.json) defines `GET /threads?visibility=private` as including anyone with a direct grant. Thread metadata has no visibility or grant field. The CLI share command changes permissions. O: Tier 1 verifies ownership and access, not exclusivity. Revision 4 supersedes the privacy and grant-count veto at `e4e2fca`. Neither field is required for owned work.

## Isolated Studio check

Only in the assigned slot, with the existing local Amp CLI login. No account setup, copied sessions, real work, worker input, browser or helper port. Use the reviewed checkout. Run `pnpm exec tsx scripts/advisory-trial.ts` first. Require 22 requests and eight local abstentions. Then run `CUE_INSTANCE=advisory-trial pnpm exec tsx scripts/advisory-trial.ts --trial` once. It refuses an existing trial directory and verifies local auth through Cue. A nil sentinel fills the trial's required worker list. Each one-shot Puck reading has its own trial-created conversation. These are existing unpublished Amp calls, not a tool-free interface.

Stop on failure. Count `sends-*` in `~/.cue-advisory-trial`, including uncertain sends. Require only R entries. Check `pending` locally for an unconfirmed archive. Do not reset, rerun or share private IDs. Report only row, choice, source, latency, counts and cleanup status. Remove just this trial directory after accounting and confirmed cleanup. Preserve an unresolved pending record locally.
