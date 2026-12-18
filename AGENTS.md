# Cue

Guidance for agents working in this repository. Start with the [README](README.md) and [docs](docs/README.md).

Cue is parked: no active development. Don't start new build passes, trials or live updates without Clayton's decision.

## Docs

- `docs/` holds the decisions, what Amp exposes and how the client calls it. When a decision changes or a finding is confirmed, update the matching doc in the same change. Mark decided, leaning and open items as such.
- Mark claims about Amp as D (documented), O (observed), or I (inferred or untested).
- Keep the [capability map](docs/capability-map.md) and [Amp routes](docs/amp-routes.md) current in the same commit whenever a change affects what Cue can do, what Amp exposes, or which Amp calls Cue makes: the map's rows and counts, and the routes doc's Calls Cue makes table (each call marked SDK, API, CLI or Unpublished). `pnpm check:map` fails when they drift from the code. Mark a row verified only with proof, as the map's "How to read it" defines; name private Amp threads, artifacts and portals in words, never as links, because others cannot open them.
- Cue uses calls Amp has not published. Say so openly; the routes doc lists them.
- Never commit secrets, such as Amp access tokens (`sgamp_…`) or API keys.

## Working method

- Use one builder and one work branch for the [five passes](docs/fresh-build.md). Base Engine on the exact `cue-rule-reset` SHA pinned in the Cue Space's fresh build plan once independent review passes. Attempt the live end-to-end journey within the first active hour of each pass. Engine's clock starts when the builder starts, including setup and guard work. If unsafe or unable to attempt it in time, post **NEEDS YOU** naming the blocker. Never bypass the [trial guard](docs/fresh-build-backlog.md#trial-guard).
- Before an open-ended fix or tuning, name the baseline, measurable target, agreed fallback and a limit of 1 to 2 active hours including prior attempts. At the limit or the same failure twice, whichever comes first, take the fallback or post **NEEDS YOU** with results and options. No silent extensions.
- Review the decisions covered by the pass's journey and reject contradictions with any decision. Until proof passes, only fix this pass or take the agreed fallback. Independent review must block without recorded live proof on the exact final build. Fetch and rebase before pushing. If the build changes, renew proof and review. Disclose [automatic update exposure](docs/fresh-build-backlog.md#unresolved-review-questions) before asking Clayton for specific approval to push or merge each reviewed pass to `main`. The [scheduled changelog](docs/changelog.md) exception covers only its own entry.

## Running and testing

- In an Amp orb, `bash .agents/setup` then `amp orb services ensure` starts the fake-data preview. It reads no account credentials and runs no agent. `pnpm test:preview` tests it.
- To hand someone a preview to review, every thread does the same:
  1. Confirm the checkout matches the candidate under review, then run `bash .agents/setup` and `amp orb services ensure`. After you change server code, run `amp orb service restart client-preview`. Don't start a one-off service or portal for it.
  2. Run `scripts/check-portal.sh` and require `OK`. It checks for HTTP 200 through Amp's public proxy with the owner's session and both `document` and `iframe` request headers. Check rendering and interaction separately in a browser.
  3. Share the exact URL `ensure` printed as a portal link, `[Preview](URL "amp-portal")`, and say it opens from the thread's Portal tab. Only the orb's owner (`$AMP_USER_ID`, the person who owns the thread) can open it, signed in to Amp.
- For a build pass Clayton has started, use only the committed restricted trial launcher on the exact candidate with isolated state and build-created targets. Check the [launcher gap](docs/fresh-build-backlog.md#trial-guard) first. On `main`, `scripts/update-live-cue.sh` updates live Cue. Never use the daily service for trials.
- `pnpm dev` runs the client against your own Amp account on `127.0.0.1:4318`. Never expose its port: it acts with your Amp token.
- The Mac app runs the helper only while it is open (`docs/intent-and-direction.md`, Lifecycle). Test app and helper changes with throwaway copies (`CUE_INSTANCE`, `pnpm test:mac-install`), never by quitting or replacing the copy someone uses every day.
- On a Mac, don't search, scan or watch from `/` or `~`, and stay out of `~/Library/CloudStorage` and other cloud-synced folders: macOS then asks the user for access. Search known places instead: the repo and its worktrees, `~/.cue*` (live checkout, builds, state, logs), the voice venv (`voice/.venv`), `~/.cache/uv` and the speech models in `~/.cache/huggingface/hub`.
- `shaper/` is unfinished work set aside: the app doesn't import or build it. Don't wire it back in without a decision.
- After merge remove only your own disposable worktrees with `git worktree remove`. Never use `--force` over uncommitted changes. Preserve trial evidence and active Studio worktrees until Mac work ends, then follow Clayton's Mac cleanup rules.
