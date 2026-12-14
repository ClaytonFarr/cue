# Resume the Cue rewrite

Use **`cue-integrated`**. The installer follows `main` and does not include the rewrite. The goal is a personal coordinator: find decisions that actually need the owner, let the owner inspect and discuss evidence, deliver the chosen words once, and bring back what happened. A worker report is neither proof of delivery nor a completion verdict.

## Rebuild without an account

Use a normal Linux checkout with full Git history, outside `.amp`, `.git`, `server` and `voice` directories. Vite refuses to serve files under those paths even in a nested clone. Keep that protection. Use Bash, Node 24 (`.nvmrc`; also tested on 26.13.1), pnpm 9.15.9 and the Amp CLI for the help inventory. Installation needs registry access or a populated package cache. If SQLite needs compilation, install Python 3, make and a C++ toolchain. The browser checks use agent-browser (tested with 0.38.1) and its Chromium installation.

```sh
git clone --branch cue-integrated https://github.com/ClaytonFarr/cue.git cue
cd cue
git rev-parse HEAD
bash .agents/setup
pnpm exec tsx scripts/review-cue-profile.ts
pnpm build --read-only --thread T-00000000-0000-0000-0000-000000000001
node scripts/cue-ui/check-waits.mjs --thread
pnpm build --read-only
node scripts/cue-ui/check-waits.mjs --read-only
bash scripts/check-rewrite.sh
node scripts/cue-ui/check-waits.mjs
node scripts/cue-ui/check-suggestions.mjs
node scripts/cue-ui/check-screen.mjs
node scripts/cue-ui/check-direct.mjs
node scripts/cue-ui/check-dialog.mjs
git status --short
```

