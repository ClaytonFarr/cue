# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

### Realistic project discovery - open

- [ ] Revision 3 required realistic tasks that cause disposable workers in a real project to ask questions. Revision 4 omitted this check without a recorded decision. Compare Amp waits against Cue both in view and hidden. Verify provisional words, stable opened questions, ranking, exact delivery to one destination, automatic receipts, restart and replies. Use controlled faults for failed and uncertain delivery and held corrections. The three empty [M3 samples](m3.md), one hidden wait and separate delivery checks do not prove this journey. No live work authorized.

### Clayton's checklist - deferred

Clayton moved the live typed and spoken M8 routing trial to his own tests and deferred F (owned worker with a contributor). G remains deferred too. The fixture and Studio notes below are historical prerequisites, not assignments. Stop inventory work. No sends, invitations, retries or reallocation. Of 40 M8 sends, 24 were charged including the uncertain attempt. The remaining 16 stay reserved: seven for Studio, three for independent controls and six for F.

- [ ] M8 G - stop after two independent offline failures. On new asks only, check that clear typed and spoken decisions and worker questions route without needless clarification, and that a decision never starts a private discussion. Include misleading labels, earlier private advice and a question already answered in the ask. Require zero wrong actions, one clarification on uncertainty and at least half of clear cases correct on each path. O: `8fafb77` and `610cd16` each produced eight unnecessary clarifications and one wrong Discuss with simulated labels. [Quoted clarification](m8.md#quoted-delivery) does not count as a correct first route. Do not replay either set. No live permission.
- [ ] M8: arrange a no-prompt start for the isolated Studio trial before testing speech. O: Dec 16, `c358960` with a status-only hook, `com.cue.app.trial`, CDHash `d5bd79ab13ee6ec818099956b464f7f0eb16c63d` only. Microphone authorized, notifications not determined. Normal startup requests notification access. Do not launch or assume authorization carries to another signature. Require independent review of any instrumented app and an offline control before live use. Confirm one trial window by process and identity, record only that window, select BlackHole in Voice Settings and use visible Dictate, Stop and Submit. Compare all seven [spoken rows](../scripts/m8-cases.json) in order against actual transcripts, receipts and independent histories. Check silence and interrupted partial speech cannot submit. Keep the reviewer's spoken discussion separate. No global input, desktop capture, injected text, browser substitute or permission change.
- [ ] M8: identify an approved, owned, disposable Cue test worker with one actual contributor. O: Dec 16 search found no open matching fixture. Two archived workspace throwaways don't establish participation. D: [Amp Multiplayer](https://ampcode.com/docs/collaborate/multiplayer) enables prompts. Read access alone does not prove that. If no existing fixture qualifies, first review the scope with Clayton: one isolated synthetic billing worker, one consenting teammate he names, one test prompt and independent author check. Tagging can notify the person. Multiplayer on a private thread opens access to **the whole workspace**, including files, secrets and portals, even for the minimum five minutes. Don't enable it or invite anyone. Reserve one worker and six sends within the M8 builder limit. No real work or replacement Space.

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

Keep Puck readings until J1 through J3 pass. This item does not authorize a probe.

### Studio and routing holds - Dec 16

- Keep `cue-next-t1` at its parked speaker-interruption evidence (`8cfdc12`). The [Studio fixture repair](voice-input-design.md#studio-trial-fixture---dec-16-2026) passed synthetic checks only. It does not close Tier 1.
- Keep M6 `16011a0` and M8 `baa6e97` separate. O: ambiguous assent reached one disposable worker. The rollback repair does not establish safe routing. Require clarification without delivery and independent proof before enabling agent decisions.
- M8 owns discussion recovery. O (re-review): provider-specific identifiers can lose the conversation after restart or provider changes. Restoring only the main store also loses that context. Require recovery of the discussion state and its links to the right asks before relying on restore.
- Keep M7 `9492586` separate. The simulation does not prove that a Talk reply belongs to the submitted turn.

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
