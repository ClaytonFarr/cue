# Independent review - December 14, 2026

**Use an isolated copy for evaluation. Keep the daily app and profile separate.** The default Mac trial lists work. The full helper can take two successive decisions offline. Neither result proves the full planned app on a real account. See [acceptance](rewrite-coverage.md) for the current product and Mac evidence.

## The private example does not block other work

The [rule review](rewrite-plan.md#rule-review---december-14) reconciles the decisions from architecture r106, build notes r14 and the revision 26 plan. The decision record “How the engine confirms an answer arrived” and the earlier implementation (`f2e4386`, `server/coordinator-service.ts:202-205`) identify a message by destination and ID. The earlier code checked the user role. It did not require a named author on every message. The later discovery and receipt filters (`dce00a1`, `ca424f7`) conflated separate questions:

- Is someone waiting? Show linked work without assigning it. A matching private flag can support a provisional decision without authorizing a model read.
- Did Cue's answer arrive? Check the previously claimed socket ID, destination, exact words and complete history. Reject conflicting evidence. An ID returned by the CLI after submission lacks the same independent proof.
- Who answered outside Cue? Require positive author evidence. Neither a receipt nor a worker report proves completion or authorizes another send.

O: Amp can omit the sender. I: the exact timestamp match across live feeds and the full signed-in decision loop still need proof. Do not replay the old send or require a new private thread to continue unrelated tests. A live write requires separate authority. Keep group sending off until the six child and Space checks and audience verification pass. Automatic routing and direct providers remain disabled pending qualification. Phone and always-on operation are deferred by design.

## What the offline probes caught

| Candidate | Observed with synthetic data | Current check |
| --- | --- | --- |
| `587a236`, `f5eb217` | Missing sender data hid the next decision. Standalone questions improved first. Linked work could still show an all-clear. | `test-cue-integrated.ts` checks provisional asks and inspection. See acceptance for the later Home and Open in Work visual checks. |
| `88166a1` | A changed answer under the same ID stayed unconfirmed but exposed a new decision and allowed a second send. A different author, relay or automation did not. | Conflicting echoes must keep the original decision open, the report separate and the worker log at one write after restart. |
| `4db5461` | A schedule or event without the automation flag could earn a receipt. Contradictory dialog events could close an ask. A queue sighting could disappear before the next check. | `test-cue-integrated.ts` rejects automated echoes. `test-cue-producer.ts` checks malformed snapshots, revised questions and valid closure. `test-cue-transport.ts` checks socket and CLI IDs across idle close and journal restart. |
| `88166a1` | A record-only upgrade approval could leave a mixed profile. | Run the real baseline writers and readers below. `test-cue-rollback.ts` separately exercises approved migrations, interruptions and refusal to restore over later effects. |

O: On `848f163` with the review fixtures, all 68 checks below passed. With no sender on either prompt or answer, both the plain echo and one with extra mode metadata gave two receipts for two distinct answers. The first report stayed linked after restart. The initial flag caused no model read. Inspection made only three simulated reads when signed in and none when signed out. The baseline check preserved every profile file byte for byte with neither approval or either approval alone. This tests refusal and reopening, not a downgrade after migration.

## Existing Mac profile: explicit upgrade only

**Not a trial command or a release authorization.** The normal installer follows `origin/main`, starts jobs and opens the app. Use only after the rewrite ships there, on a separately authorized copy with its own home, instance, port and runner. `mac:trial` still starts fresh. Never set `CUE_UPGRADE_RECORD` or `CUE_UPGRADE_JOURNAL` globally. The installer rejects inherited approvals.

1. Quit Cue and stop all writers, including dev helpers. Keep a private offline copy of the whole profile, including drafts and discussions. Separately, in a new private directory outside the installation, copy just `state/cue-record-v1.json`, `state/cue-record-v1.sqlite` and the entire `state/cue-directions/` directory. Do not substitute the top-level coordinator journal, omit sidecars to force a pass, or create a missing companion. A partial pair requires separate review.
2. At snapshot time run `pnpm exec tsx scripts/cue-restore.ts digest "$SNAPSHOT"` using the absolute directory path. Retain that SHA256 independently. Review the `generation` in the saved `cue-record-v1.json` and `cue-directions/coordinator-operations-v1.json`, respectively. Never recompute an approval from a suspect copy.
3. Only if approving **both** generations and that exact snapshot, from the matching release checkout run `pnpm mac:install --upgrade-profile "$SNAPSHOT" "$SHA256" "$RECORD_GENERATION" "$JOURNAL_GENERATION"` with the intended instance settings. No flag is needed for fresh or already-current paired data. Unresolved operations block migration. Keep the backup after success.

The installer holds the app ownership lock across the final job checks and publication. It rechecks the original bytes under SQLite locks, requires `lsof` to see only the installer on the databases and lifecycle file, and retires old builds from automatic fallback. **Stop legacy writers and keep them stopped.** An idle SQLite connection can hold no lock, and `lsof` cannot prevent another process from opening a file later. The upgrade starts neither the runner (including folder migration) nor the launchd helper until publication succeeds.

The two replacements are **not** one atomic transaction. A leftover `state/.cue-upgrade` blocks installation, app helper startup, launcher selection and direct helper startup in this version. On upgrade failure the installer attempts to stop this instance's jobs, checking twice for jobs that appeared during shutdown. If it cannot verify shutdown, check launchd immediately. Keep all copies offline, including staging. Do not launch last-good, delete the marker, replay a send or copy old data over later work. Follow the [rollback preflight](rewrite-coverage.md#verification-and-rollback) on separate offline copies and reconcile by ID. A record format change alone can block rollback. A pass restores nothing and does not authorize a restore. Never restore `chatgpt.sqlite`.

O (Linux, synthetic): `review-cue-profile.ts` migrated the pinned baseline decision and preserved the journal generation. The old journal reader and rollback preflight both refused the upgraded pair. `test-cue-rollback.ts` covers four scopes, changed bytes after approval, active locks, missing companions, pending operations and reopening without approvals. A separate process holding an idle SQLite connection blocked replacement. After a simulated failure between replacements, the launcher and direct helper both refused startup. `test-cue-installer.ts` uses simulated tools for service failure, app build, open and stability timeout, plus successful and routine controls. Simulated launchd lists included a late job and another instance. I: packaged Mac installation, Swift startup, macOS `lsof`, ownership locking, launchd shutdown and actual upgrade-copy parity still need separate verification.

## Repeat in a fresh checkout

Use Bash and the repository's Node and pnpm versions. The profile check extracts three source files from the pinned Git commit into a disposable directory. If the clone is shallow and lacks that commit, fetch the full history first (`git fetch --unshallow origin main`). No saved account, live work, private bundle or screenshots are needed.

```sh
bash .agents/setup
pnpm exec tsx scripts/review-cue-profile.ts
pnpm exec tsx --test --test-concurrency=2 scripts/test-{cue-integrated,cue-transport,cue-rollback,cue-installer,coordinator-journal,cue-worker}.ts
```

To regenerate the two build products, use separate empty destinations. The builder deletes its output directory before writing.

```sh
mkdir -p .amp/in/orb-backup
out=$(mktemp -d "$PWD/.amp/in/orb-backup/rebuild-XXXXXX")
CUE_BUILD_OUT="$out/normal" pnpm build
CUE_BUILD_OUT="$out/inspection" pnpm build --read-only
```

For a visual recheck, use the disposable helper setup in `scripts/test-cue-integrated.ts` with `CUE_UI_DIR` set to the corresponding built `ui/` directory instead of the test placeholder. Use its `linked` fixture for Home and its signed-in inspection fixture for the read-only list. Keep the fake CLI, isolated environment and network interception in `scripts/fixtures/cue-amp.ts`. Compare Home at 1060 and 390 px: the linked wait must remain visible without a personal decision. Only the normal app offers Open in Work.

For subsequent reviews, retain the candidate revision, changed expectations, reproducible fixtures and observed limits in the repository. Keep profiles, raw logs, private references, generated builds and dependency trees out of Git.
