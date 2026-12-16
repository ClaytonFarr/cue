# Tier 3 - offline Puck fallback

Dec 16, 2026. Separate candidate `288d446` on disposable `e927ece`. Keep out of the M6/M7/M8 merge. One active hour maximum including setup. Target: six checks below, zero unselected Puck requests, crossed markers or worker appends. If blocked, preserve the failing check and leave fallback unverified. No changes to routing decisions or the [Amp access findings](model-jobs.md).

Local ask submission requires an explicit choice. Choosing Puck authorizes Amp billing and the current ask's discussion, including prior provider turns. Selection itself does not submit the draft. Losing a login leaves local history readable using the saved identity. Actions still require a verified identity. Automated background readings and the separate setup work are outside this decision.

## Six checks passed with simulated providers

1. Before the fix, the unselected local default reached simulated Puck and returned advice (200). Now the same request returns 409 before creating any conversation.
2. With Codex selected, removing the synthetic login originally broke history (500). Now the old reply remains readable and a submission returns 409 with the signed-out notice. No Puck creation. Missing Codex and Claude login loss also passed the account tests, not a live login trial.
3. In Chromium, Settings → Use Puck preserved the draft. Resubmitting showed working progress, then the simulated advice under Amp/Puck. One new routing conversation was archived and one discussion retained. No worker append or automatic retry.
4. The HTTP test inspected both outgoing Puck prompts for each ask. Tile included amber and excluded paper and indigo. Paper included indigo and excluded tile, amber and the tile advice. Existing M6 tests covered owner and profile separation.
5. Injecting a routing append failure produced one attempt, an archive and 409. The browser kept the failed draft. No new exchange or provider switch.
6. Switching asks while routing archived the reading without a discussion append. The second ask showed only indigo. Replacing the provider session during polling also discarded the pending result. Cancellation stops local polling. It cannot undo an append or prove a remote charge stopped.

Run `bash .agents/setup` then `pnpm exec tsx --test scripts/test-puck-{ask,fallback}.ts scripts/test-m6.ts scripts/test-model-{accounts,setup,discussion}.ts scripts/test-cue-producer.ts` (79 passed). TypeScript and the map check passed with existing CLI drift warnings. The browser recording used built Cue, loopback HTTP, synthetic accounts and asks, mocked unrelated shell data and simulated external transports. The test intercepts Puck at the socket request and HTTP boundaries, Codex at its discussion method. No live sends, billing, Studio, model quality or remote cancellation verified. Amp's unpublished routes remain unchanged. G remains failed.
