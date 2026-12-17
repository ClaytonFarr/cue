# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

## Home follow-up after Routing, before Stage 3

Decided Dec 17: make this a separate change after Routing merges. Clayton must approve its merge. Keep only Needs You and Done on Home. Fold Finished since you looked into Done without losing access to any results.

O, read-only incident investigation on `595c059`: a stale Dec 10 ask showed a pending preview like a discussion message, then refused Send before dispatch. The preview vanished. The draft survived, but the error pointed to a nonexistent receipt. Zero deliveries, duplicates or queued sends. Why settlement missed the ask is unproven. A separate missing history record blocked Discussion. This was not an agent routing failure. Leave the real card alone. Reproduce with disposable data.

- Backfill missing `cue_history` safely for legacy asks or allow Discussion to verify them without that row. Preserve source and ownership checks.
- Keep refused text visible. Explain the reason and the next step. Make Try Again show a useful result or remove it. Refresh alone cannot repair the history or resend the draft.
- Settle or flag asks when evidence shows the source has moved on. Do not present a stale decision as ready to send.
- Always name the recipient beside Send, including while the box contains text.

### Voice in the same follow-up queue

Decided Dec 17: queue this separately from Routing. Clayton must approve the follow-up merge.

- Measure the Puck bridge from submission through first text and first speech. O: one turn took 31.05 seconds to first text. Give a short, useful spoken answer before longer work. Keep Parakeet and Kokoro.
- Verify that Cue releases microphone tracks and another app can take over. Warn only when capture actually fails. O: the 682 ms toast had no confirmed source. Do not add a warning for it.
- Restore the visible Cancel, level meter, timer and Stop from `3c4e2b4`. Remove the bubble, dots and hidden cancel from `63de2f3`.

## Trial guard

Before starting the helper, use `--prior` to create one signed worker and confirm it has finished asking via `--history`. It must be visible in Work but absent from decisions. After `--start`, finish `--collect` before creating another fixture. The creation lock protects against unknown results.

Finish creating fixtures before starting discussions. Their signatures bind to that worker list. As soon as proof no longer needs them, stop the isolated helper and run `--archive` on the same build for signed Puck discussions, workers and Spaces. Keep the exports. Never choose cleanup targets by title.

Routing: `scripts/update-live-cue.sh FULL_SHA --init` initializes an empty signed list. `--trial` runs the owner-only `engine-trial` service. Start clean before `--create` (standalone), `--space` (private Space), `--start` (one fixed request to that Space), `--collect` (verify Space creation result and first sender) and `--dialog`. Run sequentially. Restart the isolated service to reload creation records. `--history` exports independently and `--archive` retires the fixtures. Use only the clean `origin/stage-2-routing` tip. State lives under `~/.local/state/cue-engine/FULL_SHA`. No daily service. The signed record binds the CLI response to the account and build. The shared SQLite gate permits a burst of 120 writes and drains at two per second. Overflow pauses writes across restarts. Stop and investigate, never clear the pause to continue.

O: `--space` placement on `d00b6b5` did not establish a Space sender. On `feb6fc3`, the private Space's completed `create_thread` result matched the worker and the first sender was that Space. Cue showed both real questions and attributed the Space ask correctly. Archived the Space and three workers. No answers sent.

O: on `feb6fc3`, Amp throttled a history page 19 seconds after the background reading started. I: polling the whole Puck conversation every three seconds can exhaust the per-thread allowance. Discovery also checks multiple workers in parallel every 30 or 60 seconds visible and five minutes hidden. The model gap never covered early checks.

O, Dec 17 UTC: `2088c46` recovered automatically from a live page throttle at 15:45:43 by 15:47:28 and a live CLI throttle at 15:47:43 by 15:49:28. Four decisions, four records. The standalone and Space answers matched journal IDs and exact words once each, zero matches in other workers and the Space. A duplicate returned 409. The dialog linked to the correct worker. The opening question followed by an explanation fell back to the shorter status. Retest wording, hidden discovery and interruption on the final build. Replaying saved exports cannot pass discovery.

