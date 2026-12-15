# Cue fresh build

Decided Dec 15, 2026. Cue fresh build plan revision 3 and [target architecture](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built) at `e6c6ab2`. `cue-next` started at `origin/main` (`f2e4386`), never `cue-integrated`. [M0 passed independent review](m0-baseline.md) on `32dfda9`. [M1 passed](m1.md) on `fdc75f6`. [M2 passed](m2.md) on `df41f99`. [M3 review closed](m3.md) without a blocker. First use was partial. [Tier 1 closeout](t1.md) must prove the loop independently, including setup, call parity and the fallback controls. Keep saved records readable by main.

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

After Tier 1 proof, continue through [Tier 2 and Tier 3](m3.md#later-exit-checks) without a feedback gate. Do not rerun closed spikes. Stop at Tier 4 for one release decision on main, packaging and migration. Installation and first use do not approve release.

## Tier 3 decisions after revision 3

Decided Dec 15. The authorized `cue-next-models` branch runs alongside Tier 1. Keep the explicit controls and integrate the advisory UI after Tier 1 merges. These decisions supersede earlier spike fallbacks, not their measurements. Do not rerun the spikes.

- Register Cue as an Amp OAuth client for tool-free inference and test `amp.ai.generate`. Use the working route after checking tool refusal and isolation. Fall back to Puck readings.
- Use the [router with the fewest wrong routes](router-studio.md). GLiNER2.5-Decide and GLiClass tied at zero wrong proposals. GLiNER had more exact results (13/32 vs 4/32), so use it, measure accuracy, ask when unsure and keep Answer, Discuss and Ask Worker visible.
- Build direct ChatGPT and Claude agent clients. Keep Puck until signed in. Arrange one sign-in session when both clients are ready.

## Permission boundary

Dec 15 approval, only owner can change. One fresh Astra 6.3 builder and one fresh independent Opus 5.5 review per milestone, small orbs. Share these limits including review:

- Orb access token via secret only. Existing Cue calls on a new trial profile. M0 to M2 enforce a read and send allowlist in code. M3 alone permits one real read-only day.
- Create and archive up to 12 low-cost workers titled `Cue test` and one throwaway Space per milestone. At most 40 live sends per milestone, only to build-created threads. Trial-created Puck chats and `Cue (background)` readings only, archive each reading. No other Puck messages in M0.
- Push `cue-next` or milestone branches from it (M0 only `cue-next`). No real sends or edits, daily install or profile changes, main pushes or merges, deletion of anything not created by the build, Satellite, larger orb, API key or Claude sign-in.
- Studio only, one task at a time, isolated builds, speech models, scoped recordings and throwaway instances. Studio owns the approved BlackHole installation through Homebrew. No new credentials, Spaces or account sampling in Tier 1. Keep daily profiles and rollback intact.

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

Only the coordinating Space relays through Puck: milestone pass with proof, Tier 1 proof, plan change, permission gap, real wrong send or data loss (stop immediately), or required setup as the last blocker. Keep private identifiers, credentials and account details out of the repo. Integrate approved milestones into `cue-next`, remove milestone branches and archive finished trials.
