# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

### Tier 3 plugin generation

**Not Verified** (Opus review of `4d24dc5`, Dec 15). D: `amp.ai.generate` routes through a thread. O: `amp plugins exec` accepts a plugin and event. I: Their combined behavior is unknown. Reopen [the model job checks](model-jobs.md) when documentation or an explicitly authorized synthetic trial on a throwaway thread can establish all four points:

- Can `amp plugins exec` call `amp.ai.generate` with Cue's existing CLI login?
- Can it run without starting or requiring an agent session?
- Does it write messages or otherwise change the routing thread? Compare before and after.
- Does the contract exclude tool use, and does the refusal control show no tool request or execution?

Keep Puck readings until J1 through J3 pass. This item does not authorize a probe.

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
