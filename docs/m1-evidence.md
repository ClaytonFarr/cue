# M1 incident and review evidence

The independent Opus 5.5 review passed M1 checks 1, 3, 4 and 5 on `3d15fc134f968f116b73c9aa3f073aa3a3a7af46` and failed check 2. A recheck passed isolation and check 2 on `fdc75f6be2f2a3d9979da29de8b0a22daee6bcf5`. Neither run found a wrong send or lost data. The review itself caused one isolation incident, described below.

Sources (O, Dec 15, 2026, UTC): read-only snapshots of the trial's Cue record, the trial's direction journal and send counter, `amp threads export` reads of the allowlisted workers made outside Cue, browser captures, and offline test output. This file holds no thread, message, user or portal identifiers. The disposable fixtures are named by their question.

## Incident: 28 seconds without trial restrictions

From 03:23:06 to 03:23:34 UTC the reviewer started the candidate on the real account without trial restrictions (O). The reviewer had run the `f2e4386` updater, `scripts/update-live-cue.sh origin/cue-next --trial`. That updater checked out the requested ref but did not pass `--trial` to the helper, so `CUE_TRIAL_DIR` was unset.

- **Reads.** The helper made its normal unrestricted first check. It read account-wide thread metadata and the last replies of five disposable "Cue test" threads, one of which was outside the allowlist (O). It did not log each request, so the full read scope is unknown (I). Afterwards the reviewer's investigation listed the titles of the 15 most recent threads on the account (O).
- **Writes.** The helper saved five local asks in a new profile in the review orb (O).
- **No observed send or Puck reading.** The reviewer reported no new thread after 03:22 during the incident and no change to the trial send counter (O). The unrestricted helper ran outside that counter, so it cannot rule out other activity (I).
- **Response.** The reviewer stopped the service and moved the profile to quarantine in the review orb. It remains the only copy. Neither the replay nor this evidence handoff accessed it.
- **Fix.** On `fdc75f6` the updater accepts only the `cue-next` tip with `--trial`, the helper refuses a credentialed launch without the flag, and the server refuses `--trial` without a trial directory (O, read in the diff).

## Review of `3d15fc1`

| Check | Result | Evidence (O) |
| --- | --- | --- |
| 1 Hidden discovery | Passed | The page closed at 03:29:25. The label worker started its second wait at 03:30:09.255, and Cue saved the new ask at 03:34:40.645, 271.4 s later. The next page opened at 03:40:06, and nothing requested a catch-up in between. |
| 2 Provisional, then fixed wording | **Failed** | On a fresh profile, four indirectly worded asks showed Provisional before the reading ended, with no seeding. Opening the cover ask locked only that ask, and the reading reworded the other three under the same IDs. The failure came on the first profile: the first reading failed with Amp's `rate-limit-exceeded`, and after the next successful reading three asks stayed Provisional with their fallback wording. |
| 3 Repeat asks | Passed | Cue sent "Serif." once. The worker's history had exactly one matching message, and its ID matched the journal's Received entry. It had no author field. The first ask resolved with its original question, and the worker's next question became a new ask. Repeated 30-second checks added nothing (revision 13). |
| 4 Ranking | Passed | With "Cue first" set, the blocked personal banner ask showed under Urgent, above the cover ask from the priority project, which led Needs You. A separate hand-ranked control passes on the candidate and fails on `f2e4386`. |
| 5 Main checks unchanged | Passed | No `main` check file changed. On the candidate, all 168 `main` offline tests pass, plus 8 new ones (176 of 176). The six browser suites give 275 identical PASS lines on both commits. Type check, Cue theme contrast, map and build pass. The 3 `check:theme` failures and 3 Node failures are identical on `f2e4386`, so they are inherited. |

**Cause of the check 2 failure (O, code and offline replay).** After a failed reading, `cueProduce` marked the flagged replies as read. The flag pass then skipped existing asks, and the next reading treated those replies as already read.

**Not run:** unrestricted CLI parity, `pnpm smoke --full`, the real account workload, and Mac and device checks.

## Recheck of `fdc75f6`

