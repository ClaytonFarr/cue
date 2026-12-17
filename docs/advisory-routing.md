# Agent routing and standalone baseline

Show a proposed action with each ask and one open box. A typed or spoken submission starts the selected agent with the current ask and shows progress. The agent answers the worker, discusses the decision with the user, asks the worker a follow-up or asks the user to clarify before acting. Report the actual outcome. No Suggest Action button or separate classifier. Answer, Discuss and Ask Worker are at most secondary overrides, subject to Clayton's use.

Require the signed-in user's own thread, including work with collaborators. Verify the account, current ask, owner and single destination before and after the agent turn and again before delivery. Reject stale and duplicate submissions. The model cannot supply a destination.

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
