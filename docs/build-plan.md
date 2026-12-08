# Build plan

The design reference for the client's first builds: decisions, the Shaper loop, the sidebar and rail, the parity check, install and update. Dated sections record what was decided when; current Cue decisions are in [intent and direction](intent-and-direction.md#cue-design). Development now happens in an Amp Linux orb with a fake-data preview.

Marks: **D** documented (vendor docs or CLI help), **O** observed in a test, **I** inferred or untested.

## Decisions (all decided 2026-11-27)

1. **Chat list:** the data stays as it is in Amp; the client shows what its features can represent honestly. Revised 2026-11-28: the sidebar now shows Puck, Spaces and projects (see "Client build 2").
2. **New chats:** no project, and no hidden default project; a chat with no project stays possible after projects come in. They run in an orb by default; I can pick my Mac as a runner when I start one.
3. **Unshipped drafts:** a draft stays until I ship or discard it. No timeout, no auto-discard. Open drafts can be listed, opened and discarded.
4. **Ship and deploy:** ship means update the live app: merge, then build and reload automatically, with no confirmation step. A failed build keeps the current build and shows the error; the open chat and drafts survive the reload.
5. **Snapshots and history:** a snapshot commit after every request, linked to its message, kept forever with its branch. `main` gets one merge commit per ship.
6. **Draft folders:** a fresh Git worktree per draft, removed at ship or discard, one shared pnpm store, no pool unless draft start proves slow.
7. **Ship route:** the client ships drafts with its own Git steps: merge, never rebase, so every snapshot is kept. A conflict or failing check goes to the agent to reconcile. Amp's Ship button stays for regular chats.

Also decided: a draft is one ship cycle. It starts with its first request and ends when it is shipped or discarded. The code is the source of truth, not time (eight ships in three hours are eight drafts). Each draft has its own chat, which holds the context for that draft's edits.

## Terms

- **Shaper:** the whole editing layer inside the app: the editor, the workbench and the agent. A working name, not a product name.
- **workbench:** drafts, preview, ship, and the record (draft records, chat record, snapshots, ledger).
- **agent:** ours: Shaper's prompt, tools, permission gates and chat record.
- **engine:** the loop that runs the agent turn by turn: a vendor's (Claude Agent SDK, Codex app server) or, later, our own.
- **model:** the LLM the engine calls.
- **Live app:** the version people use, built and deployed from `main` by the host's CI/CD. For this client, the host is my Mac: the live app is a local build of `main`.
- **Draft:** the code being edited. A Git branch underneath.
- **Preview:** the runnable version of a draft.
- **Ship:** update the live app: merge the draft into `main`, then deploy automatically. For this client, deploy means build, then reload the live app.
- **Snapshot:** the commit the client makes after each agent turn (one turn per request).
- **Last-good build:** the build that most recently started cleanly, other than the current one (changed 2026-11-29; before, the build that ran before the latest deploy).
- **draft chat:** a draft's chat: its record in the workbench, run turn by turn on Claude or Codex. Drafts from before 2026-11-28 had Amp threads.
- **editor:** the window where a person shapes the app: draft bar, preview, chat record, composer and picker. Opened from Settings > Edit App.
- **ledger:** the short per-ship record in `shaper/ledger/<draft>.md`, which links to its chat. The intent file (`shaper/intent.md`) is separate.
- **Checks:** install dependencies, then typecheck, build, and a scan for conflict markers in the draft's changes against `origin/main`. `git diff --check origin/main` finds them but also fails on whitespace errors (Git docs), so the client keeps only its conflict-marker findings.
- Amp and Git words (branch, worktree, workspace, runner) appear only where the mechanism is meant.

## Scope of the first build

