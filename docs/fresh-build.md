# Cue fresh build

## Integration decision - Dec 16

Clayton authorized the combination of M6 `334641c`, M7 `fda3c1c` and M8 `38ac281` with the confirmed quote fallback on `cue-next` only, after independent review of the combined tree. This supersedes the G merge hold. G remains failed on [Clayton's checklist](fresh-build-backlog.md). The last authorized offline attempt (`3fe64b1`, excluded) got 6/9 typed and 3/9 spoken-style decisions correct with zero wrong sends. Each needed 5/9. Do not tune or retry.

The quote fallback is distinct from switching to Puck after a provider fails. Keep separate Tier 3 work out of this merge. No live sends, new trials, change to `main`, daily migration, packaging or release. The [worker stop rule](../AGENTS.md#working-method) applies inside the existing milestone limits. No budget resets.

**Offline review of `66c9978`.** On `30f8627` plus the three approved tips, 435/435 automated checks passed, including 15 rollback checks against `43d533d`, `f2e4386` and `c358960`. The independent reviewer passed the code and tests. Both runs passed 13 dialog, four evidence and three quote groups in Chromium. The build, type check and map passed with existing CLI inventory warnings. O: simulated providers and transports only. No live acceptance for M6, M7 or M8. The Blue meeting and synthetic dictation captures belong to `3375ef2`, not this combination.

**Known direction stop.** The unchanged `scripts/cue-ui/check-direction.mjs` stops at line 37. A compound draft about tax and launch copy gets “Which choice should I send: Yes or No?” with `directions: []` and no send. Independent review reproduced the stop on `38ac281`. In a disposable copy, changing only that draft to “No, keep checkout at $249 for now.” passed 40/40 on `66c9978`. That checks delivery and recovery, not first-pass accuracy. The original test remains unchanged.

### Reproduce the 435 offline checks

Use a clean, full checkout of `66c9978` at the repository root, outside `.amp`. O: Linux orb, Node 26.13.1, pnpm 9.15.9, dependencies from `bash .agents/setup` including working `better-sqlite3`. The test environment needs no login. Run in Bash with fresh rollback directories:

```bash
set -eo pipefail
d=.amp/in/orb-backup
mkdir -p "$d"
for rev in 43d533d f2e4386 c358960; do
  mkdir "$d/$rev"
  git archive "$rev" server | tar -x -C "$d/$rev"
done
home=$(mktemp -d "$PWD/$d/empty.XXXXXX")
offline=()
for f in scripts/test-*.ts; do
  if [[ $f != scripts/test-cli-parity.ts ]]; then offline+=("$f"); fi
done
env -i PATH="$PATH" HOME="$home" M8_ROLLBACK=1 node --import tsx --test \
  --test-concurrency=2 "${offline[@]}" scripts/test-{thread-state,dictation}.mjs
```

O: root replay matched all 435 saved test names, no skips. The 36 TypeScript files include the local preview and 15 opt-in rollback checks. The two JavaScript files add 16 checks. Running inside `.amp` instead failed three Vite preview checks (432/435). CLI parity changes a real account and is excluded. External preview, browser speech, Python, Mac, Chromium journeys (including the direction failure above), type, build and map checks are separate. This is not a count of all tests or live proof.

**Open:** [realistic project discovery](fresh-build-backlog.md#realistic-project-discovery---open) from revision 3. Clayton deferred live routing and F separately from the failed G check. None counts as passed.

## Earlier decisions

Revision 5 governs over the original Dec 15 plan and [target architecture](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built). `cue-next` started at `origin/main` (`f2e4386`). [M0](m0-baseline.md), [M1](m1.md) and [M2](m2.md) passed independent review. [M3](m3.md) closed with partial first use. Tier 1 remains open. Preserve compatibility with `main`, separate profiles and rollback.

On Dec 15 (Mountain time), Clayton gave approval via Puck to start Tier 2 with [M8 agent routing](advisory-routing.md) while speaker interruption remained open. He reaffirmed that decision on Dec 16. Only the order changed. No acceptance check was waived.

Keep the familiar ask, proposed action and one box for typing or speech. Show progress and report the outcome. Clarify ambiguous messages before acting. Verify account, ownership, current ask and one destination, including on owned threads with collaborators. No Suggest Action button. [M4](m4.md) and [M5](m5.md) supply attribution and Open in Amp checks, not agent routing acceptance. See the [holds](fresh-build-backlog.md#studio-and-routing-holds---dec-16).

Tier 3 runs in parallel. Explain [provider sign-in](tier3-signin.md) and [explicit fallback](tier3-setup.md) without API keys or silent billing changes. The isolated sign-in trials ended. Do not repeat them. Stop at Tier 4 for Clayton's decision before merging to `main`, packaging or migrating daily use.

## M8 decisions - Dec 16

- Use one typed or spoken box and the full approved discussion for the current ask. Answer, Discuss or Ask Worker. Ask one short question if unsure.
- Clayton via Puck: “When Cue is unsure, it may quote his earlier words, name the worker, and send only that quote after he confirms.” This is the sole exception to sending only the current words. Never send the confirmation. Do not require confirmation on clear routes or count a clarification as a correct first route.
- Revision 7: selecting the model authorizes this ask's full history, including after a switch. No separate prompt or silent fallback. Keep optional revocation. Live sends remain paused. See [M8](m8.md) for the offline checks.
- Clayton via Puck: “If the model doesn't clearly beat the current version, go with the alternative: show the confirmed quote and recipient more often. Record the decision either way, then move on.” No comparison score was available. Use the [bounded quote fallback](m8.md#more-quote-offers) and leave first-pass G failed and deferred.

## Spec and acceptance checks

| Line | Decided behavior | Check |
| --- | --- | --- |
| N1 | Helper checks Amp on every screen at Check Work Every (new install 30 seconds), every five minutes out of view | Time visible checks on two screens and hidden checks with no page |
| N2 | Any owned thread waiting on you raises its own words immediately, marked provisional regardless of origin. Today's Puck reading clarifies in place until opened, discussed or answered. Focus alone does not freeze it. | Delay reading, compare original words and ask identity, focus then open and compare late revisions |
| R | Urgent for blocked, stopped or due within three days. Otherwise Needs You. Priority within band, then longest wait | Compare hand orders including day three, just beyond, ties and priority across bands |
| A | Answer verbatim to the asking thread only. Remove Send to More Work | Compare ID and exact words in history, reject second destination and check absent control |
| C | Check automatically for Received, Not Sent or Uncertain. Never resend without approval. Notify once when action matters. Remove Check Again and Mark Not Sent | Interrupt delivery, count messages and notices and inspect controls |
| F | Show the next reply with its ask across restart | Compare reply and ask identity before and after restart |
| 2a | Child and Space asks have one destination | Verify relay, waiting recipient, shared flag, silence and parent attribution before routing; compare both histories |
| 2b | Dialog asks and Space posts | Confirm a dialog answer and distinguish posts for others from those naming or waiting on you |
| 2c | One Puck conversation per ask and custom character | Switch asks and back, check context separation and character |
| 2d | Evidence blocks and screen actions | Match quoted words to source and reject moves outside the current turn or screen index |
| 3 | Router, direct agent sign-in, tool-free model jobs | Test answer vs command vs discussion, account isolation and refusal of tool use separately |
| 4 | Merge, Mac package and daily upgrade require owner decision | Check install and record continuity on a copy before release |

## Exit checks written before implementation

| Check | Line and proof | Control |
| --- | --- | --- |
| M0.1 | N1 baseline, live: small orb, clean trial profile, pushed SHA via `scripts/update-live-cue.sh`, authenticated portal check OK | Compare deployed HEAD, exclude old state, require both document and iframe 200 and reject missing owner |
| M0.2 | N2/A/C/F baseline, live: standalone Cue test worker asks and waits. Discover without seeding. Send once. Show Received then its reply. Independent CLI history has exactly one user message with Cue's ID and exact text | Verify origin, no prior answer, reject wrong ID, altered words and duplicate including same answer under another ID |
| M0.3 | Same live journey for a worker started by the disposable Space | Require actual Space parent, separate answer, check neither answer crossed threads |
| M0.4 | A, live: refuse a send outside the trial list | Use a valid excluded disposable ID, compare with allowed success. Test denied reads and sends before transport with fakes |
| M1 (8 h) | N1/N2/R live: stored before opening within six minutes without page, provisional before reading completes, updated in place, stable once opened, second question after answer gets a new ask. Urgent above priority Needs You | Check timestamps, distinguish old ID and changed question, hand-ranked fixtures and unchanged main checks |
| M2 (8 h) | A/C/F live: automatic receipt and one CLI match normally and after stopping between send and receipt. Reply survives restart. Three controls absent | Simulate lost send: no notice before ten minutes, one Uncertain notice, no resend. Unrelated answer proceeds, dependent correction waits with notice |
| M3 (8 h, one elapsed day) | [Revised Dec 15](m3.md): three real waiting snapshots and Clayton’s first use in place of the rest. Log misses with cause, false and stale asks, count by origin. Device: Studio trial finds hidden-window ask | Observation: 501 and no Cue message in sampled histories. Compare daily files and processes. First use: separate Cue Next, approval before sending a correction after Not Sent |

M2 proved the loop on restricted workers. M3 adds [approval after Not Sent](fresh-build-backlog.md#p1-correction-after-not-sent) before Clayton tries a separate local Cue Next. Installation and first use do not approve distribution or merge. M0 to M3 run in order. Findings-only lane P after M0, Tier 3 spikes after M2. See [later exit checks](m3.md#later-exit-checks) for the Lane P fallbacks.

## Original permission boundary - historical

These Dec 15 allowances do not authorize a new session. The test Space was archived. A replacement requires approval. Carry forward prior usage across build and review. One fresh Astra 6.3 builder and one independent Opus 5.5 reviewer per milestone, small orbs.

- Orb access token via secret only. Existing Cue calls on a new trial profile. M0 to M2 enforce a read and send allowlist in code. M3 alone permits one real read-only day.
- Create and archive up to 12 low-cost workers titled `Cue test` and one throwaway Space per milestone. At most 40 live sends per milestone, only to build-created threads. Trial-created Puck chats and `Cue (background)` readings only, archive each reading. No other Puck messages in M0.
- Push `cue-next` or milestone branches from it (M0 only `cue-next`). No real sends or edits, daily install or profile changes, main pushes or merges, deletion of anything not created by the build, Satellite, larger orb, API key or Claude sign-in.
- Studio only, one task at a time, isolated builds, `pnpm test:mac-install` and throwaway instances. Unlocked visuals, calls and prompts. Fixed trial name for one roughly 15-minute sitting at M0 start: notifications, microphone, Keychain if needed, runner Screen Recording and Accessibility if needed. M0 does not wait. Speech models 2.8 GB and up to three temporary router candidates removed after spike. ChatGPT sign-in only at Tier 3 spike.

## Change rules

Track active hours, no dollar caps. M0 planned 4 h, plan change at 6 h (1.5 times budget for each milestone). Test assumptions live first, then record a reversible default and undo, then spike and take fallback. After two failed fixes per check or 45 minutes without evidence, record failed assumption, two alternatives, chosen approach and comparison with last passing commit. Two more failures on second approach require fallback or plan change.

| Spike | Limit | Fallback |
| --- | --- | --- |
| Orb login and live copy; waiting flag | 1 h each | Studio sign-in; existing Puck reading respectively |
| Studio readiness at M0 | 30 min | Chrome in orb, Mac Not Verified until M3 device check |
| History limits at M2 | 2 h | Main's looks at 5 and 20 seconds |
| Relationships, dialog receipt, Space posts | 4 h each | Main's started-from line and direct answer; open dialog in Amp; link Space without ask |
| Router, direct sign-in, no-tool jobs | 4 h each | Explicit Answer, Discuss, Ask Worker; Puck; current Puck reading |

Save sanitized live proof and mark each check Passed, Failed or Not Verified on one candidate SHA. Independent review gets spec, diff and proof without builder verdict, reruns and reads Amp independently. Only exit failures, wrong send, lost data or privacy leaks block. Record others in backlog. Recheck affected checks and controls after fixes. All must pass before advancing. Update matching docs, routes and capability map with evidence. After CLI upgrades the architecture requires full smoke; never run unrestricted smoke against trial data.

Only the coordinating Space relays through Puck: milestone pass, Tier 1 decision after M3, plan change (including fallback changing Tier 1), permission gap, real wrong send or data loss (stop immediately), or setup (secure entry, sitting, locked screen as last check). Keep private identifiers, credentials and account details out of the repo.
