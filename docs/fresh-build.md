# Cue fresh build

## Clayton’s decisions

- Keep Cue’s familiar interface. Each ask has a proposed action and one open box. Submit by typing or speaking. Cue’s agent reads the message with the ask, shows it’s working, then answers the worker, discusses it with Clayton or asks the worker a follow-up. Cue reports what it did. If unclear, it asks Clayton to clarify before acting.
- No Suggest Action button. Answer, Discuss and Ask Worker are secondary overrides at most. Settle their place through Clayton’s use. For his own threads and account, routing does not require private visibility or zero collaborators. Keep account, ownership, current ask and destination checks.
- Explain sign-in during setup. Use the installer’s signed-in ChatGPT through Codex or Claude through their installed Claude Code, then Amp/Puck. No API-key route. Never silently switch billing.
- Clayton approved one isolated Studio trial with his ChatGPT sign-in, then Claude Code, with separate consent and trial disconnect. He accepts that Anthropic may block or rebill usage.
- Dec 16 exception: [park speaker interruption](t1.md#speaker-interruption-parked---dec-16) after the failed gate. Keep Tier 1 open and its branch separate. Start Tier 2 with M8 agent routing from reviewed `cue-next`. If M4–M7 must supply a prerequisite, name the exact dependency before changing the order.
- Build and verify through Tier 3, with provider work in parallel. Preserve the daily app, separate profiles and rollback. Stop at Tier 4 for Clayton’s release decision. No merge to main, packaging, shipping or daily migration.

Every milestone review checks the build against these decisions as well as the tests. No worker or coordinator may narrow, defer, swap or drop one. If a decision seems wrong or blocked, post **NEEDS YOU** in the Space with the reason and continue everything else.

## Build status

Decided Dec 15, 2026. Cue fresh build plan revision 5 governs over earlier choices in the [target architecture](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built) at `e6c6ab2` and historical spikes. `cue-next` started at `origin/main` (`f2e4386`), never `cue-integrated`. [M0 passed independent review](m0-baseline.md) on `32dfda9`. [M1 passed](m1.md) on `fdc75f6`. [M2 passed](m2.md) on `df41f99`. [M3 review closed](m3.md) without a blocker. First use was partial. [Tier 1](t1.md) proved visible and hidden waits and worker delivery independently. Call interruption remains open. Keep saved records readable by main.

## Spec and acceptance checks

| Line | Decided behavior | Check |
| --- | --- | --- |
| N1 | Helper checks Amp on every screen at Check Work Every (new install 30 seconds), every five minutes out of view | Time visible checks on two screens and hidden checks with no page |
| N2 | Any owned thread waiting on you raises its own words immediately, marked provisional regardless of origin. Today's Puck reading clarifies in place until opened, discussed or answered. Focus alone does not freeze it. | Delay reading, compare original words and ask identity, focus then open and compare late revisions |
| R | Urgent for blocked, stopped or due within three days. Otherwise Needs You. Priority within band, then longest wait | Compare hand orders including day three, just beyond, ties and priority across bands |
| A | Answer verbatim to the asking thread only. Remove Send to More Work | Compare ID and exact words in history, reject second destination and check absent control |
| C | Check automatically for Received, Not Sent or Uncertain. Never resend without approval. Notify once when action matters. Remove Check Again and Mark Not Sent | Interrupt delivery, count messages and notices and inspect controls |
| F | Show the next reply with its ask across restart | Compare reply and ask identity before and after restart |
| 2e | Start Tier 2 with M8 agent routing | [Typed and spoken journeys](m3.md#m8-agent-routing), including owned work with collaborators. Independently match every delivery. |
| 2a | Child and Space asks have one destination | Verify relay, waiting recipient, shared flag, silence and parent attribution before routing; compare both histories |
| 2b | Dialog asks and Space posts | Confirm a dialog answer and distinguish posts for others from those naming or waiting on you |
| 2c | One Puck conversation per ask and custom character | Switch asks and back, check context separation and character |
| 2d | Evidence blocks and screen actions | Match quoted words to source and reject moves outside the current turn or screen index |
| 3 | Setup, account selection, agent actions and readings | Prove the chosen account and Amp/Puck fallback end to end. Test isolation and refusal of tool use separately. |
| 4 | Present one release report and stop | No merge to main, packaging, shipping or daily migration without Clayton’s release decision |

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

Continue through [Tier 2 and Tier 3](m3.md#later-exit-checks) under the Dec 16 exception above. Commit Lane P checks before each milestone. Complete M8, M4, M5, M6 and M7 in order. Report Tier 2 proof and continue. Installation and first use do not approve release.

## Tier 3 and parallel provider work

The model builder owns provider and routing records on `cue-next-models`. Prove setup, account selection, agent actions, Amp/Puck fallback and readings end to end. Claude Code owns its login. Explain that Anthropic may block or rebill usage. Keep the [Amp access findings and reopening conditions](fresh-build-backlog.md#tier-3-plugin-generation). Do not repeat closed research. Earlier router scores and the standalone trial are baselines only.

## Permission boundary

Dec 15 approval, only owner can change. One fresh Astra 6.3 builder and one fresh independent Opus 5.5 review per milestone, small orbs. Share these limits including review:

- Use the existing Amp secret, account reads, isolated profiles and committed trial launcher. Enforce disposable destinations in code. These trial limits do not restrict product routing on owned threads. Never automate sends to or edits of real work.
- Share up to 12 low-cost workers titled `Cue test` and 40 live sends per milestone across build and review. Use only approved disposable targets and trial-created Puck conversations. Archive disposable work including each background reading. The approved test Space was archived. A replacement requires approval.
- Push `cue-next` or milestone branches from it. Preserve daily profiles and rollback. No unrelated deletions, new credentials, larger orbs or Satellites without approval.
- Studio only, one task at a time, isolated copies, speech models, approved BlackHole and scoped recordings. The approved isolated sign-in trial takes priority while Clayton is present. Never record sign-in. No additional virtual devices without approval.

## Change rules

Set an active-hour budget and commit checks with negative controls before implementation for every milestone. Test live early and record UI journeys. After two failed fixes or 45 minutes without new evidence, record the failed assumption, two alternatives, the choice and a comparison with the last passing version. If the second approach fails twice or active work reaches 1.5× budget, change the approach within Clayton’s decisions or escalate the conflict. Continue independent work.

The following spike limits and fallbacks are historical. They cannot replace a revision 5 requirement.

| Spike | Limit | Fallback |
| --- | --- | --- |
| Orb login and live copy; waiting flag | 1 h each | Studio sign-in; existing Puck reading respectively |
| Studio readiness at M0 | 30 min | Chrome in orb, Mac Not Verified until M3 device check |
| History limits at M2 | 2 h | Main's looks at 5 and 20 seconds |
| Relationships, dialog receipt, Space posts | 4 h each | Main's started-from line and direct answer; open dialog in Amp; link Space without ask |
| Router, direct sign-in, no-tool jobs | 4 h each | Explicit Answer, Discuss, Ask Worker; Puck; current Puck reading |

Save sanitized evidence on one candidate SHA. Separate live, simulated and unverified results. Mark each check Passed, Failed or Not Verified. The independent Opus reviewer gets the full decision list, spec, diff and proof without builder verdict. Compare every decision with the build alongside the tests, rerun checks and read Amp independently. Fix failures and have the same reviewer recheck affected paths and controls before advancing. Update matching docs, routes and capability map. After CLI upgrades the architecture requires full smoke; never run unrestricted smoke against trial data.

Only the coordinating Space relays through Puck: milestone and tier proof, plan changes, outside permissions, real wrong sends or data loss (stop immediately), and required setup. Keep private identifiers, credentials and account details out of the repo. Merge reviewed work into `cue-next`, remove finished milestone branches and archive finished threads. Keep `main`, `cue-next`, the active milestone branch and `cue-next-models` while needed.
