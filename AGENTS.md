# Cue

Guidance for agents working in this repository. Start with the [README](README.md) and [docs](docs/README.md).

## Docs

- `docs/` holds the decisions, what Amp exposes and how the client calls it. When a decision changes or a finding is confirmed, update the matching doc in the same change. Mark decided, leaning and open items as such.
- Mark claims about Amp as D (documented), O (observed), or I (inferred or untested).
- Keep the [capability map](docs/capability-map.md) and [Amp routes](docs/amp-routes.md) current in the same commit whenever a change affects what Cue can do, what Amp exposes, or which Amp calls Cue makes: the map's rows and counts, and the routes doc's Calls Cue makes table (each call marked SDK, API, CLI or Unpublished). `pnpm check:map` fails when they drift from the code. Mark a row verified only with proof, as the map's "How to read it" defines; name private Amp threads, artifacts and portals in words, never as links, because others cannot open them.
- Cue uses calls Amp has not published. Say so openly; the routes doc lists them.
- Never commit secrets, such as Amp access tokens (`sgamp_…`) or API keys.

## Working method

- For the rewrite, use the normal app and helper entry points. Check [acceptance](docs/rewrite-coverage.md) against the [plan](docs/rewrite-plan.md). Keep delivery in the account-scoped journal. Recover a claimed operation by reading evidence, never by replaying it. A worker report is not a receipt or a completion verdict.
- Before starting, define what success looks like: concrete criteria, and how each one will be checked.
- Build checks that fail when the work is wrong or incomplete: tests, evaluations or review loops. Keep iterating until they pass.
- Audit the work before reporting it. Nothing counts as done until it has been checked, and say what could not be verified and why.
- Run the checks yourself rather than leaving them to the person you work for.
- Other agents may push to `main` too: fetch and rebase before you push.

## Running and testing

- In an Amp orb, `bash .agents/setup` then `amp orb services ensure` starts the fake-data preview. It reads no account credentials and runs no agent. `pnpm test:preview` tests it.
- To hand someone a preview to review, every thread does the same:
  1. Pull `main`, then run `bash .agents/setup` and `amp orb services ensure`. After you change server code, run `amp orb service restart client-preview`. Don't start a one-off service or portal for it.
  2. Run `scripts/check-portal.sh` and require `OK`. It checks for HTTP 200 through Amp's public proxy with the owner's session and both `document` and `iframe` request headers. Check rendering and interaction separately in a browser.
  3. Share the exact URL `ensure` printed as a portal link, `[Preview](URL "amp-portal")`, and say it opens from the thread's Portal tab. Only the orb's owner (`$AMP_USER_ID`, the person who owns the thread) can open it, signed in to Amp.
- The orb's live Cue (service `account-portal`, the owner's real account) runs only committed code from its own checkout. Update it with `scripts/update-live-cue.sh`, never by restarting it from a working checkout.
- `pnpm dev` runs the client against your own Amp account on `127.0.0.1:4318`. Never expose its port: it acts with your Amp token.
- During normal use, the Mac app runs the helper while open. Installation starts jobs before opening the app. Test with throwaway copies (`CUE_INSTANCE`, `pnpm test:mac-install`), never by quitting or replacing the daily copy. Keep main and rewrite profiles separate: main cannot open the upgraded delivery journal. See [rollback checks](docs/rewrite-coverage.md#verification-and-rollback).
- On a Mac, don't search, scan or watch from `/` or `~`, and stay out of `~/Library/CloudStorage` and other cloud-synced folders: macOS then asks the user for access. Search known places instead: the repo and its worktrees, `~/.cue*` (live checkout, builds, state, logs), the voice venv (`voice/.venv`), `~/.cache/uv` and the speech models in `~/.cache/cue/speech` (main `f2e4386` uses `~/.cache/huggingface/hub`). Do not delete shared caches to test first use.
- `shaper/` is unfinished work set aside: the app doesn't import or build it. Don't wire it back in without a decision.
- When your work is merged, remove your own worktree with `git worktree remove` (never `--force` over uncommitted changes).