- **Isolation (offline).** `scripts/test-trial-launch.ts` and `scripts/test-trial.ts` pass with no account credential in the environment. With the `3d15fc1` updater, helper and trial code, the launch control fails: the launch reaches `getUserInfo` and an unscoped `listThreads`.
- **The unchanged `f2e4386` updater makes no request against the fixed helper.** This holds both with `origin/cue-next --trial` and with `origin/cue-next` alone. A valid launch through the fixed updater requests identity, then only the configured worker.
- **Isolation (live).** The trial started from a clean worktree, using only the fixed updater with the full SHA and `--trial`. The helper and server both ran with `--trial` and `CUE_TRIAL_DIR`, on a fresh profile, the same allowlist and the same send counter.
- **Check 2 (live).** From 04:04:52.8 to 04:04:53.4, four flagged asks appeared, all provisional. At 04:04:55.6 the cover ask was opened, and only that ask was locked. When the reading finished at 04:05:07.5:
  - "Name the label size" became "Label size: small or large?"
  - "Please select oil or wax for finishing" became "Finish: oil or wax?"
  - "Should we print small or large banners?" became "Banner size: small or large?", blocking banner printing.

  All three kept their IDs. The opened cover ask kept "Please pick a cover color". No ask stayed provisional, and the producer recorded no failure.
- **Check 2 after a failed reading (offline only).** A failed reading cannot be caused live on demand. The failed-reading control and the new retry case in `scripts/test-notice.ts` both pass on `fdc75f6` and fail with the `3d15fc1` producer.

## Offline controls

The builder reproduced the dropped flag and the skipped retry before fixing them. `c9f687e` added the failing launch and two-ask backoff checks, `92413a9` required trial configuration before authentication, and `fdc75f6` delayed the cursor write until the batch succeeded. The [builder's live observations](m1.md#observations-for-independent-review) predate both fixes.

The [review controls](../scripts/m1-evidence/) also include the builder's direct server check. With the fixed server, bypassing the helper and supplying `--trial` without a trial directory fails before the first request. Both old-updater cases must fail for the missing flag, make zero requests and leave the unrestricted profile absent. A valid launch proves the fake transport can detect requests. It stops at the first list, so this replay tests startup only.

Run from the repository root on Linux with dependencies installed and `f2e4386` in local Git history. Do not run the old updater directly. The replay uses a temporary home, a local Git remote, fake credentials and stand-ins for the build, service manager and Amp transport.

```sh
mkdir -p .amp/in/orb-backup
env -i PATH="$PATH" HOME="$PWD/.amp/in/orb-backup" node --import tsx --test scripts/m1-evidence/*.ts scripts/test-notice.ts scripts/test-trial-launch.ts scripts/test-trial.ts
```

The builder ran all 13 checks on `55608d4` with the evidence files added. For the historical comparisons below, run the three review files by absolute path from the target checkout with dependencies installed. Use only the ranking file on `f2e4386`.

| Control | `55608d4` | `fdc75f6` | `3d15fc1` | `f2e4386` |
| --- | --- | --- | --- | --- |
| `m1-review-failed-reading.ts`: one failed reading, then a successful one, revises the provisional ask | Pass | Pass | Fail (1 reading, not 2) | n/a |
| `m1-review-rank.ts`: hand-ranked Urgent and Needs You order, the three-day boundary and 1 ms beyond it, stops, returned parked asks | Pass | Pass | Pass | Fail |
| `m1-review-main-updater-replay.ts`: unchanged `f2e4386` updater against the target helper | Pass | Pass | Fail (identity, then unscoped `listThreads`) | n/a |

## Nonblocking findings for the backlog

- **Extra reads hit Amp's rate limit.** Each check re-reads every flagged reply even inside the reading cooldown, and in a trial it also exports each worker. Two catch-ups and one answer check failed with `rate-limit-exceeded`.
- **The reading drops a stated deadline.** The banner reply says the order is due December 16, 2026, but no reading saved a due date (inherited Puck reading).
- **Home showed "Couldn't check your work for anything new"** after a successful reading, when only the answer check had failed. The cause was not traced.
- **`main`'s updater still drops `--trial`.** `cue-next` refuses this now. `main` stays unchanged until release.

## Review usage

The reviewer reused three build fixtures and added one worker. Six sends covered one setup, four background readings (one failed on the rate limit) and one answer. The builder used four workers and 14 sends. Together they used 5 of 12 workers and 20 of 40 sends. All five disposable workers and all background readings were archived at closeout.