O, Dec 17: first live trial started seven minutes in. The CLI did not return a worker on `8e40132`. On `853d816`, `ClaytonFarr/cue` worked. A real README choice appeared once. Explicit Send with routing off delivered “Lead with the Mac install. Keep sample data as the second option.” once. Independent export matched journal ID and destination, and included a draft in reply. Amp throttled full history reads. Cue recovered without resend. Archived the worker. The reading paraphrased the question. This rough run cannot pass Engine.

- Before any live attempt, repin the committed restricted launcher (`scripts/update-live-cue.sh` and `scripts/account-helper.mjs`) to the exact candidate with isolated state. Enforce a code allowlist backed by verifiable creation records: this build created the standalone worker, or this build created the Space and that Space started the worker. Membership, a title or a listed ID alone never qualifies. Only trial-created Puck readings and discussions qualify, with their existing separation on restart.
- For Engine's first rough attempt only, the builder may retain the existing tighter limits in `server/trial.ts` after offline negative controls prove the boundary. Reject wrong builds, unrelated or unproven IDs, membership without creation, unknown methods and read-only writes before transport, including after restart. Pair denials with allowed disposable controls. If safety is unproven or the hour will pass without a live attempt, post **NEEDS YOU** with the blocker. No bypass.
- For every subsequent attempt and final acceptance, replace worker and send quotas and per-attempt files. The builder sets and records a generous runaway ceiling and pauses the pass on spikes. Keep the allowlist, method checks and explicit read-only mode. Update configuration writers and `scripts/test-{trial,trial-launch,m5-readonly}.ts`. Repeat the controls and prove ordinary sustained use and spike pause across overlapping helpers. Record fresh live proof on the exact final build with the replacement guard. The rough attempt cannot pass Engine.

### Realistic project discovery - open

O, `9ff32d0`: four decisions matched four source turns. Both answers matched one ID and the exact words only in the intended history. After interruption the receipt and reply appeared automatically. With the page closed, the helper recovered from a throttle and found both new questions. The installed helper still enabled routing on that build. Repeat with routing off on both helpers. The signed-out Studio preflight needs a simulated CLI login for the spare-port status check; the installed job must remain signed out.

Compare independent Amp waits with Cue for both standalone and Space-created disposable workers doing real decision tasks in a real project. Exercise each visible and hidden without seeding asks. Check one record per decision, provisional text, ranking, stable opened wording and a distinct next question. Empty samples cannot pass.

With routing off, use explicit Send. Match one message ID and exact words in the asking worker's history and none in the other histories. Verify automatic receipt and reply across restart. Reject stale and duplicate sends. Interrupt between dispatch and receipt. Simulate missing evidence separately: no resend on uncertainty, hold dependent corrections, require approval after Not Sent.

### Routing and device checks

Use real typed and dictated asks for [routing](m8.md). Compare speech with the transcript and independent delivery evidence. Silence and interrupted partial speech cannot submit. Injected text is simulation. O: `c358960` had microphone permission for one signature only. Recheck the isolated app's permissions. Use only approved devices, including BlackHole where applicable.

## Unresolved review questions

