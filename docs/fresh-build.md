# Cue fresh build

## Five passes - decided

Engine starts from the final reviewed `cue-rule-reset` revision pinned in the Space plan. `cue-next` at `1b1f53c` is its ancestor, not the starting checkout. These journeys replace the milestone sequence. Prior trials describe their named builds only. See [Working method](../AGENTS.md#working-method) for review and merge authority. This rules revision starts no trials.

1. Engine. Start with clean onboarding and no imports. Prove [discovery and delivery](fresh-build-backlog.md#realistic-project-discovery---open) using explicit Send for current words only, with routing off. Apply the three [Lane P defaults](lane-p.md) to attribution, dialogs and posts. Exercise isolated Studio clean install, update and rollback. Compare daily files and processes before and after. Restore matching knowledge, journal, profile and discussions together and check for replay.
2. Routing. Introduce agent routing and the [confirmed quote exception in the same box](m8.md). Prove [ownership](advisory-routing.md) and [separate discussions and character](m6.md) on real asks. Show progress and the actual outcome. Keep the [broader quote fallback](m8.md#more-quote-offers) when intent is unclear.
3. Evidence and actions. Verify [source words, screen targets and turn identity](m7.md) together.
4. Connect model subscriptions. Explain [ChatGPT through Codex and Claude through Claude Code](tier3-signin.md) in setup, including potential Anthropic blocking or rebilling. Verify account selection, actions, lost login, [explicit Puck fallback](puck-fallback.md) and [separate readings](tier3-setup.md). No API keys or silent billing changes.
5. Voice onboarding. Download models only at setup. Compare [calls and dictation](voice-input-design.md) with isolated `main` using the same speech. Verify interruption on speakers, no self-replies, and spoken answers on two asks with real choices. Require visible feedback and a trusted completed turn. No selection from partial speech or voice-only selector. Keep named navigation and manual Home. Spoken next and Home belong to Focus.

After CLI upgrades run the full smoke checks outside trial data. Never run unrestricted smoke against trial data.

## Earlier offline evidence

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
| 2b | Dialog asks and Space posts | Open the waiting dialog in Amp. Open the Space without a post ask. Native answers need durable confirmation and post asks need verified recipients |
| 2c | One Puck conversation per ask and custom character | Switch asks and back, check context separation and character |
| 2d | Evidence blocks and screen actions | Match quoted words to source and reject moves outside the current turn or screen index |
| 3 | Router, direct agent sign-in, tool-free model jobs | Test answer vs command vs discussion, account isolation and refusal of tool use separately |
| 4 | Merge, Mac package and daily upgrade require owner decision | Check install and record continuity on a copy before release |