- **App shape:** local web app on the Mac. Svelte and Vite UI; a small Node server on `127.0.0.1` that holds the token (Keychain, or the Amp CLI's saved key; order under Build results), the WebSockets and the CLI calls. One adapter per Amp capability, each with its fallback; a smoke test for the private calls.
- **Process supervisor:** the server, each running preview and the runner run as separate processes under launchd. A server restart does not stop previews or the runner. Since 2026-11-30 they run only while the Mac app is open ([intent, Lifecycle](intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30)).
- **Chat list:** a flat list of the chats in "What the chat list shows". Active only (not archived), newest first. Title, last activity, unread dot.
- **Open a chat:** transcript as Markdown, tool calls folded to one line. Live output through the WebSocket `client_resume` (O). Mark read on open (O). How it loads fast (built 2026-11-28): the latest messages first over HTTP, then the rest, then `client_resume` from the thread's version. A chat reopened within the session shows at once from memory (browser: 10 chats; server: the last log of 12 closed chats) while its current state loads. Resting the pointer on a sidebar row for 120 ms starts loading that chat. Messages off screen skip layout (`content-visibility`), and rendered Markdown is cached. Timings: [Chat load speed](#chat-load-speed-2026-11-28).
- **Interact:** send, queue while the agent works, interrupt, answer dialogs including human-only ones (O). Steer (decided 2026-11-29, reversing "no steer in v1"): the client follows Amp's `message_send_behavior`, as Amp does. A steer still cancels a pending human-only dialog (O), the same as in Amp.
- **New chat:** no project, no Space, default mode. In an orb by default. When I choose my Mac at start, I pick a folder the runner serves, or add one with `amp runner dirs add`. Draft folders and the live checkout are not offered, and the client refuses to add them or a folder that contains them.
- **Shaper:** fully works in v1 (next section). Thin UI, not a thin Shaper.
- **Nothing assumes there are no projects:** each thread keeps its project and Space IDs in our data. The list is a filter, so grouping could come later (built in Client build 2).

### What the chat list shows

- Principle: at each stage, the client shows what its current features can represent honestly. Rough edges are accepted.
- Shown: chats I created, from any app or device (which client created a chat must not matter). What goes where is under "Sidebar" and "Agent-made chats" in "Client build 2".
- Rejected: a second, empty Amp workspace (an account belongs to at most one); only chats this client created (ties the data to the client).
- **The rule today (`server/sidebar.ts`):** every unarchived, undeleted chat whose `creatorUserID` is mine, so chats others created and shared with me stay out (`listThreads`, the 200 most recently active, joined with `listSidebarRecentThreads` for unread and state). Chats with the label `shaper` (draft chats from before 2026-11-28) stay out. A Space main chat has `agentMode` `project-puck` and shows as a Space (O, Part A). Puck chats are not listed; the client does not filter them itself, so Amp's `listThreads` seems to leave them out (I). The client does not filter by who started a chat (see "Agent-made chats").
- How Amp marks who started a chat (first message `meta`, `origin`, `creatorUserID`) was checked against Amp (O). The client uses them to place a chat in its Space (`origin`, by Amp's rule), to leave out chats others created (`creatorUserID`), and to find a Space's archived children (first message `meta`).
- Local `-x` chats (CLI or SDK) archive themselves when they finish (O), so "active only" hides them.

### New chats and projects

- Amp cannot give a thread a project after it starts (O, every route we can reach tested). So a chat with no project stays that way.
- When work needs a project, hand it off: a new chat in that project reads the old one. Nesting or a label can cover organizing.

## Shaper loop, end to end

- **Where drafts run:** for this client, locally, in draft folders on the Mac. The general pattern is in the [Shaper doc](shaper.md).
- **Setup:**
  - Live app: a local build of `main`, from its own checkout (the live checkout). The live app's server and UI run from the current build folder, never from the live checkout's files, so a merge into the live checkout changes nothing until a build succeeds.
  - Draft folders: one Git worktree per draft, added from the live checkout's repository (so they share its branches and fetched refs), beside the live checkout, each with its own Vite dev server (hot reload), server process and port.
  - The agent works in the draft folder on the Mac, on the engine the draft uses (see "Agent design"). The client's runner (`amc-<LocalHostName>`) serves only regular chats on the Mac; draft folders are not added to it.
  - Each draft's chat is a record in the workbench store. Its instructions give the agent its draft folder and its rules: work only in that folder; it may commit, but never rebase, reset, amend, switch branches, push, force-push or touch the live checkout; the client makes the snapshots and runs ship and catch-up.
  - Dependencies come from a shared pnpm store, so a new draft folder links them instead of downloading them (to measure).
  - The editor shows the selected draft's preview in a frame, served through the live app's server on the live app's origin (one proxy path per draft), so the picker can read the preview's page (I). Because the preview shares that origin, each instance keys its local storage (and any cookies) by its own base path; otherwise the preview and the live app overwrite each other's typed text. The picker and the send path stay in the live app's code, so most preview faults cannot break them (I).
- **Drafts:**
  - Each draft is its own record: ID, name, base branch (`main`), branch `shaper/<date>-<n>`, chat, draft folder, preview port, preview state (stopped, starting, running, failed), state (open, shipping, shipped, discarded), times. No single "the draft" in code or UI.
  - Several drafts can be open at once, for concurrent previews, ideas or experiments. v1 allows many (decided at step 5; two ran at once in testing); only ships are serialized.
  - "New draft" clears the selection. The next request makes the branch from the latest `origin/main`, the folder, the preview and the chat. A request with a draft selected goes to that draft's chat.
  - The editor has a draft switcher and a list of open drafts (name, age, commit count, how far behind `main`), with open and discard. Shipped and discarded drafts move to the editor's history. Draft chats appear there, not in the chat list.
- **Request:** a bundle of one or more typed text items plus elements picked on the preview (voice later), sent as one message. Each element in our own format: visible text, selector, nearby structure, route; the Svelte `loc` hint when present; a pasted screenshot when visual. A request sent while the agent works waits in the client's queue and goes after the snapshot, so each turn has one request and one snapshot. Many passes before a ship are normal.
- **Snapshots:**
  - After every turn, interrupted turns included, the client (not the agent) commits all changed and new files that `.gitignore` allows, even when nothing changed, with trailers `Shaper-Draft`, `Shaper-Chat` and `Shaper-Message`. An interrupted turn adds `Shaper-Interrupted: true`. Commits the agent makes during the turn stay too.
  - The client pushes the draft branch after each snapshot. A failed push is retried at the next snapshot and before any folder removal.
  - At start, the server snapshots each open draft whose agent is idle and whose latest finished turn has no snapshot yet (no commit with that turn's `Shaper-Message`), so a turn that ended while the server was down still gets its snapshot. It resumes watching each agent that still works. Queued requests and ships are kept with the draft records, so a restart keeps them. A ship that a restart cut off while it waited for the agent's fix continues as if that turn just ended. Any other cut-off ship starts again from its first step.
  - Branches and snapshots are never deleted or rewritten: nothing rebases a draft branch. Snapshots cover app code only, not Amp data.
- **Preview:**
  - Hot reload shows UI changes. Server changes need a preview restart ("Restart Preview").
  - The preview uses real Amp data with the same token.
  - At most two previews run: the selected draft's and the one shown before it. Others stop and restart on open. If a preview fails to start, the editor shows the error and "Restart Preview"; the agent can still work in that draft.
  - Log the loop time: request sent to first preview update after the turn.
- **Shaper shaping itself:** the live app's agent edits the draft, including the draft's own Shaper. It goes live at ship. If a ship breaks Shaper: open the last-good build, or fix the repo with any coding agent (Amp, Claude Code, Codex).
- **Ship (the client's own Git steps):**
  - Available when the agent is idle and the draft's files differ from `main`. Ships are queued; the next one starts after the previous deploy ends.
  - The draft's state is `shipping`: it takes no new requests, catch-up or discard.
  - Steps: snapshot any uncommitted change; fetch `origin` and merge `origin/main` into the draft; run the checks in the draft folder; in the live checkout, reset `main` to the fetched `origin/main` with `git reset --hard` (this drops only an unpushed merge from an earlier attempt; the live checkout has no edits of its own), then merge the draft into it with a merge commit (`--no-ff`); push `main` and the draft branch.
  - A merge conflict or failing check goes to the agent as a request; its fix is a snapshot, then the ship continues. If the agent's turn ends and the conflict or check still fails, or I choose "Stop Ship", the ship stops: if unmerged files are left, that turn's snapshot stages them as they are, markers included, completes the merge and adds `Shaper-Conflict: true`, so no work is lost and a later request or ship resolves them; the draft goes back to `open`, and the error shows.
  - If the push of `main` is rejected, fetch, merge `origin/main` into the draft again and repeat the steps once. If it still fails, or the Mac is offline, the ship stops as above.
  - The draft ends: stop its preview, then remove the folder (see below), and close its chat record (marked shipped). Its chat stays in the editor's history; its branch is kept.
  - Other open drafts are now behind `main`. They merge `main` in at their own ship, or earlier with "Catch Up".
  - Catch-up is available when the draft is `open` and the agent is idle: fetch `origin`, merge `origin/main` into the draft, push. A conflict goes to the agent as a request and its snapshot completes the merge; if conflicts remain when that turn ends, the snapshot follows the `Shaper-Conflict` rule above.
- **Deploy (updates, one model since 2026-11-30):**
  - The live app's server fetches `origin` when it starts, at each "Check Every" interval and on Check Now (Settings > Updates), and prepares a new commit on `origin/main`, from this client or from Amp's Ship in a regular chat. A prepared build is ready; "Install: Automatically" makes it current after "Apply After", "When I Apply" waits for Apply in the sidebar's foot (`server/deploy.ts`: `check`, then `apply`). A ship and `pnpm install-app` apply at once. Defaults for a new copy: When I Apply, every hour, after 1 min; the Studio: Automatically, every 1 min, after 1 min ([intent, Lifecycle](intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30)).
  - Ships and deploys take turns on the live checkout: a deploy waits while a ship's steps run there, and a ship waits for a running deploy.
  - The deploy resets the live checkout to the fetched `origin/main`, installs dependencies, runs the type check (`pnpm check`) and the read-only smoke test (`pnpm smoke`), builds into a new folder, and starts the new build once on a spare port, alone (as the last-good launcher runs it), checking `/api/health`, `/api/status` and the page. Only then is the build ready, and `apply` switches `builds/current` to it (2026-11-29; about 11 s for a good commit, O). A newer commit replaces a ready build that has not gone live, and its folder is removed.
  - A failed step keeps the current build running, removes the new folder and records why. The sidebar's foot shows "A deploy didn't go live" with the output. A type check or build failure is not tried again until `origin/main` moves; an install, smoke test or start check failure is tried again at the first update check at least 5 min later (or on Check Now), since it can pass on its own (a registry or Amp outage, a busy port). One gap stays: the install runs in the live checkout before the checks, and every build links that checkout's `node_modules`, so a dependency change that then fails a check is already in place for the running build (as before 2026-11-29; I, not seen). `main` stays as merged; fix it with a new draft or a revert, then ship.
  - A change is a server change when the new bundled `server.mjs` differs from the running one, the dependencies changed, or the running server is a fallback (below); then the server restarts under the launcher. Otherwise the server keeps running and serves the new UI files.
  - **Reload only when the UI changed (2026-11-29):** each build records a hash of its built `ui/` files in `build.json` (`uiHash`). The page reloads only when the served hash changes, so a docs-only or server-only deploy keeps the page as it is (O: two builds of the same source give the same hash). Before a reload, the page saves its place in `sessionStorage` (`ui/lib/keep.ts`): open folds (a turn's work, its groups, thinking, tool lines, a Space's Archived, Puck's Older), and the scroll of the transcript and the sidebar. The transcript comes back by its first visible turn and offset, not by pixels, because turns above it render lazily. The open view is in the URL, typed text in local storage, and `client_resume` replays live state (O).
  - **The launcher (2026-11-29):** the launchd server job runs `~/.amp-malleable-client/launcher.mjs` (copied from `server/launcher.mjs` by `pnpm install-app`, outside the build folders, so a push cannot change it; run the install again to update it). It runs `builds/current/server.mjs`. A build "started cleanly" when it answered `/api/health` and still ran 10 s after the start; the launcher marks its folder `.start-ok`. When the current build fails to start twice (it exits first, or does not answer in 30 s), the launcher marks it `.start-failed` and runs the build that most recently started cleanly, as a full live server with deploys on (`AMC_FALLBACK_FROM`), serving its own UI. The sidebar's foot then shows "Running an older build" and why. A pushed fix deploys as usual, and the launcher returns to `builds/current`. While on a fallback, it tries current again after 15 min, then 4 times longer each time, in case the start was only slow; `pnpm install-app` also clears current's mark. A busy port, or a server that answered and then exited with 0 to restart, is never counted as a failed start. A UI-only deploy runs the same server bundle as the running build, so it takes over that build's clean-start mark, and a fallback can serve the newest UI. The deploy keeps the 3 builds that most recently started cleanly, besides current, last-good, the running build and the 3 newest.
  - Open drafts survive: their records are on disk, and their previews run under the supervisor.
- **Last-good build:** each build folder holds its own launcher. Run from the last-good build folder, it starts that build on its own fixed port, without the live app's server. A later ship cannot change it, so it works when the live app is broken. `builds/last-good` points to the build that most recently started cleanly, other than current, so two bad deploys in a row no longer make it bad too. Since the launcher falls back by itself, this is now the second way back. Any coding agent in the repo is another.
- **Discard:** interrupt the agent if it works, wait until the folder is quiet for 3 s, snapshot, push, stop the preview, remove the folder, close the chat record (marked discarded). The branch and its snapshots stay forever. Closing the editor or app never discards.
- **Removing a draft folder never loses work:** the snapshot and push come first. If either fails, the client refuses to remove the folder: the draft keeps its new state (shipped or discarded), the folder stays, and the editor shows "Folder not removed: <reason>" with Retry. `git worktree remove` deletes only the folder and refuses one with uncommitted changes; the client never uses `--force` (Git docs).
- **Main's history and undo:**
  - One merge commit per ship keeps `main` readable, and every snapshot stays reachable from it, linked to its message. A squash would leave snapshots only on the draft branch.
  - Undo one request after ship: in a new draft, revert every commit of that request (the commits after the previous snapshot, up to and including its snapshot, except merges from `main`), then ship. Later requests that touched the same lines can conflict; the agent resolves them.
  - Branches stay on the project's remote. If branch lists get noisy, move old drafts to a ref namespace such as `refs/shaper/` (later).
- **Accepted trade-offs:** more memory with several previews open; a short wait to reopen an old draft whose preview is stopped; the client must protect interrupted work before it removes a folder.

## Left out of v1

Most of the first build's exclusions (projects, Spaces, Puck, archive, pin, the model picker, attachments) were built in "Client build 2". Still not built: search, label UI, Files and Terminal panes, notifications, phone, box, dictation, and cloud drafts for this client.
- Kept possible, not built: the message-to-preview link (open the preview as it was after a given message); going back to an earlier point within a draft (a new snapshot that restores an earlier one's files); starting a draft from any snapshot, or reopening a shipped or discarded draft from one. Starting a draft from a snapshot does not rewind the draft's chat: the new draft's chat reads the old chat up to that snapshot's message.
- Amp's widget baseline (optional), the cloud orb-portal comparison (after the first local run), the source-tagging plugin.

## Open items for later

- **Reconciliation with me in the loop (UX, not v1):** when a reopened older draft, or a draft touching the same feature as a shipped change, conflicts with `main`, the agent walks me through how the two fit together instead of only resolving it silently.

## Main risks

- Private calls can change without notice. Adapters, fallbacks, smoke test.
- The agent uses the Mac's files and Git credentials, without an orb's isolation (D). Previews act on real threads with the full token.
- A bad ship reaches `main`. Checks in the draft folder before the merge, the last-good build, any coding agent in the repo.
- Server-code changes need restarts. Keep the server thin, so most changes are UI-only.
- Concurrent drafts cost memory and ports, and conflict when they touch the same files. Queue ships, show how far behind each draft is, stop previews not in view.
- Keeping every branch grows the remote slowly.

## Spike checks (first build step)

**Part A, from an orb (done 2026-11-27):**
- A new chat with no project runs in an orb: `amp -ox` from a folder with no Git remote warned "running the orb without a repository", replied, and has `projectID` null (O).
- Chat-list fields: see "What the chat list shows". Adding my own chat to a Space makes it show the Space as its source; the first message's `meta` still tells it apart (O). A Space main chat has `agentMode` `project-puck`, `executorType` `virtual` (O). Label filters work, and each chat has `creatorUserID` and `workspaceID` (O).
- The private list calls were not checked here: this orb's token had expired. Build step 2 checked them with the Settings token.
- The test chat and test Space were deleted.

**Part B, on the Mac through a runner (done 2026-11-27, CLI `0.0.1795809628`):**
- **Runner and draft chats:** one `amp --no-tui --no-serve-cwd --runner-id <id>` runner (the flag works, though help does not list it) served two worktrees added with `amp runner dirs add` (0.14 s). `amp -x … --executor runner:<id> --runner-dir <folder> --label shaper --no-archive-after-execute --stream-json` started a chat in each right after the add; each ran in its own folder and branch, got project amp-malleable-client (`683a6f69-…`) and label `shaper` (O). Export shows `executorType` `local-client` and `env.initial.runnerID` (O). A runner with no folders says "Runner is not registered" (O).
- **Later messages:** after `amp -x` exits, a WebSocket `client_append_user_msg` to that chat runs on the runner in the draft folder; `agent_state` goes working → streaming → tool_use → idle (O). So the client starts a draft chat with the CLI and sends every later request over the WebSocket.
- **Git steps:** a snapshot with `Shaper-*` trailers, push, merge `origin/<main>` into the draft, reset the live checkout to the fetched branch, merge the draft with `--no-ff`, and push all worked, on a spike branch in place of `main` (O). The live checkout's repository sees the worktree's branch directly.
- **Draft folder time:** `git worktree add` 0.03 s; `pnpm install --frozen-lockfile --prefer-offline` from the shared store (`~/Library/pnpm/store`) 1.1 s, for the scaffold's dependencies (O).
- **Preview start:** 1.9 s from process start to the server answering; the page rendered in the frame 84 ms after it was added (O).
- **Hot reload through the proxy, in a frame:** a preview at `/preview/<id>/` (Vite `base` set to that path) behind the live server's proxy; an edit showed in the frame in about 0.1 s, as a hot update without a page reload (O). The parent page read the frame's DOM (`contentDocument`), and elements carry Svelte's `__svelte_meta` in dev (O).
- Decided from this: each preview is one process, the draft's own server with Vite in middleware mode (hot reload on the same port), so a draft has one port, not two.
- The spike chats, branches, worktrees and runner were deleted.

Each check records its result as O in the docs. Spike-only threads, branches and folders are deleted afterward; the never-delete rule applies to draft branches.

## Two products, one repo (decided 2026-11-28)

**Intent.** This repo holds two products:
- **(a) a personal Amp client:** the chat client, with Shaper built in.
- **(b) The agnostic pattern underneath it:** the smallest "protocell", a deployable container plus a shaping agent, usable for any software. It does not assume Amp, a framework, a host or a model. The Amp client is the first thing it grows into.

**No repo split yet.** Splitting before the loop has been used for a while would freeze the wrong boundaries. Instead, an internal separation (done 2026-11-28):
- `shaper/core/` holds the loop, the draft records and the element-context format. It imports nothing from the Amp client. See `shaper/README.md`.
- The loop talks only to four seams (`shaper/core/seams.ts`), each with one implementation today:

| Seam | Covers | Today | Without Amp, it could be |
| --- | --- | --- | --- |
| Agent | start a session in a folder, prompt, stream updates, notice turn end, interrupt, permissions, close the session | our agent (`shaper/core/agent.ts`) on the Claude Agent SDK or the Codex app server (`shaper/adapters/claude-engine.ts`, `codex-engine.ts`) | later our own engine. For a customer's draft, inside its sandbox, with model calls through the workbench service and the record streamed out to it (see "Agent design") |
| Draft store | folder per draft, snapshots, merge the base in, ship as a merge | Git worktrees beside the live checkout (`shaper/adapters/git-worktree.ts`) | the same Git adapter on any machine; a hosted Git (GitHub, GitLab) for cloud drafts, one branch per customer |
| Preview | a runnable copy of a draft | the draft's dev server under launchd, behind `/preview/<id>/` (`shaper/app/local.ts`, set aside) | a cloud sandbox per draft with a preview URL and test data (E2B, Daytona, Modal, Cloudflare containers), a host's preview deploy (Vercel, Netlify) |
| Host | checks before ship, deploy after | local build of `main`, reloaded in place (`shaper/app/local.ts`, set aside) | CI (GitHub Actions), a host's deploy and rollback (Vercel, Fly, Render), a plain server; one deployment per customer |

- **Other Amp infrastructure, named without Amp:** an orb is a cloud sandbox (E2B, Daytona, Modal, a container); a runner is a process on the user's machine that runs the agent in a folder; Amp's Ship is the workbench's own merge plus a host deploy; Amp threads are replaced by the workbench's chat record.
- **Two separate concerns:** the Amp client talks to Amp directly; that is its job. Shaper and the deployable container do not need Amp: since build step 7, Shaper's agent runs on vendor engines and does not call Amp.
- **Drafts stay on the Mac** for now. Drafts in a cloud sandbox come later, behind the preview and agent seams.
- **Split trigger:** split when two of these are true: the loop has run for a few weeks, with the with-and-without-hint test and the orb-portal comparison done; a second engine runs the loop end to end through the agent seam; a second app (not this client) wants Shaper. **How:** move `shaper/` into its own repo as a template (an empty app, the workbench, the picker, the adapters); the Amp client consumes it. Test: a new app grown from the empty template can be shaped, and the Amp client keeps working unchanged.

## Agent design (decided 2026-11-28)

Background and the comparison of options: [prior art](prior-art.md#agent-design).

- **Our agent on vendor engines.** We own the agent: the prompt, Shaper's tools (picked elements, preview screenshot, run checks, read intent files), the permission gates and the chat record. Vendor engines run it:
  - **Claude Agent SDK** for Claude; it is the only route a Claude plan pays for (D, Anthropic Help Center "Use the Claude Agent SDK with your Claude plan", updated 7 Oct 2026).
  - **Codex app server** for OpenAI. Keep our tools out of its experimental client-run tools where we can (I).
- **Switch engines at a turn boundary.** The draft keeps one record; the new engine resumes from it (a summary, the recent turns and the current diff).
- **A path to our own engine.** Keep the engine behind an adapter, so a small loop of our own on raw APIs (OpenRouter or any provider) can replace either vendor engine. Reasons to do it: a model outside the two vendors, a loop behavior a vendor will not allow, or a vendor policy change. `pi-ai` and `pi-agent-core` are the shortest path (I).
- **Paying:** subscriptions first, API keys as the fallback; both engines accept keys (D).
  - **Claude:** signed in with a Claude plan, the Agent SDK draws from the plan's limits (D). Monthly API credits ($100 Max, $200 Ultra, Team pooled up to $500, none on Pro) apply only when the SDK or API runs with a key from the linked Console org (D, Help Center "Monthly API credits for Max, Ultra, and Team plans"). So the plan comes first and the credits are the fallback.
  - **ChatGPT:** his ChatGPT plan through the Codex app server is confirmed for this local tool (open-source and local apps may use it, D). Hosted products can't use personal subscriptions: Claude sign-in is for Anthropic's own products, and OpenAI needs its partner program (D). A maker pays with its own API key.
- **ACP:** an optional adapter later, for outside agents. Not part of the core, because a protocol could limit how we change the product; Amp skipped it for the same reason.
- **Chat record:** part of the workbench record, in our own format, written as the agent works: requests, the model's text and returned reasoning, tool calls and results, diffs, and the engine and model per turn. Large tool output can be trimmed or stored by reference. The engine's own session files are kept but not relied on. The short ledger stays in Git and links to its chat.
- **Where things live:**

| Part | Your own Mac | Maker to customer |
| --- | --- | --- |
| Live app | The built client on the Mac | One deployment per customer, from the customer's branch |
| Code | The live checkout and its remote | One branch per customer, which records the maker's base version |
| Draft and preview | A worktree and dev server on the Mac | A cloud sandbox per draft; a preview URL only the customer and maker can open; test data, no production secrets |
| Engine and tools | On the Mac | Inside the draft's sandbox |
| Model call | The only part that leaves the Mac | Through the workbench service, which adds the maker's API key |
| Chat record and draft records | On the Mac, in the workbench's store | Streamed live out of the sandbox to the workbench service, so deleting a sandbox loses nothing |
| Ledger | In Git | In Git, on the customer's branch |

- **Model key in customer sandboxes (decided 2026-11-28, future-facing; for now the client is a personal tool):** the workbench service makes the model calls, or proxies them and adds the key. The maker's key never sits in a sandbox; the engine in the sandbox routes its model calls through the service.
- **Maker updates (maker to customer):** each maker release opens an update draft per customer: a three-way merge from the recorded base. On a conflict, the agent re-applies each change's intent from its ledger. The customer previews and ships it like any draft; the maker may let clean updates that pass the checks ship on their own. A data-shape change needs the maker's migration.
- **Roles:** owner (the maker) and user (the customer), taken from the app's normal login. The agent has no role and cannot ship; only the workbench ships, when a person with a role asks it (or by a maker's rule for clean updates). An optional proposer role can make drafts and previews but not ship; it may also be how makers receive customers' suggested changes.
- **Built (step 7, 2026-11-28):**
  - **Chat record** (`shaper/core/chat-record.ts`): one JSON Lines file per chat in `~/.amp-malleable-client/state/chats/`, plus a meta file (folder, instructions, engine, the engine's own session). Entries: turn start (engine, and the engine it switched from), model, request, text, reasoning, tool call, tool result (trimmed past 20,000 characters), turn end (completed, interrupted, failed). When a draft ends, its meta is marked closed.
  - **Agent** (`shaper/core/agent.ts`): one turn at a time; each turn runs on the draft's engine. The same engine resumes its own session. After a switch, the new engine starts a fresh session and gets, from our record, the list of earlier requests, the last six turns and an instruction to read the draft's `git log` and diff.
  - **Claude engine** (`claude-engine.ts`): Agent SDK `query`, Claude Code's prompt with our instructions appended, no user or project settings, questions and plan mode turned off. Our gate (`gates.ts`) decides each tool call through `canUseTool`: no writes outside the draft folder, no git rebase, reset, push, checkout, switch, amend or branch changes, nothing that names the live checkout.
  - **Codex engine** (`codex-engine.ts`): `codex app-server` over stdio, one process per turn; our instructions as developer instructions; sandbox `workspace-write`, approval policy `never`. Codex does not ask per tool call, so its sandbox is the gate: writes only in the draft folder. Our git rules reach it only as instructions (I - not enforced).
  - **Retired:** the Amp agent adapter. Drafts no longer use Amp threads or the runner.

## Decisions after first use (2026-11-28)

- **Runner:** keep the client's own runner (`amc-<LocalHostName>`), because the Amp app may not be running. Since 2026-11-30 (owner): it runs while the Mac app is open, and when Amp's app runner is live on the same Mac, the client asks once which one chats on My Mac use (Settings > This Mac, shown only then; [intent, Lifecycle](intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30)). Managing runner folders can move into the client's preferences later.
- **Also decided** (background in [prior art](prior-art.md)):
  - **Customization ledger per ship (built):** during ship, after the merge from `main` and before the checks, the client writes `shaper/ledger/<draft>.md` with the facts (draft, branch, chat, requests) and the agent fills What changed, Why and How to check. It is part of the shipped merge.
  - **Element-context format (documented):** [element-context.md](element-context.md), version 1.
  - **What each snapshot covers (built):** the editor's Snapshots list shows each snapshot's files, merges, interrupted and conflict marks, and says each snapshot covers the draft's Git-tracked files, not the chat, Amp data or app data.
- **Ideas to track, not build (2026-11-28):**
  - **Vertical foundations:** a maker starts from a well-built domain app (for example, tools for plumbers), shapes it, and possibly lets their own clients shape it further.
  - **Software that onboards itself to the user:** it adapts to their stated goals or to their implicit activity.
  - **Open question from Pi:** the application layer versus a modification layer, and how modifications reconcile with upstream and flow back.
- **Intent ledger (direction to track, not build):** capture what the person is trying to accomplish, possibly by asking for the higher-level goal at the start; have them ratify it; carry it forward so later edits align with it, at varying fidelity. Smallest form found: a standing `shaper/intent.md` (purpose, outcomes, principles, each with a status) beside the ledger; the agent proposes a one-line draft goal from the first request and the owner accepts or edits it; at ship the agent flags conflicts with accepted intent and never resolves them silently. Reason's rules apply ([prior art](prior-art.md#intent)).
- **Editor in its own window (built 2026-11-28):** Settings is a generic area of the app (the app's own settings; Amp's settings stay on Amp's pages). Its Edit App entry starts a new draft or opens an open one. The editor opens in its own browser window (`/?edit=1&draft=<id>`, window name `amc-editor`), full size; the side panel is gone. Why a window, not a full pane: the app and the editor can sit side by side or as tabs, and each reloads on its own. Picking needs no cross-window step: the preview frame is inside the editor window, on the same origin, so the picker works as before. Links from the editor to Amp chats open in the main window.
- **Reconnect (built):** a dropped thread WebSocket (seen: "socket closed (1011)") reconnects on its own; sends, interrupts and dialog answers retry up to twice with the same message ID.

### Known UX issue (logged 2026-11-28, not fixed)

- Pick and Add Note feel like separate things; they should read as parts of one request.

## Client build 2 (decided 2026-11-28)

**Direction:** Shaper is set aside (2026-12-08; it was parked behind Settings > Edit App from 2026-11-28). It is unfinished work in progress, kept whole in `shaper/`, which the app does not import or build. The client itself is built with regular Amp threads and Puck.

**Primitives:** chats (in a project, a Space, or neither); Spaces (an orchestrator thread with child threads, with or without a project); projects (the main container); Puck (the orchestrator of orchestrators).

**Sidebar, top to bottom (built):**
- **Puck** and **New Chat**, fixed at the top. Puck stays here, in Home, when the rail comes (decided 2026-11-29, for now).
- **Pinned (decided 2026-11-29):** pinned chats and Spaces from anywhere; the group shows only when something is pinned. A pinned item moves here and leaves its usual place, as in Codex; its hover card says where it lives (its Space, project and repo). The pin stays Amp's own flag, so it syncs to Amp's app and phone. Projects cannot be pinned: Amp has no project pin, and Amp stays the source of truth. Inside a Space's Chats pane a pinned child still shows.
- **Projects:** every unarchived project, most recently active first, each with its Spaces and the chats not in a Space. New project adds one: a repository URL or owner/repo maps it (`amp projects create`); a bare name makes a new Amp-hosted personal project. Right-click a project row, or click its •••, for its menu: New Chat, Rename, Copy Link, Open in Amp, Project Settings (Amp's page); Archive (with a confirmation). Archived projects are listed in Settings > Archived Projects, with Unarchive, like Archived Chats. Delete stays on Amp's Project Settings page, because Amp's delete asks what to do with the project's chats and the CLI cannot (D, Amp's Projects docs). The project list is cached for 20 s (was 5 min, which kept projects archived outside the client in the sidebar; O, 2026-11-28).
- **Spaces:** Spaces with no project. **Recent:** chats with no project. Both show even when empty, with "None" (decided 2026-11-29, reversing "hidden when empty").
- Each group (Pinned, Projects, Spaces, Recent) has a muted label with 20px above it and collapses from its label; the state is kept per browser. Each group's add action shows on hover, at the right edge: New project (Projects), New Space (Spaces, a Space with no project, `amp spaces create`), New chat without a project (Recent). Pinned has none.
- **Rows (sidebar passes 3 and 4, 2026-11-29):** a row with an icon (a project's folder, a Space's diamond) or inside a project has a 16px lead slot, so those labels start on one column with Puck's and New Chat's; chat rows and "None" in Pinned, Spaces and Recent sit flush with the group label. A project shows a folder (open folder when open) and toggles on click, with a short slide; a project with chats starts open and an empty one closed, until toggled; an open empty project shows "No chats"; an open project has 8px more room below its last row. Hover a project for ••• (the project menu) and New chat; rest on any row or project for a hover card (where it lives, repo, status line, or a project's chat count) in place of a native tooltip. A Space shows a small light diamond; a chat shows nothing. The list scrolls under Puck and New Chat, and a rule marks that edge once it scrolls.
- **New project** opens a dialog like Amp's: Start From Scratch (an Amp-hosted repository) or Use an Existing Repository; Cancel and Escape close it.
- **Shell (2026-11-29):** the content area is a card with rounded corners on the sidebar's grey, with light borders. Until 2026-12-08 ([intent, Navigation](intent-and-direction.md#navigation-decided-2026-12-08)), ⌘B (or the button at the sidebar's top right) hid the sidebar; only the rail then showed (since the rail build, 2026-11-29; it replaced a slim strip with Puck, New Chat and Settings), and the choice is kept per browser. The tab is always titled "Amp", with Amp's favicon. A Space's Chats pane opens with "Posts" (was "Space Chat"; it opens the Space's post feed, matching the Posts/Agent toggle), marked with the Space diamond. The name "Posts" stays for now (decided 2026-11-29).
- **Order (decided 2026-11-28):** by recent activity, no custom order. Amp stores no order for projects (`amp projects list` has id, name, namespace, description, repository and archived only) or pinned chats (`pinned` is a boolean). The sidebar call carries `sortPlacement {activityAt, placedAt}` per thread, Amp's own placement, with no call to set it (O). A local drag order would not reach Amp's app or phone, and with one pinned chat and seven projects it saves little; revisit if the lists grow.
- **What the client keeps outside Amp (checked in the code 2026-11-30, O):** nothing syncs between devices, and nothing needs to. The server listens only on `127.0.0.1` (`server/main.ts`), so only the Mac reaches the client. With a copy on each Mac (desktop and laptop, decided 2026-11-27), each Mac keeps its own copy of everything below; the recommendation is to accept that ([intent, Client-only preferences between devices](intent-and-direction.md#client-only-preferences-between-devices)). In the Mac app, local storage is the web view's own, apart from Chrome's, so it started empty once (I).
  - **Server files** in `~/.amp-malleable-client/state/` on the Mac, shared by every browser and window there: `settings.json` (this Mac's theme, `null` to follow Amp, the Mac runner, and the update settings), `thread-source.json` (which chat started which, a cache), `puck-editor-chats.json` (which Puck chats Amp's sideview editor started, a cache), `deploy.json` (the current build, the last check, a ready update), `launcher.json` (the launcher's state), `runner.json` (the last runner ID move), `voice-job` (what the voice job was started with: bridge, code hash, key; mode 600), and Shaper's `drafts.json`, `loop.jsonl` and `chats/` (chat records). Shaper's snapshots and ledger are in Git. The Keychain item (the token) is per Mac too.
  - **Browser local storage**, per browser (`store` in `ui/lib/api.ts`): collapsed Work groups and projects (`sidebar:collapsed`), typed text per composer (`compose:<id>`, `compose:new`, `puck:new`, `shaper:text`), the cached model list (`models:list`), Puck voice's mode, mic and speaker (`voice:mode`, `voice:mic`, `voice:speaker`), and the new draft's engine (`shaper:engine`); outside `store`, the last theme shown (`amc-theme:<path>`, `ui/lib/theme.svelte.ts`, so the page does not flash before it loads). Before a deploy reload, the open folds and scroll go to `sessionStorage` for that one reload.
- **If a custom order comes later (proposal, not decided):** keep it in a server file, `state/sidebar-order.json`, with a list of project IDs and a list of pinned chat and Space IDs, read and written through `/api/settings`-style routes, like `settings.json`. Items not in a list (a new project, a new pin) go to the top, so new things stay visible; removed IDs are dropped. No sync layer: every browser on the Mac sees the same order, and if the client ever moves to a box, the state folder moves with the server (I). The order stays in this client only; Amp's apps keep their own order. Not in Amp: projects have no labels, and order labels on chats would show in Amp's apps. Move collapsed groups to the same file only if the owner uses the client in more than one browser.
- Clicking a Space opens its Posts feed (post as yourself; the Agent switch shows the orchestrator chat) with an inner list of its child threads; the threads a child started fold under it, closed by default, as in Amp; archived children are under "Archived (n)". Child threads do not show in the main sidebar. A thread belongs to a Space when its origin chain reaches it, by Amp's rule (2026-11-30), so threads a Space's threads start stay in the Space too.
- **Space status groups (backlog, Idea, 2026-11-30):** Amp's own list of a Space's threads is a web remote function the token cannot call, so the client would sort the children it already loads into Running, Idle and Older Than 72h from `listSidebarRecentThreads` (agent state, last activity), with Archived as today. Needs Input should share one rule with Need You.
- **Space children after unpinning (proposal, 2026-11-29, not adopted):** the owner unpinned a child thread of a Space, and it vanished from the sidebar, because an unpinned child shows only in its Space's Chats pane. Proposal: a Space row in the sidebar opens, like a project, to show its unarchived children, most recent five then "n more in the Space"; it starts closed, and unpinning a child opens its Space and marks the row, with a short "Unpinned. Now under <Space>" toast. Why this one: it is a rule, not a one-time hint, so the child stays findable later too; it uses the disclosure projects already have; and Amp does the same (O, 2026-11-29: Amp's web sidebar holds a Space's child threads in the DOM under its Space row; its Space panel groups them Idle, Scheduled, Older Than 72h and Archived; its Activity page lists the child as an ordinary row). Rejected: a "moved to" hint alone (gone once dismissed); a Recent entry (Recent means "no project", and the child has one). This reverses "Child threads do not show in the main sidebar". Not adopted (decided 2026-11-29): Space chats keep the current rule, and the Space does not open like a folder. Mockup and evidence.

**Navigation (decided 2026-12-08):** the docked sidebar and the rail's hover flyouts are gone. Work is a temporary drawer opened from Home's Work button or ⌘B; Spaces and Recent merge into No Project; Puck and New Chat leave the list; Boxes lists its boxes on its own page. Current rules: [intent, Navigation](intent-and-direction.md#navigation-decided-2026-12-08). The sections below are history.

### Schedules on their work (2026-12-08)

Schedules are part of the work they belong to, not a place to browse (the owner: "an expression of the work"; secondary, but visible). Replaces Work's Scheduled group, the Scheduled page and `?rail=scheduled` (an old link opens Cue).

- **Knowing:** a 12px clock after the title of each chat or Space row in Work, and of each thread in a Space's Chats pane; faint when every schedule on it is paused or ended. The row's hover card adds one line per schedule: when it runs and when it next runs.
- **What it does and when:** a quiet chip in the chat or Space header: the schedule ("Weekdays, 5:00 PM"), "2 schedules", or Paused or Ended, with a red dot when a last run failed. Below 700px only the clock shows. The chip opens a panel: each schedule's title, Runs, Next, Last (and its error), and its task, read on demand.
- **Changing it:** Pause and Resume, and Delete after a confirmation, go straight to Amp. Change… puts "Change the “…” schedule:" in the chat's composer, because a new time or task needs the agent to write the RRULE and label, as Amp's docs advise. On a Space, a schedule that wakes a thread inside it shows too, with Open Thread instead of Change….
- **A Space's schedules:** a schedule belongs to the thread it wakes, so a Space shows its own and those of the threads it holds, as Amp's sidebar marks a Space.
- **Not chosen:** a Scheduled list at the top level (the old group, or a page or rail item, as some apps do). It answers "what runs when" across everything, but it is the structure-first view Cue avoids, and the same question can go to Puck. Revisit if the owner finds he looks for a schedule without knowing its work.

**Rail update (decided 2026-12-07):** the rail is Home, Boxes and Settings. Scheduled was a group in the Work list until 2026-12-08 (Schedules on their work, above). The 2026-11-29 rail below is history.

**Rail (decided 2026-11-29):** a 48px icon rail left of the sidebar, as in Codex and Amp's Mac app: Home, Boxes, Scheduled and, later, More, with Settings at the foot. Each item has a tooltip and a selected state. **Built 2026-11-29** with Home, Boxes, Scheduled and Settings; More is left out (proof).
- **What the others have (O, 2026-11-29):**
  - Codex (the owner's screenshot): Home, Spaces, Scheduled, Plugins, ••• (adds more), a rule, then Sites, which the owner added. Status ring and account at the foot.
  - Amp's Mac app (Accessibility read of its Primary Navigation): Threads, Puck, Live Now (a toggle), Activity, Projects, Boxes, More. Account menu at the foot. More offers Pin App…, Pin Portal…, Pin Project…, Pin Link… and Customize…. Those pins are Amp's sidebar shortcuts, the same list `manage_amp shortcuts` reads and writes, so they sync between Amp's apps (D, tool description). The owner has none today (O).
- **Items, top to bottom:**
  1. **Home:** the sidebar as built (Puck, New Chat, Pinned, Projects, Spaces, Recent) and the open chat. An unread dot shows when any chat is unread. Puck stays at the top of this sidebar, as Codex keeps its assistant there, not in a rail slot as in Amp (see above).
  2. **Boxes:** the sidebar lists boxes under Personal and Workspace with their app count and last deploy; the main pane shows Overview or a box's page (apps and URLs, deploys, state), as Amp's Boxes page does (D, Boxes docs). New Box opens New Chat with a request for one, as Amp does. Route: CLI `amp boxes list`, `show`, `deployments`. The owner has no boxes today (`amp boxes list` returns `[]`, O), so the view starts empty.
  3. **Scheduled:** the sidebar lists automations, Active then Paused, with their schedule; the main pane shows the next run and the thread it runs in, with Open Thread. Changes stay in chat. Route: Private `listAutomations` (works with the token, O: 8 automations, 5 enabled). Why it is in: the owner is curious what it would show; Codex has it, and he runs 5 daily jobs.
  4. A rule, then **More (•••):** later. Pin a link or project to the rail, like Codex's Sites. Reuse Amp's shortcuts list so pins match Amp's app; today only an agent reaches it (`manage_amp shortcuts`), and no private call was found (I).
  5. At the foot, **Settings:** moves from the sidebar's foot row. The page does not change.
- **Left out:** **Activity** (Amp's `/feed`) lists every thread you can see, including workspace members' shared threads, with time, status, author and project filters and the thread search syntax (D, Threads docs). For one person it is thread search with filters, so it comes back as the thread search feature, not a rail item. **Live Now** shows which workspace members are online and which threads they are in (O, Amp's web bundle: the workspace setting reads "Show members who is online in the workspace and which threads they are in"; Amp's docs do not mention it). The test workspace has one member (O, `list_workspace_members`), so it would show only him.
- **Sidebar:** the rail changes only what the sidebar shows. Home keeps today's groups; Boxes and Scheduled replace them with their own list; Settings keeps Home's list. Width grew from 264px to 312px. The groups, rows and menus do not change.
- **When:** after the parity work and before the Mac shell, so the shell wraps the final layout (I); built in that order. More after a route to Amp's shortcuts is found.
- **As built (2026-11-29):**
  - Order: Home, Boxes, Scheduled, then Settings at the foot. No More item and no rule above it, because More is later. Tooltips show on hover and keyboard focus (in place of native tooltips); the selected item has `aria-current="page"`. Home shows the unread dot when any chat or Space other than the open one is unread.
  - Home reopens the last Home view (chat, Space, Puck or New Chat). Settings keeps Home's list in the sidebar; clicking Settings again returns to the last Home view.
  - Scheduled: Active (soonest next run first), then Paused; a one-time schedule that has run shows as "Ended" under Paused. The main pane shows Runs, State, Next run, Last run (and its error), Runs in, and Open Thread. Route `GET /api/automations`, read only (O: 8 automations, 5 active, 2 paused, 1 ended).
  - Boxes: built now in place of "when the first box exists", because the brief for the rail build (2026-11-29) asked for it with its empty state. The sidebar shows Overview and Personal; the main pane shows "No boxes" and New Box, which opens New Chat with "Create a new Amp box for me." typed in, not sent. Route `GET /api/boxes` (`amp boxes list`, O: `[]`). A box's own page is a stub (its plain fields and Open in Amp) and the Workspace group is not shown, because the shape of a box in `amp boxes list` is not known until one exists (I). Check both against Amp's Boxes page when the first box exists.
  - The URL keeps the section and item (`?rail=scheduled&item=<id>`), so Back, Forward and reload restore them.
  - **Hidden sidebar (decided in the brief, 2026-11-29):** ⌘B shows only the rail, which replaces the slim strip. Puck and New Chat are then reached through Home.
  - **Flyout (decided in the brief, 2026-11-29; built the same day, replacing "a click shows the sidebar again"):** with the sidebar hidden, resting on Home, Boxes or Scheduled for 150 ms shows that item's sidebar over the main pane, from the window's top to its bottom, beside the rail, as in Codex. The pointer can move into it and use it; it hides 250 ms after the pointer leaves both the rail and the flyout. Details (the brief left them to the build; each is reversible):
    - Clicking a rail item still navigates (Home to the last Home view, Boxes and Scheduled to their pane) and opens the flyout at once, but does not pin it or dock the sidebar. ⌘B docks the sidebar; so does the flyout's sidebar button, named "Show sidebar" there, which docks the list it shows (Boxes or Scheduled open their pane, as a click did before).
    - Moving along the rail switches the list after 80 ms; moving right toward the flyout waits 300 ms, so a diagonal path across another item keeps the open list.
    - Choosing anything in the flyout (a chat, a Space, Puck, New Chat, an automation, a box) opens it in the main pane and closes the flyout. Group toggles and project folders keep it open. A menu, dialog or rename field opened from it keeps it open after the pointer leaves.
    - Keyboard: Tab to a rail item shows its tooltip only. Enter or Space opens the flyout and moves focus into it; Escape closes it and returns focus to the rail item (Escape in a menu or field closes only that); Tab past its end closes it. Escape while typing in the main pane closes the flyout and keeps the focus there. A click or tap outside closes it; on touch, a tap opens it and it stays until then.
    - Settings has no list, so it opens no flyout. The rail's tooltips show only on keyboard focus while the sidebar is hidden, because the flyout names the item.

**Agent-made chats (decided 2026-11-28):** the owner wants to see lasting work that agents make for them (a handoff he asked for, a thread a Space starts) and not ephemeral workers.
- The line is the archived state. Amp has no "ephemeral" flag: `create_thread`'s `archive_when_done` only adds an instruction to the prompt to archive itself when done (D, tool description), and an orchestrator archives its workers when they finish. So a worker becomes an archived chat; a lasting chat stays unarchived.
- Evidence (O, test account, 2026-11-28): 109 chats started by an agent or Space. 88 were archived. All 6 that carried the archive-when-done instruction were archived. The 21 unarchived ones were all lasting: 5 Space main chats, the job-lane managers, handoff notes, case studies and this build's work threads. "Client feature map" was a worker: it was unarchived while it ran and archived itself when done.
- Where they show: a chat started by a Space, or by any thread in it at any depth (Amp's rule, 2026-11-30), shows inside that Space while it is unarchived, and under its "Archived" list once archived; it also shows in Pinned when pinned. A lasting chat started by another chat or Puck, not in a Space, shows under its project, or in Recent. Archived chats show only in Settings > Archived Chats (and inside their Space). The sidebar never filters by who started a chat.
- Limits: a worker shows while it runs, until it archives itself. A worker that never archives stays visible until someone archives it. A chat I started and later added to a Space shows under the Space's "Archived" list only while Amp still lists it as a started thread (I).
- Amp's started-threads list (`getThreadMetadata {includeStartedThreads}`) leaves out archived children (O: 3 of 11 listed for the Amp Malleable Client Space; the other 8 were archived). The client finds archived children from each chat's first message (`meta.fromExecutorThreadID`), cached per chat in `state/thread-source.json`. It scans the 200 most recently active chats, so an archived child older than that does not show. First load about 1.9 s, then about 0.4 s (O).

**Chat basics (built):** create (orb or Mac; project; model and effort; attachments), message, queue, interrupt, dialogs, rename (menu, or double-click the title), pin, mark unread, archive, unarchive (Settings > Archived Chats), delete, copy link (`(private Amp link)>`), open in Amp, change model and effort for the next message, attach files and images (picker, paste or drop).

**Chat menu** (right-click a sidebar row, or ••• in the chat header), modeled on the Codex app's: Pin or Unpin, Rename, Mark as Unread; Copy Link, Open in Amp; Archive, Delete (with a confirmation). A Space's menu has no Rename, and its header no double-click rename: Amp refuses a Space rename through the token; ask the Space's agent. In a rename field, Enter saves once and Escape cancels (fixed 2026-11-29: Escape saved, because the field's blur saved). Not offered: assign to a project, because Amp sets a chat's project only at start; moving a Space to a project, because only Amp's Edit Space page can. A chat can join a Space only at start (`--space`), so the menu has no "add to Space" either.

**Puck (built):** its own surface tinted with a shade of the theme's accent (`--puck-bg`), so it reads as Puck at a glance. Opening it starts a new conversation, named after its first message, so conversations stay topic-sized. Past conversations are hidden until "Past Conversations"; a new conversation can be asked to find older ones. Multiple conversations, unlike Codex's Dot. Voice came later: Call Puck on this screen (built 2026-11-30).

**Model menu (built 2026-11-28):** mirrors Amp's. Top models with their one-line summaries and the Staff Pick, a detail pane with the long description, then Effort (the model's own efforts, its suggested one marked), Speed (Standard or Fast) and Other Models. The list comes from Amp's picker (`listAgentModes {client: "model-picker"}`, cached 60 s), so it follows Amp's Model Selector settings. New chats start on the model Amp names for new threads, at its suggested effort. A model, effort or speed change applies from the next message. Left out: Plaid (workspace blocks it). **Defaults, who pays and out-of-usage messages (built 2026-11-30, all five parts approved):** new chats keep Amp's pick unless Amp marks it unavailable; unavailable models greyed with Amp's link; who pays derived from the CLI's connections, with Amp's badge and lines; Amp's out-of-usage banners; and in them one click to continue on a model a subscription serves.

**Composer parity audit (2026-11-28, audit only):** against Amp's web and desktop composer ([Prompting docs](https://ampcode.com/docs/prompting)).
- Have: multi-line text, Enter sends and Shift+Enter adds a line, typed text kept per chat, attachments by picker, paste and drag (images and text files), the model menu, queue while working and remove a queued message, interrupt, Space posts.
- Gaps:
  - Dictation: Amp has a mic button, Cmd+Shift+D, hold to dictate and send, and a custom vocabulary. The client has none. Planned for every composer (chats, Spaces, New Chat, Puck); the interface is in the [voice input design](voice-input-design.md).
  - Closed 2026-11-29 (builds e92d010, fb2d69b): steer or queue by `message_send_behavior`; queued Steer Now, Edit, Move Up and Down, Remove; `enter_key_behavior`; edit an earlier message and rerun; suggested-reply buttons (build 9d37ced).
  - Plugin quick actions above the composer and plugin prefill (`insertPromptText`): not in the client.
  - Attachments at chat start reach the chat as links (CLI `--attach`), not inline images; a Mac chat cannot attach at start.
  - Thread mentions: Amp's CLI searches threads with @@; on the web a pasted thread URL or ID works the same in both.
  - File mentions: Amp's web and apps leave them out on purpose (D), so this is not a gap.

**Settings (reworked 2026-12-08; layout open to the owner's veto):** one row per setting, label left and control right, and each section shows only where it applies. Account: picture, name and email from Amp's profile, with Amp Settings beside them (no user ID). Appearance: Cue theme, Auto/Light/Dark, and Theme Bar on Home; this is the only way in, because the Work list no longer has a Theme row (the sidebar lists work only). Voice: what works where the page runs ([voice input design](voice-input-design.md#current-contract-2026-12-01)). This Mac: the runner choice, only in the installed (live) app and only while Amp's app also runs a runner there. Updates: Mac app only. Archived: Chats or Projects, ten at a time with Show All, each restored only by its own Restore button, then Open. (Edit App left with Shaper on 2026-12-08.)


### Engine audit (2026-11-29)

The [Mac shell](intent-and-direction.md#packaging-decided-2026-11-29) runs the UI in WebKit (WKWebView); a later Windows wrapper would likely run it in Chromium (WebView2). Most UI checks run in Chromium (Chrome and Playwright); the Mac shell checks, the type and icon pass and the theme pass (all 7 themes) also ran in WebKit. Audit of `ui/` for code that works in only one engine or acts differently (O, code read 2026-11-29; browser support from caniuse and WebKit's Safari 26.2 notes, D). The first group is handled in the Mac shell (2026-11-29, below).

**Fix before or with the Mac shell:**
- **Composer auto-grow needs Safari 26.2 or later:** `field-sizing: content` in `ui/components/Composer.svelte` and the message edit box in `ui/components/ChatView.svelte`. Chromium has it since 123; WebKit since Safari 26.2 (D). On an older macOS the box stays at its minimum height and scrolls. Either require macOS 26.2 or later for the shell, or add a small script fallback.
- **Outside links and extra windows depend on the browser:** `window.open` in `ui/lib/actions.ts` (Open in Amp, Project Settings), `ui/components/PuckModelPicker.svelte`, `ui/components/ModelPicker.svelte`, and the editor window in `ui/components/Settings.svelte` (`window.open(u, 'amc-editor')?.focus()`); `target="_blank"` links in `ui/lib/markdown.ts`, `ui/lib/actions.ts`, `ui/components/ChatView.svelte`, `ui/components/Settings.svelte`, `ui/components/RailMain.svelte`, `ui/components/PuckModelPicker.svelte`, `ui/components/ModelPicker.svelte` and `ui/components/UsageBanner.svelte`. A WKWebView opens no new window unless the app handles it, and WebView2 opens its own popup by default (I). Each shell must send outside URLs to the default browser and open the editor as an app window (see [intent, The shell boundary](intent-and-direction.md#packaging-decided-2026-11-29)).
- **Copy and paste keys need an Edit menu in the Mac shell:** the page itself is fine, but in an AppKit app Cmd+C, V, X, A and Z reach a web view through the app's main menu (I). Covers paste in `ui/components/Composer.svelte` and the Shaper panel (now `shaper/ui/ShaperPanel.svelte`, set aside).
- **Done in the Mac shell (2026-11-29, `shell/mac`), with no change to `ui/`:** the shell requires macOS 26.2 or later, so auto-grow needs no fallback; it sends outside links and `window.open` to the default browser and opens the editor as an app window; it has an Edit menu. It also handles the file picker (`ui/components/Composer.svelte`), `confirm` (`ui/components/ShaperPanel.svelte`) and `alert`, which a WKWebView ignores unless the app handles them (O, code). Each was checked in the app on the Studio (outside links, a same-origin app window, Cmd+A, C, X, V and Z, auto-grow): see the verification record, section "Mac shell" ([intent, Swift Mac shell](intent-and-direction.md#using-it-day-to-day-plan-2026-11-29)).

**Looks different, decide when the wrapper exists:**
- **Monospace font differs between engines on the same Mac:** only Safari supports `ui-monospace` (D), so the Mac shell shows SF Mono while Chrome on the Mac shows Menlo. Windows entries: done in the type and icon pass (2026-11-29): `--mono` now adds `'Cascadia Mono', Consolas` and `--font` adds `'Segoe UI Variable Text', 'Segoe UI', system-ui` (`ui/app.css`; [design system, Type scale](design-system.md#type-scale)).
- **Mac-only key labels:** "⌘B" in `ui/components/CueView.svelte` (the Work button's title), "⌘-click" in `ui/components/ChatView.svelte`. The handlers already accept Ctrl as well as Cmd (`ui/App.svelte`, `ui/components/Composer.svelte`, `ui/components/ChatView.svelte`), so only the labels need a per-platform form.
- **Scrollbars:** macOS hides scrollbars until you scroll; Windows usually shows them and they take width (I). No `scrollbar-gutter` exists; the only scrollbar styling hides the outline list's scrollbar (`ui/components/Outline.svelte`), and the dialog note in `ui/components/ChatView.svelte` already avoids relying on a hidden scrollbar. Check the sidebar's flush rows and its 312px width on Windows.
- **`-webkit-font-smoothing: antialiased`** in `ui/app.css` has an effect only on macOS. Harmless.

**Checked, no difference expected (D, current Safari and Chromium):** `light-dark()` and `color-scheme` (`ui/app.css`, Safari 17.5+), `:has()` (`ui/components/NewChat.svelte`), `<dialog>` with `showModal` and `::backdrop` (`ui/components/Modal.svelte`, `ui/components/Dialogs.svelte`), `ResizeObserver` (`ui/components/ChatView.svelte`), `navigator.clipboard.writeText` after a click (`ui/lib/actions.ts`; `127.0.0.1` is a secure origin), and `summary` markers, which the CSS hides both ways (`list-style: none` and `::-webkit-details-marker`, `ui/components/ChatView.svelte`). The UI uses no popover, anchor positioning, view transitions or Notification API. `getUserMedia` (through Pipecat's client), `enumerateDevices` and `setSinkId` came with Puck voice (`ui/lib/voice.svelte.ts`, 2026-11-30) and were checked in the Mac app's WebKit and in Chromium (verification record, section 33).

**Still to test in WebKit, now that the shell exists (I; the shell checks covered text copy and paste, not these):** pasting an image into a composer (`clipboardData.files`), dragging a file from Finder into a composer (`ui/components/Composer.svelte`), and the Shaper picker reading the preview frame (same origin, so it should work).

## Parity gap check (2026-11-29)

Which gaps between the client and Amp's Mac app block calling the parity work done. Areas: the sidebar, chats and the message box, the model menu, Puck's screen, thread display, Spaces and project management. Proof: the verification record, section "Parity gap check".

**Parity done means (written before the check):** for every action in Amp's Mac app in those areas, the client does it, sends you to Amp's page for it (a recorded Open in Amp), or the gap is one of: not possible in Amp through the client's token; an already-decided later item (thread search, multiplayer, keyboard shortcuts, dictation, the rail, the Mac shell); a recorded Not planned. No other gap stays open.

**Small or large:** small fits in one existing component or route, in about 100 changed lines, with no untested Amp route and no choice the docs do not already make; it was closed. Anything else is large: reported, not built.

**How Amp was compared:** the Mac was locked during the check, so Amp's windows could not be opened or captured (O: `CGSSessionScreenIsLocked`; the Window menu opened no window). The comparison used captures of Amp's Mac app taken earlier the same day (the rail proposal's and the rendering parity threads'), an Accessibility read of Amp's menus, and Amp's own bundle (`PuckTranscriptEngine.js`). Things visible only in a live Amp window (hover actions on messages, what the outline button lists) were not checked.

| Gap | Class | Result |
| --- | --- | --- |
| Back and Forward (Amp's ← → buttons) | Small | Closed: each view adds a history entry |
| Jump to the bottom, with a dot for new output (Amp's ↓ button) | Small | Closed |
| Space posts: reactions, "edited", the "New" divider | Small | Closed: shown, not made |
| Tabs (several chats in one window) | Large | Decided: waits for the Mac shell. Live look: tabs belong to each window; a Space opens its child threads as tabs; + lists recent threads and artifacts. No Amp route needed |
| Outline button beside the jump button | Large (Small after the live look) | Live look: "Open Conversation Outline" lists your prompts (first line, time, author, unread-mention mark) and jumps to one. Closed: built 2026-11-29, build 0b5e235 (same entries as Amp's for the same chats; proof, section "Outline button") |
| Need You and Running in the sidebar | Large | Live look and Amp's code: running, error, unread and "waiting on input" (status newer than your last message, your thread) are in `listSidebarRecentThreads` (O), except error, which was not seen (I); pending dialogs only per thread. Amp counts one Need You row per Space, with child threads rolled into their Space: its filter showed 3 Spaces (O); the full rule is not reproduced (I). Decided: waits; the owner comes back to it. 2026-11-30: the token reads Amp's user feed (`getThreadStatuses`, and Amp's app listens for `threadStatusUpdated`), so a Need You mark could take pushed changes in place of polling |
| React to and edit Space posts; images in posts | Large | Schemas confirmed in Amp's web code (`client_edit_space_chat_message {messageId, content}`, `client_set_space_chat_reaction {messageId, reaction, active}`), still untested with the token. Images already show. Decided: deferred to later; does not block parity |
| Import Threads | Large | Route found: Amp's window runs the CLI's `amp threads import` (Codex, Claude Code, Cursor, Devin, OpenCode, Pi, Conductor). Decided: stays in Amp's app (one-time job) |
| Space rename; moving a chat into a project; changing Puck's model | Not possible in Amp | Through the token; Puck's model links to Amp's settings |
| Search, @ mentions, Live Now, dictation (mic), keyboard shortcuts, New Window and New Puck Window | Decided later or Not planned | Backlog, except New Window and New Puck Window, which have none |
| Share, Views and the right pane (Files), Huddle, Desktop | Not planned or Open in Amp | Backlog |

**Verdict at the check (before the owner's decisions):** parity is not done by this definition. Five large gaps remain. After the live look (below), none needs a route search: four need the owner's choice (tabs, the outline, Import Threads, and a Need You mark against the decided sidebar grouping), and the Space post writes also need one test on a throwaway Space. If he marks the rest Not planned, parity is done. Parity is done when the outline ships.

**Parity done (2026-11-29):** the outline button shipped (build 0b5e235). The owner's decisions: tabs wait for the Mac shell (built 2026-11-29; tabs are now a backlog Idea); the outline button is built; Space post editing and reactions are deferred to later and do not block parity; Import Threads stays in Amp's app; Need You and Running wait, and he comes back to them; Space chats keep the current rule (chats a Space started stay inside the Space, and the Space does not open like a folder in the sidebar; the proposal under Client build 2, Sidebar, is not adopted); icons keep the current stroke weight. Every gap in the table is now closed, decided later, or left to Amp's app, as the definition above requires.

**Live look and read-in (2026-11-29, Mac unlocked):** the five large gaps were looked at live in Amp's Mac app and web app (window captures without the mouse, one Accessibility click for Import Threads, the test browser for hovers and menus). The rows above now hold the results. Each gap's explanation, screenshots, cost and recommendation are in the Parity decisions read-in. The Mac shell was to start when the outline button shipped; both were built that day ([intent, Using it day to day](intent-and-direction.md#using-it-day-to-day)). Also found: Space posts have a Comment button, a new Idea row. The Puck pin report (3 in Amp's Mac app, 2 in the client) was Amp's Mac window showing a pin the server did not have; a reload fixed it (O). Why it had that pin is not known (I).

## Install and update (built 2026-11-30)

**Decided (2026-11-30):** the client is not published for download. Anyone clones the repo onto a Mac, runs `pnpm mac:install` once and later `pnpm mac:update` ([README](../README.md)). Each copy follows its own `origin/main`.

- `pnpm mac:install` (`scripts/mac.sh`): checks the tools first (macOS 26.2, the Command Line Tools, Node 22.12 or 20.19 and later in 20.x as Vite 8 needs, pnpm, the `amp` CLI and its sign-in, Git access to `origin`) and stops before any change when one is missing. Then `pnpm install`, `pnpm install-app` (cloning the live checkout from this checkout's `origin`), `pnpm shell:mac`, and it opens the app, which owns the jobs from then on. It waits up to 60 s until the server job runs and `/api/health` answers, and fails otherwise. Safe to run again (O).
- `pnpm mac:update`: refuses unless the checkout is on `main`, fast-forwards it from `origin`, then runs the pulled script's install steps; it quits the app (only the app itself, not a `--no-helper` window), which stops the helper, and opens it again. The helper's own updates already cover the UI and server, so this covers the launcher, the job files and the Mac app; the sidebar's foot says when a version needs it (O).
- **Test copies:** `AMC_INSTANCE` gives a copy its own job labels, home (`~/.amp-malleable-client-<instance>` by default), app name, bundle ID and app folder (`<home>/Applications`); the app gets it from `LSEnvironment`. It needs its own `AMC_LIVE_PORT` and `AMC_RUNNER_ID`. Test copies answer the Mac runner question in advance (`settings.json`). `pnpm test:mac-install` proves both commands with two such copies (`testa`, `testb`), then the lifecycle on one (a killed runner and a killed helper come back; a quit, or SIGTERM, stops every job and the app; opening it starts them; a `kill -9` of the app stops every job and closes the port within 3 s, with PID reuse, missing identity files, a watcher crash, reinstall after force-quit and immediate reopens), and checks that the usual copy did not change: its health, runner process, job owners, job files, launcher, Mac app files and app processes, and its server process unless a push deployed (O, 2026-11-30, the Studio, 24 of 24: proof; with the lifecycle, 31 of 31, section 34; with the force-quit checks, 48 of 48: verification record, section 36). Previews of a test copy keep its instance. The last-good launcher (`launch-last-good.command`) still assumes the usual home and port 4316; it runs only by hand.

**Later, only for a download (notes, not planned):** a release channel (tags) in place of `main`, with an "Update available" notice that runs the existing deploy; for the Mac app, Developer ID signing and notarization (99 USD a year, D, Apple) and a feed such as Sparkle 2 (D, Sparkle docs). A copy someone has shaped would take an update as a merge (Shaper's maker update).

## Build results

**Force-quit watch (2026-11-30):** design and reasons in [intent, Lifecycle](intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30); its tests are in Test copies above.

**Where things are:** code in this repo (`server/` and `ui/` for the Amp client, `shaper/` for the Shaper core, `scripts/build.mjs`). On the Mac, everything outside Git is under `~/.amp-malleable-client/`: `live/` (live checkout), `drafts/`, `builds/` (`current`, `last-good`), `state/` (see "What the client keeps outside Amp"), `logs/`, `launchd/` (the job files), `launcher.mjs` (copied by `pnpm install-app`), `uploads/` (attachments for `--attach`, never removed). The Mac app is `~/Applications/Amp Client.app`, from `shell/mac`. Install or repair both with `pnpm mac:install`, update with `pnpm mac:update` (Install and update); the steps alone are `pnpm install-app` (helper) and `pnpm shell:mac` (app). Live app: http://127.0.0.1:4317/. Last-good: `~/.amp-malleable-client/builds/last-good/launch-last-good.command` (port 4316, no Shaper or deploys).

**Choices made while building:**
- Supervisor: launchd user agents, one each for the server (through the launcher), the runner (`amp --no-tui --no-serve-cwd --runner-id amc-<LocalHostName>`), each preview, and Puck voice (`com.amp-malleable-client.voice`, port 4319, started on the first call). The Mac app starts the server job when it opens and stops every job when it quits (since 2026-11-30; before, the server and runner were its login items). The server starts the runner, and the voice process exits when its last call ends ([intent, Lifecycle](intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30)).
- Token: the order the server reads it in is in [intent, Each Mac runs its own copy](intent-and-direction.md#each-mac-runs-its-own-copy).
- A draft's engine is chosen when the draft starts (Claude by default) and can change when the agent is idle.
- A ship or catch-up gives the agent one fix turn per kind (conflict, checks). If it still fails, the ship stops and the draft goes back to `open` (decided 2026-11-28).
- Live mode serves the UI from `builds/current`, so a UI-only deploy needs no restart; the page reloads only when the built UI changed (see Deploy, "Reload only when the UI changed"). A server change (the new `server.mjs` differs byte for byte from the running one, or `package.json` or the lockfile changed) makes the server exit, and the launcher starts it from the new build. Builds are byte-identical when only docs change (O). What prune keeps is under Deploy, "The launcher".
- Markdown rendering strips Amp's `<suggested-replies>` block (`ui/lib/markdown.ts`); regular chats show it as reply buttons.
- Updates check `origin` on the schedule in Settings > Updates (every 30 s before 2026-11-30). The bundled server is `server.mjs` (esbuild); `vite` stays external.

**Observed (O):**
- Chat client: list, open, live streaming, send, queue while working, remove queued, interrupt, answer a `ui.select` dialog, new orb chat, mark read. Full smoke test (`pnpm smoke --full`) passes.
- New draft: worktree plus `pnpm install` 0.7 s; preview under launchd 7.6 s to first answer (1.9 s when started by hand in Part B; launchd start-up and Vite's first optimize add the rest). One small request: 68 s from send to snapshot.
- A new runner registers with Amp only after its first folder is added; `amp -x --executor runner:<id>` before that fails with "No connected runner". The retired Amp agent adapter retried for 30 s; New Chat on the Mac does not retry, because it starts only in a folder the runner already serves.
- Ship of a clean draft: snapshot, merge `main` in, checks, `--no-ff` merge, push, folder removed, deploy, reload: about 8 s plus the build.
- Ship with a conflict and a type error: the agent resolved the conflict, the checks caught the type error, the agent fixed it, and the ship finished. Every fix is a snapshot on `main`'s history.
- A ship and pushes from another checkout can race on `main`. The other checkout's push was rejected; it fetched and rebased its own unpushed commits. A ship's rejected push follows the retry rule in "Ship".
- Discard while the agent worked: interrupt, snapshot with `Shaper-Interrupted: true`, push. The interrupted tool kept writing on the runner for about 12 s after the turn ended, so Git refused to remove the folder ("Folder not removed", Retry worked). Discard now waits until the folder is quiet for 3 s.
- Restart: a turn that ended while the server was stopped got its snapshot about 2 s after the server came back. A queued request survived a server-change restart.
- Last-good launcher: serves the chat list on port 4316 with Shaper off.

- With the `shaper/` core (2026-11-28): `pnpm smoke --full` passes; a forced socket drop mid-request reconnected and succeeded on the retry; a real ship through Shaper wrote `shaper/ledger/d-20261128-1.md` (the agent filled What, Why, How to check), merged, deployed, and archived the draft chat with label `shipped`.

- Step 7, on a copy of the live setup (its own app home and a bare origin): a draft started on Claude (`claude-opus-5-5`, on the Max plan, no API key), switched to Codex (`gpt-6.2-sol`, ChatGPT Pro plan), and Codex named the first request, which it could know only from our record. Each turn got its snapshot. The ship ran the ledger turn on Codex, the checks, the merge and the deploy; the chat meta was marked closed. Interrupt ends a Codex turn as `interrupted`. The Claude gate denied a `git push` and a write outside the folder (O).
- Live app, 2026-11-28, in a headed browser with a real mouse: the editor picker highlighted the hovered element (the box matched its bounds), the click added it as a chip, and the element context reached the draft's chat record. Human-only dialogs and `ui.confirm` answered by mouse in the client worked (Yes and No).
- Picker, 2026-11-28 (build 5a90dd9): a pick inside an SVG icon now resolves to the button or link around it (before, the UI pass's icon buttons made it pick the `path`) (O).
- A bundled build loads the Claude Agent SDK from `node_modules` (external in esbuild; each build folder links `node_modules` to its checkout's), because the SDK ships a native binary per platform.

**Not yet verified:** a restart while an engine turn runs (the turn should end and get its snapshot at start); the in-UI loop timer (request to first hot update) is wired but has not logged a value; a preview server change with "Restart Preview".

### Chat load speed (2026-11-28)

Measured in headless Chromium on the live app, before (`e71031d`) and after (`1313ca9`), against Amp's web app in the same browser with Amp.app's session (Amp.app's own web view could not be timed). Chats of 161, 390 and 724 messages. Full table and checks: timings and proof.

- **Cause (O):** `client_resume {version:0}` replays the whole history before anything shows: 0.8-7.1 s for these chats, up to 2.2 MB. Amp's web app resumes from the thread's version instead.
- **First message, chat not loaded by the server:** 0.9-4.8 s before; 50-220 ms after. Full history 0.1-0.9 s after, or up to 2.2 s the first time a long chat opens after a server start.
- **Against Amp:** a page open shows the first message about 10 times sooner than Amp's web app (1.3-1.6 s). A click on a loaded chat is 50-140 ms here, about 20 ms in Amp (its browser cache).
- **Hover prefetch (120 ms rest):** helps the full history (390 messages: 880 → 274 ms after a 300 ms hover), not the first message.
- **Checks:** 7 chats gave the same messages and fields as the full replay; every timed open ended at the bottom; live updates and a server restart recovered.

## Build order

1. **Spikes:** the checks above. Done.
2. **Server (done):** token from the Keychain; supervisor and the runner under it (new chats on the Mac need it in step 3); check whether a private list call carries the started-by signal; adapters for list, read, send, stream, interrupt, dialogs, new chat, mark read, label, archive; smoke test.
3. **Chat client (done):** list, open, send, live output, dialogs, new chat. Built with Amp's app, because Shaper did not exist yet.
4. **Live app and preview (done):** live checkout, draft records and folders, dev server, proxy, preview frame, last-good launcher.
5. **Shaper loop (done):** new draft, draft switcher and list, composer and picker, snapshots, preview stop and restart, ship, catch-up, deploy, discard.
6. **Use it (parked with Shaper, 2026-11-28):** shape the client, and Shaper, with Shaper; measure the loop; then the cloud comparison run.
7. **Engines (done 2026-11-28),** in this order:
   1. **Chat record** in the workbench's own format: the chat no longer lives only in Amp, so any engine can resume a draft from it.
   2. **Claude Agent SDK adapter** behind the agent seam: our agent runs on the owner's Claude plan, the subscription-first route.
   3. **Codex app server adapter** and the switch at a turn boundary: a second engine proves the seam is engine-neutral and keeps a vendor change cheap.
   4. **Retire the Amp agent adapter** once both engines run the loop end to end: Shaper then no longer depends on Amp.
