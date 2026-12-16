# Tier 3 - local agent setup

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

Checks committed at `70cf4d1`, `396301c` and `0cfb20d` before their respective changes. Three initial failures, four additional contract failures and a generic error on mid-turn login loss preceded the corresponding fixes. Linux orb, Node 26.13.1 (repo pins 24), 15 active builder minutes to first evidence record. No rethink threshold reached. Independent candidate review requested. No live activity, installs, integration or profile migration.

| Check | Fixture result | Live result |
| --- | --- | --- |
| P1 | Passed. Chromium at 810 and 390 CSS pixels, 2x. Real Settings, dialog and selection controller, fake owner and provider boundaries. Opening made zero changes. No key input. Narrow panel fit without horizontal scrolling. | Not Verified |
| P2 | Passed. Two signed synthetic identities, distinct stable IDs, no raw client IDs or grant fields in choices. Reordering retained the target. Removed rows and numeric requests failed. Disconnect cancellation made no change. Confirmation left the selection blocked, local grant removed and remote status unconfirmed on failure. | Not Verified |
| P3 | Passed. Explicit login check and selection. Missing, signed-out, key, cloud and unknown states had no Use Claude Code control. Changed login stopped before SDK startup. Changed SDK identity stopped before prompt release. Explicit reselection permitted one synthetic prompt. | Not Verified |
| P4 | Passed. A simulated plan failure produced one direct call and zero Amp/Puck turns. Choosing Puck made no turn. Only a fresh submission used it. Changing accounts rejected late proposals and replies. Selection did not alter the separate Puck reading path. | Not Verified |
| CLI retries | Passed for child settings only. Actual Claude HTTP counts for 529 and 500 Not Verified. The orb refused enabling loopback inside an isolated network namespace. No CLI request attempted. | Not Verified |

The recording in the build thread shows the synthetic journey: open Preferences, sign in with ChatGPT, add a second account, select the first, check Claude Code, select it and choose Use Puck on Amp. It contains no real sign-in. A separate local HTTP fixture exercised the owner and origin gate. No app path sends an ask through the selection yet.

Reproduce with `pnpm exec tsx --test scripts/test-{model-accounts,model-setup,claude-agent,chatgpt,advisory,model-discussion,puck-ask}.ts` (49 checks). Three additional Codex tests covered the request gate, early events and catalog selection. The pinned Codex executable was absent, so the executable suite was not run here. The orb used existing pnpm cache paths for `jose` and `zod` through a temporary tsconfig. Svelte check: zero errors or warnings. Map: 100 rows, 67 calls. CLI version and command inventory drift warnings remain unrelated.

O: inspection of the installed SDK's Linux CLI 2.1.332 showed the retry limit accepts zero, timeout retries have a separate limit, and model substitution, access, refusal and nonstreaming fallbacks have separate guards. The fake CLI checks all seven child settings. This does not establish the behavior of another installation, upstream retries or charges. Revocation is separate from inference. The no-automatic-retry brief applies here even on disconnect. One failed request leaves remote access uncertain. The local grant stays removed.

**Next:** independent recheck, then the isolated retry count check where permitted. Keep the live gate closed. Future authorized app proof must cover the actual owner, sign-in, selection, login loss, a fresh explicit fallback, readings and billing separately. Do not repeat the closed provider trials.