Setup installs the locked dependencies. The [profile check](rewrite-review.md) uses the original `f2e4386` readers and writers. Run inspection first because the check script replaces `dist` with the normal build. It checks types, routes and contrast, then runs the [offline suite](rewrite-coverage.md#offline-checks). An inventory warning means the installed CLI differs from the recorded help. Do not run the live smoke suite to clear it. An empty `git status` is expected. In an orb already on this branch, start at `git rev-parse HEAD` after checking the remote revision.

The browser scripts use disposable accounts, loopback helpers and synthetic Amp replies. They never need an owner login, microphone, provider key, service or portal. The wait check covers inspection, linked work and delivery after reload. The suggestion check replaces provider selection in the test process only. It checks source numbers after rearrangement, restoration, narrow layout, discard and Save, and writes captures under `.amp/in/artifacts/jobs-*`. The real catalog stays empty. For a separate interactive sample, use `amp orb services ensure` after setup. It uses fabricated data, not this helper fixture.

`check-screen.mjs` uses a long saved report, a generated tone, a synthetic transcript and intercepted speech frames. It checks Home → Show Me without marking a visit, a delayed drawer response during dictation, hidden versus visible targets, keyboard focus, manual scroll restoration, duplicate rejection and correction. In full and minimized Talk it compares the highlighted quote with the playback request and clears a queued selection before the next quiet window. This does not test physical speech or automatic voice routing. `check-suggestions.mjs` also seeds a Home history read and checks exact prefill, local cancellation and an unverified recipient review.

`check-direct.mjs` exercises a disposable tools-off provider through the normal app. Require two partial frames, one committed answer, the exact visible passage, restored attribution without a repeat move and an editable Home proposal. The proposal must leave the destination blank. Review and Edit must produce one review request and no confirmation. `check-screen.mjs` also compares a simulated direct explanation with the passage visible at playback. `check-dialog.mjs` exercises the original chat with synthetic and native button activation. Neither a trusted browser event nor a closed dialog proves who acted upstream.

In the dialog case, `check-screen.mjs` compares the title, separate question, choices and free-text option with the synthetic opening. It must omit the preamble. Replacing CSV with PDF under the same ID removes the match. Removing the live question before Talk prevents playback. Both original chat routes must hide cached buttons until fresh history arrives. `test-thread-state.mjs` covers duplicate IDs, conflicting closures and disconnects. The helper test checks that closure removes the speaking source before settlement.

For direct citations, `check-direct.mjs` must mark only the second cell of the second data row. `test-cue-transcript.ts` distinguishes 12 from 120 and rejects repeated words, even in the same paragraph or a media title. These checks prove location only. They cannot prove the explanation is correct.

## Where the decisions live

1. [Plan r26 and rule audit](rewrite-plan.md#rule-review---december-14) record the binding decisions, exceptions and reasons. [Clause audit](rewrite-coverage.md#clause-audit---r106-r14-and-r26) maps architecture r106 and build notes r14 to the implementation and open tests. No private artifact is required to interpret those gates.
2. [Acceptance](rewrite-coverage.md#review-and-recovery-checks) and [comparison with main](rewrite-parity.md) distinguish tested builds from open work. D means documented by Amp, O observed, I inferred or untested. [Routes](amp-routes.md) and [capability map](capability-map.md) separate public CLI calls from unpublished calls.
3. [Earlier experiments](archive/rewrite-experiments.md) explain rejected approaches. [Router evidence](router-qualification.md) includes the synthetic outcomes, a recount without weights and instructions for rebuilding the optional model environment. A previously scored set cannot qualify another model.
4. [Mac trial verification](mac-trial-verification.md) checks packaging from committed HEAD without signing in or opening Cue. Keep packaging evidence separate from native interaction and live account checks.

## Continue from the first unproven step

In `scripts/test-cue-integrated.ts`, follow the verified helper test through catch-up, discussion without sending, one answer, restart, receipt, report and a distinct follow-up. Use `scripts/fixtures/cue-amp.ts` for unexpected events. The all-zero-prefix thread above is synthetic. It does not need an owner login. For changes to delivery, repeat the full suite and review failure paths independently. Require one intercepted write after restart, not just the expected label. `test-cue-transport.ts` checks socket turnover against the real journal. `check-waits.mjs` also restarts the helper to check the warning on Home and in the decision.

- Start with the [remaining gates](rewrite-coverage.md#what-remains-by-implementation-state). Keep the normal app and helper as the integration target. Verify unresolved questions, corrections, account changes and interrupted work before expanding authority. A queued message is not a missing message. Read history for a claim; never repeat it to discover what happened.
- Private socket proof needs the claimed ID, destination and exact words without contrary evidence. External words and CLI history still need positive attribution. Keep uncertain sends blocked. The six family cases, private group dispatch and dialog proof have synthetic coverage only. Require verified responsibility, complete audience including Slack, post IDs and a request-specific answer codec before enabling related actions. Use the original dialog meanwhile.
- Explicit Puck discussion can use independent tools. It cannot enforce isolation, certify an answer or silently take over another job. Automatic routing failed qualification. The three optional assistance paths require a qualified text-only provider, consent and trusted identity. Do not infer permission from a listed subscription. Preserve the original evidence, draft and full transcript.
- On a supported Mac, `pnpm mac:trial` prepares a separate read-only app at the checked-out commit. See [trial prerequisites](../README.md#get-started) and [verification and rollback](rewrite-coverage.md#verification-and-rollback). Opening it uses the saved account. For isolated voice unit tests on Apple silicon, use `uv sync --project voice --frozen` then `voice/.venv/bin/python -m unittest discover -s voice -p 'test_*.py'`. Native audio, sleep, notifications and the full live loop need separate proof.

The offline baseline check requires `/usr/bin/lsof` on Linux. It exercises the [staged profile upgrade](rewrite-review.md#existing-mac-profile-explicit-upgrade-only) against a temporary pair. Never use the normal Mac installer to test an unreleased branch.

Keep the daily profile and trial data separate. Never downgrade an upgraded journal or restore provider credentials. If an effect might have occurred, preserve both stores and reconcile before switching writers. No live sends, paid inference, new credentials, microphone recording, account changes, daily replacement, merge to main or deployment follow from this handoff.

Git holds the reusable work. Local journals, authentication data, account captures, raw logs and superseded live experiments stay private. Do not import old patches or run an earlier trial to reconstruct them. Rebuild dependencies and app bundles from the lockfiles and scripts above. Keep this page, the acceptance record and the corresponding checks current with later changes.
