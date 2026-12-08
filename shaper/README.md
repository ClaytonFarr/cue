# Shaper (set aside)

Unfinished work in progress, kept but set aside on 2026-12-08 (docs/intent-and-direction.md, Shaper). The app does not import or build anything in this folder, so none of it runs; it is not a feature to switch on.

The agnostic pattern under the Amp client: the smallest "protocell", a deployable container plus a shaping agent. See docs/build-plan.md, "Two products, one repo".

- `core/` - the loop (drafts, requests, snapshots, ship, catch-up, discard), the draft records, the element-context format. Imports nothing from the Amp client (`server/`, `ui/`).
- `core/seams.ts` - the four seams the loop talks to:
  - **Agent** (`AgentProvider`): start a session in a folder, prompt, watch updates, notice turn end, cancel, permissions, close. Today: our agent (`core/agent.ts`), which keeps the chat record (`core/chat-record.ts`) and runs each turn on an engine: Claude Agent SDK or Codex app server (`adapters/claude-engine.ts`, `adapters/codex-engine.ts`), with our gates (`adapters/gates.ts`).
  - **Draft store** (`DraftStore`): folder per draft, snapshots, merge base in, ship as a merge. Today: Git worktrees (`adapters/git-worktree.ts`).
  - **Preview** (`PreviewTarget`): a runnable copy of a draft. Was: the draft's dev server under launchd (`app/local.ts`).
  - **Host** (`Host`): checks before ship, deploy after. Was: local build of main, reloaded in place (`app/local.ts`, which calls the app's `server/deploy.ts`).
- `adapters/` - adapters with no Amp-client dependency.
- `ledger/` - the customization ledger: one file per shipped draft (what, why, how to check). Shaper writes it during ship.
- `app/` - how the Amp client wired Shaper in: its adapter choices (`wire.ts`), HTTP routes (`routes.ts`) and local preview and host (`local.ts`). They import from `server/`; nothing in `server/` imports them.
- `ui/` - the editor panel, draft chat record and element picker that were in `ui/`.
- Bringing it back: restore the `editing` setting in `server/settings.ts` (`app/routes.ts` reads it), and wire `app/routes.ts`, `app/wire.ts`, the `/preview/<draft>/` proxy, `drafts.configure(PATHS.state)` and `?edit=1` back into `server/main.ts` and `ui/App.svelte`. `/api/events` now listens only to `server/deploy.ts`'s emitter; the panel refreshed on the old `drafts` event from `core/store.ts`, so that needs wiring back too.
- `core/run.ts` - Shaper's own copy of the command helpers; the app's self-update uses `server/run.ts`.
