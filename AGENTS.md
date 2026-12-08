# Cue

Guidance for agents working in this repository. Start with the [README](README.md) and [docs](docs/README.md).

## Docs

- `docs/` holds the decisions, what Amp exposes and how the client calls it. When a decision changes or a finding is confirmed, update the matching doc in the same change. Mark decided, leaning and open items as such.
- Mark claims about Amp as D (documented), O (observed), or I (inferred or untested).
- Keep `docs/capability-map.md` current whenever a change affects what is implemented or what Amp exposes, including its counts. `pnpm check:map` checks the counts, values, proof and the server's Amp calls against it. Mark a row verified only with linked proof, as its "How to read it" section defines. How to call Amp is in `docs/amp-routes.md`.
- Never commit secrets, such as Amp access tokens (`sgamp_…`) or API keys.

## Working method

- Before starting, define what success looks like: concrete criteria, and how each one will be checked.
- Build checks that fail when the work is wrong or incomplete: tests, evaluations or review loops. Keep iterating until they pass.
- Audit the work before reporting it. Nothing counts as done until it has been checked, and say what could not be verified and why.
- Run the checks yourself rather than leaving them to the person you work for.
- Other agents may push to `main` too: fetch and rebase before you push.

## Running and testing

- In an Amp orb, `bash .agents/setup` then `amp orb services ensure` starts the fake-data preview. It reads no account credentials and runs no agent. `pnpm test:preview` tests it.
- `pnpm dev` runs the client against your own Amp account on `127.0.0.1:4318`. Never expose its port: it acts with your Amp token.
- The Mac app runs the helper only while it is open (`docs/intent-and-direction.md`, Lifecycle). Test app and helper changes with throwaway copies (`AMC_INSTANCE`, `pnpm test:mac-install`), never by quitting or replacing the copy someone uses every day.
- On a Mac, don't search, scan or watch from `/` or `~`, and stay out of `~/Library/CloudStorage` and other cloud-synced folders: macOS then asks the user for access. Search known places instead: the repo and its worktrees, `~/.amp-malleable-client*` (live checkout, builds, state, logs), the voice venv (`voice/.venv`), `~/.cache/uv` and the speech models in `~/.cache/huggingface/hub`.
- `shaper/` is unfinished work set aside: the app doesn't import or build it. Don't wire it back in without a decision.
- When your work is merged, remove your own worktree with `git worktree remove` (never `--force` over uncommitted changes).
