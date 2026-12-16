# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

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