- Shared-worker F: [Routing](m8.md) needs an actual collaborator on a qualifying build-created worker. O: the earlier search found no suitable fixture. Read access alone cannot prove participation. No authority to invite anyone or enable multiplayer. D: [Amp Multiplayer](https://ampcode.com/docs/collaborate/multiplayer) on a private thread opens the workspace, including files, secrets and portals.
- Daily update exposure: `server/deploy.ts` tracks `origin/main` and can apply updates automatically. Before asking for each merge approval, state whether that merge could update the daily install and how to protect it. Merge approval alone does not authorize daily migration.
- Human proof: batch required sign-ins, prompts, microphone and speaker checks in one sitting per stage. Waiting for human proof does not permit advancing to the next stage. A simulation cannot close that gap.

## Other open findings

### M8 local clarification rules

Open, nonblocking on frozen `c358960`. With a stub that always answers, the local checks refuse “Everyone.”, “Release to everyone.” and “Stop the import and report.” even when those are named options. A worker question containing `wait`, `maybe` or `ignore` can also prevent classification. Conversely, “Sure, whichever”, “Your call”, “Go ahead”, “Not that one”, “Skip them. Hmm, no.” and “Do the first one” reach the model. These are simulated limits, not observed wrong deliveries. Reassess clear choices and ambiguous replies together on fresh cases before changing the rules.

### M8 worker comprehension

Watch for a worker interpreting verbatim “Find out from the team…” as delegation rather than answering the question. Inspect the worker reply separately from proof of delivery. Don't silently rewrite the message.

### M7 - two asks in one input

O (synthetic): “Annual Pricing or Buyer Research?” leaves the page and Talk header unchanged. The Dec 9 behavior selected the first newly named ask. Keep the refusal until a check can distinguish a request to move from a comparison without guessing the intended target.

### M7 - suggested replies inside a report

O (synthetic): The block extractor stops at the first line containing `<suggested-replies>`, even inside a code example. This can hide that example and later blocks. Distinguish literal examples from the actual suggestions boundary without joining fragments or exposing suggestions as evidence.

### Tier 3 plugin generation

**Keep Puck.** O: [connected generation](model-jobs.md#connected-plugin-trial---dec-15) returned text. The CLI initializer lacked an inference handler. Reopen when Amp supports a host callable from Cue without an agent session, or confirms the workspace and client type, enables both parties and grants `amp.inference:run`. Verify changed inputs, tool isolation, observable writes and billing on that route.

Keep Puck readings until J1 through J3 pass.

### Earlier findings

M1 review (Dec 15): Opus confirmed the [launch isolation and failed-reading fixes](m1.md) on `fdc75f6`. Four nonblocking findings remain:

- Reduce repeated history reads and trial exports. Rate limits disrupted two catch-ups and one answer check.
- Investigate why the reading omitted the explicit Dec 16 banner deadline from `dueAt`.
- Distinguish an answer-check failure from failed discovery on Home after a successful reading.
- Keep the composer and What's in Play control from covering a lower Home row.

Additional checks outside the M1 notice loop, identical failures on `f2e4386` and `3d15fc1` (O, Dec 15):

- `pnpm check:theme` reports three color matches in `ui/lib/live-puck.ts` at 159, 213 and 219. The separate Cue theme contrast audit passes.
- The offline Node suites report 28 of 31 passing. Two natural voice tests fail and the thread-state harness cannot bundle `./sample-data.ts`. No tests or speech code changed for M1.

Open, nonblocking findings from [M0 independent review](m0-baseline.md) on `32dfda9` (O, Dec 15, 2026):

- **Guard coverage.** `scripts/test-trial.ts` still passed when the reviewer separately removed the socket send check (cap and permitted message types), default denial of unknown Amp calls, page route allowlist or runner-chat refusal. Exercise each through its caller. The tested off-list destination guard still blocked sends.
- **Refusal UI.** A 403 inside an ask route shows “Sign In to Continue” even when the owner session remains valid. Distinguish policy refusal from lost authentication.
- **Origin.** The Space worker appeared as Personal without a “started from” line. Verify the starter and last answer time survive scoped reads alongside the waiting flag.
- **Settlement.** The answered ask still said work was stopped until the person answered, even after Received and the worker's reply. Check settlement separately from delivery.

## P1: Correction after Not Sent

**Fixed and independently reviewed offline on `a013986`.** Opus observed automatic release in a simulation on `df41f99` (Dec 15). The worker may receive a correction without the original context. Not Sent is a judgment from repeated absence, not proof that Amp cannot deliver later. Cue now holds the correction across restart until the person chooses Send Correction Anyway or Don’t Send. Received still releases the correction automatically.

Sanitized offline reproducer for the old behavior on `df41f99` using the fixture in `scripts/test-cue-direction.ts` and a mocked `Date` clock:

1. Set the worker transport to `drop`. Send “Check tax.” and settle. Switch to `ok`. Send “Check VAT.” on the same ask to the same worker with `corrects` set to the first direction ID. Settle.
2. Run `directions.check()` at 5:00 and 9:59.999. Restart the fixture at 9:59.999 and check again. The correction stays reserved and held. One attempt, no Uncertain notice.
3. At 10:00 check once, then five more times without advancing time. One Uncertain notice, one attempt. Check at 11:59.999. The correction is still held.
4. At 12:00 check and settle. The second complete absence changes the original to `cancelled` (Not Sent). Cue sends the correction without further approval or a new notice. The correction becomes Received. Worker history contains only “Check VAT.” Two attempts with distinct IDs, no replay of the original.
