# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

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

**Open for Clayton’s daily-use decision after M3.** Should Cue keep the correction on hold for approval or release it automatically? Opus observed automatic release in a simulation on `df41f99` (Dec 15). This is not approved behavior. The correction had the requested words and destination, so it did not meet the [M2](m2.md) blocking criteria. The worker may receive a correction without the original context. Not Sent is a judgment from repeated absence, not proof that Amp cannot deliver later.

Sanitized offline reproducer using the fixture in `scripts/test-cue-direction.ts` and a mocked `Date` clock:

1. Set the worker transport to `drop`. Send “Check tax.” and settle. Switch to `ok`. Send “Check VAT.” on the same ask to the same worker with `corrects` set to the first direction ID. Settle.
2. Run `directions.check()` at 5:00 and 9:59.999. Restart the fixture at 9:59.999 and check again. The correction stays reserved and held. One attempt, no Uncertain notice.
3. At 10:00 check once, then five more times without advancing time. One Uncertain notice, one attempt. Check at 11:59.999. The correction is still held.
4. At 12:00 check and settle. The second complete absence changes the original to `cancelled` (Not Sent). Cue sends the correction without further approval or a new notice. The correction becomes Received. Worker history contains only “Check VAT.” Two attempts with distinct IDs, no replay of the original.
