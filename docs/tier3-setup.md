# Tier 3 - local agent setup

**Current behavior:** see [sign-in and selection](tier3-signin.md) and [explicit Puck fallback](puck-fallback.md). The setup and reading trials below predate the saved-choice rule. Their Puck startup checks do not establish what a returning profile selects today.

## Original setup checks

Lane P, Dec 16, 2026. Base `43d533d` on `cue-next`. Fresh build decision revision 5 supersedes the earlier onboarding hold for setup in Preferences. First independent slice: existing local Preferences, account controller and explicit Puck selection. No new installer or first-run flow. Four active hours including one reserved for independent review. Start 04:56 UTC. After two failed fixes or 45 minutes without evidence, compare the last pass, record the failed assumption and choose between two alternatives. Change approach or escalate at six active hours or two more failures. Exclude waiting.

| Check before implementation | Positive proof | Negative control |
| --- | --- | --- |
| P1 Setup | Render Settings > Preferences with synthetic owner, Puck default, costs and login ownership visible before action. Check wide and narrow layouts. | No browser login, CLI probe or model call on open. No key entry. Do not claim setup changes today's ask handling or readings. |
| P2 Codex | Simulate sign-in, add a second account, select the first, disconnect, distinguish local removal from remote acknowledgement. | Missing bundled executable blocks login, resume and turns, not disconnect. Refuse unknown or unsaved accounts, cross-owner access and failed authorization. One revocation request even after transport failure. |
| P3 Claude Code | Explicitly check installed login, identify it, choose it and run one synthetic turn. | Missing, signed out, key, cloud, unknown or changed identity cannot release a prompt. Change the login between check and selection, before a turn and during SDK startup. No silent recovery onto another account. |
| P4 Fallback | Choose Puck after failure and submit a fresh synthetic turn. Count destination calls. | Failure or disconnect never replays or switches. Block stale turns and owner changes. Restart on Puck, never auto-resume. |

Use the existing offline model suites, signed synthetic fixtures, fake CLI and a browser fixture. No live checks or new permissions. Keep [prior trials and limits](tier3-signin.md) separate. No schema change. To roll back, return to `43d533d` with the helper stopped. Keep each profile in place.

Independent plan review added these controls before the second slice. Show sanitized signed account labels only in local Preferences. Reorder and remove ChatGPT rows before acting. Reject missing IDs, positional selection and stale disconnect. Compare a lapsed discussion with Preferences and count Amp/Puck calls on plan errors. Require no SDK start on a changed Claude login and child-only retry and model fallback controls. Check 529 and 500 locally only if network isolation is available without additional permissions. Distinguish configuration from observed request counts. Explain linked billing and separate Puck readings before selection.

**Dependencies.** Setup uses the reviewed local owner gate, per-owner ChatGPT store, pinned Codex path and installed Claude Code checks. No Tier 1 or 2 branch needed. App actions require verified current asks and delivery (Tier 1), safe typed and spoken intent routing (M8), per-ask context and character (M6), and a Puck adapter at the same turn boundary. M8 and M6 ambiguity failures remain blockers. Tool-free readings need separate refusal and billing proof. Keep existing readings. Do not reopen Amp access research. Live setup, attribution of charges, fallback and delivery remain unverified.

## Candidate `13f8ebf` - offline only

Checks committed at `70cf4d1`, `396301c` and `0cfb20d` before their respective changes. Three initial failures, four additional contract failures and a generic error on mid-turn login loss preceded the corresponding fixes. Linux orb, Node 26.13.1 (repo pins 24), 15 active builder minutes to first evidence record. No rethink threshold reached. Independent Opus review passed the offline code and required restoring Clayton's open setup question. No live activity, installs, integration or profile migration.

| Check | Fixture result | Live result |
| --- | --- | --- |
| P1 | Passed. Chromium at 810 and 390 CSS pixels, 2x. Real Settings, dialog and selection controller, fake owner and provider boundaries. Opening made zero changes. No key input. Narrow panel fit without horizontal scrolling. | Not Verified |
| P2 | Passed. Two signed synthetic identities, distinct stable IDs, no raw client IDs or grant fields in choices. Reordering retained the target. Removed rows and numeric requests failed. Disconnect cancellation made no change. Confirmation left the selection blocked, local grant removed and remote status unconfirmed on failure. | Not Verified |
| P3 | Passed. Explicit login check and selection. Missing, signed-out, key, cloud and unknown states had no Use Claude Code control. Changed login stopped before SDK startup. Changed SDK identity stopped before prompt release. Explicit reselection permitted one synthetic prompt. | Not Verified |
| P4 | Passed. A simulated plan failure produced one direct call and zero Amp/Puck turns. Choosing Puck made no turn. Only a fresh submission used it. Changing accounts rejected late proposals and replies. Selection did not alter the separate Puck reading path. | Not Verified |
| CLI retries | Passed in independent review for bundled Linux CLI 2.1.332 against an isolated fake server. HTTP 529 and 500 each produced one request on one model. | Not Verified |

