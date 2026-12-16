# Tier 3 - offline Puck fallback

Dec 16, 2026. Isolated candidate `0eceb22` on `66c9978`. Keep out of the M6/M7/M8 merge. One active hour maximum including setup. Target: six checks below, zero unselected Puck requests, crossed markers or worker appends. If blocked, preserve the failing check and leave fallback unverified. No changes to routing decisions or the [Amp access findings](model-jobs.md).

Local ask submission requires an explicit choice. Choosing Puck authorizes Amp billing and the current ask's discussion, including prior provider turns. Selection itself does not submit the draft. Losing a login leaves local history readable using the saved identity. Actions still require a verified identity. Existing profiles without a saved choice must choose an agent too. Background readings always use Puck and Amp billing. Settings explains this separate path. Confirm the reading policy with Clayton before live use.

## Six checks passed with simulated providers

1. Before the fix, the unselected local default reached simulated Puck and returned advice (200). Now the same request returns 409 before creating any conversation.
2. With Codex selected, removing the synthetic login originally broke history (500). Now the old reply remains readable and a submission returns 409 with the signed-out notice. No Puck creation. Missing Codex and Claude login loss also passed the account tests, not a live login trial.
3. In Chromium, Settings → Use Puck on Amp preserved the draft. Resubmitting showed working progress, then the simulated advice under Amp/Puck. One new routing conversation was archived and one discussion retained. No worker append or automatic retry.
4. The HTTP test inspected both outgoing Puck prompts for each ask. Tile included amber and excluded paper and indigo. Paper included indigo and excluded tile, amber and the tile advice. Existing M6 tests covered owner and profile separation.
5. Injecting a routing append failure produced one attempt, an archive and 409. The browser kept the failed draft. No new exchange or provider switch.
6. Switching asks while routing archived the reading without a discussion append. The second ask showed only indigo. Replacing the provider session during polling also discarded the pending result. Cancellation stops local polling. It cannot undo an append or prove a remote charge stopped.

## Combined evidence

On `0eceb22`, 438/438 passed at the repository root with a clean environment, Node 26.13.1, `M8_ROLLBACK=1` and all `scripts/test-*.ts` except live CLI parity, plus `test-thread-state.mjs` and `test-dictation.mjs`. Include `server/` from `43d533d`, `f2e4386` and `c358960` under `.amp/in/orb-backup/<revision>/` for rollback. The nested `.amp` checkout returned 403 on three preview checks. The root run used the same code and passed all three. Build, type check and map passed with existing CLI inventory warnings. `bash scripts/check-reading-controls.sh` caught 13/13 injected faults.

The independent reviewer passed 422/422 in a separate run including 15 rollback checks. Reverting the three server files caused all three new controls to fail. Restoring them passed. The browser journey above is the builder's observation only. The fixture used built Cue, loopback HTTP, synthetic accounts and asks, mocked unrelated shell data and simulated external transports. At 810 pixels tall the composer covered the Next button's click point after multiple replies. The cancellation check used a taller viewport.

O: the tests intercept Puck at the socket and HTTP boundaries and Codex at its discussion method. No live sends, billing, Studio, model quality or remote cancellation verified. Amp's unpublished routes remain unchanged. G remains failed.

## Next stays above the reply box

The isolated rebase of `52b19fc` onto `a4a2ad7` is `1314303`. On that baseline, Chromium at 910 × 810 with three simulated replies and a 260 px discussion scroll placed the bottom of Next at 738 px. The text field began at 683 px. The composer intercepted a real click. The regression check in `bash scripts/cue-ui/run.sh m5` failed before the layout change.

The discussion now scrolls separately above Next. In the same fixture Next ended at 634 px with one line and 535 px with six lines. At heights 720, 780, 810, 840 and 900 px, Next stayed 49 px above the text field in both cases. All 20 clicks switched asks. Typing and returning preserved both drafts, including line breaks. No live calls or worker messages. Independent offline review passed `99c6e02`.

O: on `99c6e02`, open Annual Pricing in the sample preview with one and six draft lines. Scroll to Details and open it. At 851 × 720, 910 × 810 and 1280 × 900, both split widths showed the pricing source. Centre hit tests reached Next, the field, Send, the chat link and pane controls. Typing, clicking Next with Details expanded and returning through Home preserved the edit. At 850 × 800 and 390 × 740, Details replaced the ask. Back and Close restored the controls and draft. All ten cases passed in Chromium. No submission, native window or touch test.