The recording in the build thread shows the synthetic journey: open Preferences, sign in with ChatGPT, add a second account, select the first, check Claude Code, select it and choose Use Puck on Amp. It contains no real sign-in. A separate local HTTP fixture exercised the owner and origin gate. This setup trial did not exercise the later ask integration.

Reproduce with `pnpm exec tsx --test scripts/test-{model-accounts,model-setup,claude-agent,chatgpt,advisory,model-discussion,puck-ask}.ts` (49 checks). Three additional Codex tests covered the request gate, early events and catalog selection. The pinned Codex executable was absent, so the executable suite was not run here. The orb used existing pnpm cache paths for `jose` and `zod` through a temporary tsconfig. Svelte check: zero errors or warnings. Map: 100 rows, 67 calls. CLI version and command inventory drift warnings remain unrelated.

**Independent review.** The reviewer reproduced 43 provider and discussion checks and all 16 Codex checks, plus the type and map checks. All 14 changes that deliberately broke a guard caused a test failure. The builder orb could not enable isolated loopback. The reviewer used a loopback-only network with no external DNS and dummy API-key authentication confined to the test harness. Without the child settings, the 90-second controls recorded 11 requests for 529 (model changed after three) and nine for 500 (model changed after one). This comparison covers only that CLI version and fake endpoint. It does not establish subscriber behavior, upstream retries or charges. Cue has no API-key route.

**Open for Clayton.** Should revocation be an exception to the no-automatic-retry rule? Cue currently removes the local grant and attempts revocation once. A transient failure leaves remote access uncertain and Cue cannot try again after deletion. The reviewer recommends restoring two bounded retries for cleanup only. Keep one attempt unless Clayton decides otherwise. Separately, disconnect removes the email with the grant. Numbered rows make repeat sign-in harder. The subject check still rejects another identity. Discuss a recognizable label without retaining personal details during the three-state setup review.

**Offline review closed.** Opus accepted the restored three-state setup question at `61b7db6`. It remains open for Clayton. No code changed after `13f8ebf`.

## Background reading isolation - offline, Dec 16

Lane P on setup tip `ebaa9be`, base `43d533d`. Initial checks `0a8462c` and `4f75629`. No product defect reproduced or product change made. One active builder hour budget. Independent review separate from the setup review above.

**Observed in simulation.** Six journeys passed: ChatGPT selected, active grant lost, disconnected, Claude Code selected, signed out in Claude Code, and Puck by default. Each used `localModels()` and `cueCatchUpNow()` together with the real producer, Puck asker, SQLite store and per-owner files. Each started a second Node process on the same profile, checked the Puck default, then explicitly recreated the synthetic scenario. The fixture does not test grant persistence. Claude Code owns its login. Cue has no Claude disconnect action.

- One flagged price question and one unflagged export report reached one Puck conversation. The question was visible and opened before the simulated send failed. The immediate poll backed off. The same ID, source and wording survived restart. The first automatic retry read both reports, updated the summary and kept the opened wording despite a different proposed question.
- New words about the export triggered a separate Puck answer check. The unrelated words left the price ask open. A repeat check sent nothing. Across all six journeys: 18 Puck send attempts including six refusals, zero direct model requests, no changes to the selected or blocked state during catch-up. Each conversation had an archive attempt. One refused archive remained on disk and succeeded before the next conversation started.
- Archiving the source work settled its ask without another send. The real Amp request and CLI builders requested virtual Puck conversations and `threads archive` with exactly the reading ID. The simulated process boundary saw only Amp searches and archives, no direct-provider process.
- All 13 temporary regressions failed at the expected checks. The original nine covered hidden extra ChatGPT and Claude calls, silent Puck selection after disconnect, wrong socket mode for either reading, missing archive, dropped archive backlog, skipped restart retry and overwritten question. Four more caught `smart` at thread creation, an archive command with `--unarchive`, ignored source archival and a hidden Codex process. The controls run against copies, never the working server.

**Independent recheck accepted at `a28e32a`.** Opus reproduced all six journeys, 13 controls and 57 related checks. All 14 independent offline cases passed, including missing Codex, in-flight selection changes, start and send failures, malformed replies and a crash before archive. The extended suite caught five additional variants from Opus: local execution, archiving the wrong thread, excluding archived work, launching Claude and sending a direct Anthropic request. Opus found no product defect.

Reproduce from the repository root with installed dependencies and a working `better-sqlite3` build. Linux orb, Node 26.13.1 (repo pins 24), experimental Node module mocks. The orb used the existing pnpm cache for `zod` and `jose`.

```sh
node --import tsx --test scripts/test-reading-isolation.ts
bash scripts/check-reading-controls.sh
node --import tsx --test scripts/test-{cue-producer,puck-ask,model-accounts}.ts
```

The related suites passed 57 checks. **Limits:** synthetic owner, history, provider sessions, Puck replies, socket, HTTP responses and child processes. Worker delivery disabled. Cue requests Puck. The request does not establish who Amp bills (I). Actual Amp handling, tool use, live sign-in, UI and Studio remain unverified. No new Amp calls or capabilities.

**Next:** keep the live gate closed. Future authorized app proof must cover the actual owner, sign-in, selection, login loss, a fresh explicit fallback, readings and billing separately. Do not repeat the closed provider trials.
