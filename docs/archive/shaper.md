# Shaper: learnings and thinking

Status 2026-11-28; Shaper is parked (see [intent](../intent-and-direction.md#shaper-set-aside-2026-12-08)). Decisions of 2026-11-28 (two products in one repo, the four seams, the agent design, the ledger) are in the [build plan](../build-plan.md#two-products-one-repo-decided-2026-11-28). Companions: [intent and direction](../intent-and-direction.md) (what we build and why), [prior art](prior-art.md) (what others teach) and [Amp routes](../amp-routes.md) (how the client reaches Amp).

Marks: **D** documented (vendor docs or CLI help), **O** observed in our test or in the widget code, **I** inferred or untested.

## The idea

- Shaper moves the agent out of the IDE and into the app, as a first-class part of it.
- Its job is to shape and edit the app, not to deliver the app's features.
- First user: the software's owner. Later maybe each user shapes their own version (the pattern: one copy per customer; see [Agent design](../build-plan.md#agent-design-decided-2026-11-28)).
- **Longer-term vision (recorded 2026-11-27, not to build):** end users of published software shape their own version without having to think of it as development. Open questions, no answers yet:
  - How do we give them that power without them breaking things?
  - Can their changes be shared upstream, privately or publicly, and how?

## Decided and leaning

Decisions are in the [build plan](../build-plan.md), and terms in its [Terms](../build-plan.md#terms). Only what lives here:

- **Built into the client,** not Amp's widget (reasons below). Amp's widget baseline is optional, not in v1.
- **Where drafts run depends on who shapes** (direction 2026-11-28). For the maker, a default from context: a local app like this client drafts and previews locally; a web app used by non-developers drafts and previews in the cloud for them. For a maker's customers, drafts always run in an isolated cloud sandbox with test data and no production secrets or data; even the maker's model key stays out, in the workbench service ([where things live](../build-plan.md#agent-design-decided-2026-11-28)). Don't predispose the pattern either way.
- **Shaper shapes itself** (direction 2026-11-27). The live app's agent edits the draft, including the draft's own Shaper. Leave that door open; constrain later if needed. The last-good build is the way back.
- **Shaper is tied to its app's project.** For this client, cue. Draft chats live in the editor, not the chat list.
- **Why not stop at Amp's widget:**
  - Its UX is fixed and sits apart from the product.
  - In our test the box thread showed only the comment text and page URL (O, may be incomplete); the docs say the agent also gets the selected element (D). Ours can send the element, a screenshot, app state, and source hints when available.
  - Only project or box members can send comments (D), so end users shaping their own version would need our own path (I).

## What Amp offers

### Feedback widget (project script)

- One script tag on a site you list as an allowed origin; comments start a thread in the project (D).
- Target: a new orb by default, or a recent thread or Space you pick (D). The thread is yours, as if you started it (D).
- The agent works in an orb on a copy of the repo, not on the live site, so it can't see live data; ship from the thread as usual (D).
- Allowed origins must be `https://`, except `http://localhost`, `127.0.0.1`, `[::1]` on any port (D).
- Who can send: anyone who can start threads in the project. Personal project: only you (D).
- Risk: whoever controls the site can inject hidden instructions into comments (D).

### Portal review widget

- Same widget, built into every orb portal. Comments go to that portal's thread (D), with no picker (O).
- Agent gets "the selected text and page location", plus "the source location when the app can provide one" (D).
- Runner threads on your own machine can share portals too (not Windows), but runner portals can't be made public and have no review button (D).
- Off with `review: false` per service, or header `x-amp-review-widget: off` (D).
- Access: only people who can view the thread, or public for 1 h to 7 days (D).

### What a comment carries

- Widget sends: comment, page URL, viewport, pasted images only (no automatic screenshot), and per element a CSS selector, visible text (max 200 chars), live CSS edits, and source `{file, line, column, component}` when found (O, widget code).
- Source location comes only from Svelte 5 dev builds (`__svelte_meta.loc`) or React (component name; file and line only in dev builds before React 19) (O). A site cannot supply it another way, such as attributes (O). Production builds usually send no file or line (I).
- The docs say only "when the app can provide one" (D) and don't say how; the code shows it means these two detectors (O).
- Our own editor (not Amp's widget) could read `data-source` attributes added by a build plugin, to get file and line in any build (I, untested). Not built yet; see Element context.
- Programmatic handle `window.__ampPortalReview` (`list`, `add`, `send`, …) (O, undocumented).

### Boxes

- An always-on Amp machine for deployed apps; each app gets its own URL (D).
- `amp boxes deploy` builds in the orb or runner, never on the box. Only pushed commits reach it (D).
- If a new release doesn't listen on its port, the box switches back (D). It keeps the live release and the two before it (D). The docs list no command to switch to an older release.
- `--widget` adds the widget. The sender picks New Orb, Box, a recent thread or a Space (O). Docs: "on the box … or in an orb" (D).
- `source: false` ships only build output: box threads work on data, logs and services; code changes go through an orb (D).
- With source, box threads can edit the running code; the app picks it up on restart (D).

### Ship and deploy

- Ship commits, rebases, runs tests and pushes (D), to the base branch or, with Push to Branch, a feature branch (D). It does not deploy (I - the docs never mention deploy).
- CI can run `amp boxes deploy` with a service account key (D); a custom Ship prompt could add it (I).

## What the box test showed (O)

- A comment ("Changes text to Version 2") sent to the box edited the source file only. No install, build or restart; the box agent waited to be asked.
- The release had no `node_modules`, though the docs say dependencies are installed. Install, build and restart took about a minute with one prompt.
- A box edit goes live for everyone who can open the URL (I).
- The next deploy refuses uncommitted or unpushed box edits. With our Amp-hosted repo the box couldn't push (no Git credentials, tried via `exec`), although the docs and the deploy error say to push from the box. Workaround: `git bundle` on the box, `amp boxes cp` to the orb, push from there.
- `source: false` adds an `AGENTS.md` that sends code changes to an orb. Data, logs, restarts worked.

## Where the agent runs

For Shaper's own agent, see [Agent design](../build-plan.md#agent-design-decided-2026-11-28). This section is about Amp's options.

- **Code changes:** in an orb (or runner), reviewed, then shipped (D). This fits our client.
- **Operations** (data, logs, restarts): the box path, an agent on the live server, suits these (D).
- An agent off the server can still reach logs and data, e.g. `amp boxes exec` (D), or a host's log API or managed database (I).
- Serverless hosts can't host a coding agent next to the app; it runs on a durable machine elsewhere (I).
- A bad change can break the client you fix it with - keep a way back that doesn't need the client (agreed; see Rollback).

## Element context (agreed 2026-11-27; built 2026-11-28)

- **Criteria:** starts as a Svelte app, but should work beyond Svelte without over-engineering, and without sending the model more than it needs.
- **Reasoning:** the agent edits source code either way; the question is how much help it needs to find the right spot. A capable model can usually find the code by searching the repo from visible text, component names and route (I). File and line are a shortcut, most useful for data-driven text and components reused in many places (I).
- **Base layer, any web app:** the user's words; the element with its visible text, nearby structure and selector; the page or route; a screenshot or crop when the request is visual; relevant app state when the issue depends on it (not in format v1). On mobile: the view tree plus a screenshot.
- **Optional hints:** framework adapters add source location when available. Svelte dev data (`__svelte_meta.loc`) is the first adapter, at no cost (O). It is a hint; the agent must work without it.
- **Format:** [element context v1](element-context.md).
- **Deciding step:** run the same set of requests with and without the source hint; compare edit accuracy and comment-to-change time. The result decides whether the plugin is worth building.

## Preview, ship, rollback

### Goals

- **Preview:** the tightest loop we can afford. On his own device if it works; cloud is fine if local would need a rebuild per change (e.g. an Electron-style wrapper).
- **Learning:** the preview choice should also teach the general pattern - an agent beside an app that shapes it - beyond this one client.
- **Ship:** a deliberate step that updates the live app: merge to `main`, then deploy automatically.

### How an Amp thread's edits reach a running preview

- **A runner thread on the Mac:** it runs in a directory the runner serves, and can start in its own Git worktree (D). Its edits land on disk, where a local Vite dev server applies them by hot reload, no rebuild (O, about 0.1 s per hot update, [Part B](../build-plan.md#spike-checks-first-build-step)).
- **A thread in an orb:** edits land in the orb. Preview through an orb portal, which carries the dev server's hot-reload socket (D). To reach a dev server on the Mac, changes must come down first: Sync pulls the orb's branch (D), or `amp sync` mirrors live changes (O, hidden CLI). Delay not measured (I).
- **Comments on a local preview:** runner portals have no review button (D). So use our own comment layer, or Amp's project widget on `http://localhost` (an allowed origin, D) sent to a recent thread (I, untested).
- **Wrapper:** an Electron-style shell that loads the dev server URL keeps hot reload for the web content; only changes to the native shell need a rebuild (I).

### Preview setup for this client: local drafts (approved 2026-11-27, built)

- **Approved for our immediate work,** on one condition: it must not paint us into a corner for the broader pattern, where the app may be deployed web, mobile, or multi-user.
- **Guardrails** (design rules; built as the four seams, see [build plan](../build-plan.md#two-products-one-repo-decided-2026-11-28)):
  - **Preview target behind a seam.** Runner, worktree and local dev server are one implementation. An orb portal or a host preview deploy must fit the same slot.
  - **Where the agent runs behind a seam too.** Today our agent on Claude or Codex on the Mac; for a maker's customers, a cloud sandbox per draft. The UI must not read or write local files itself.
  - **One agent seam,** whatever the engine or preview target.
  - **Element context as our own format,** not tied to Svelte dev metadata: the two layers in Element context. Source location is an optional hint from framework adapters. A native app fills the same base layer with a view tree and screenshot.
  - **Ship means merging the draft into `main`, then deploying.** How the merge runs (locally, by Amp's Ship, or a host) is one implementation; deploy and rollback belong to a host adapter.
  - **No single `main` assumption in the data model.** Tie each change to a version or branch, so per-user versions stay possible.
  - **Measure the loop** (comment to visible change), so other targets can be compared later.
- **Most likely corner:** a mobile app has no hot-reload web preview; its loop is a build per change, much slower (I).
- **Cloud comparison (decided 2026-11-27):** after the first local run, run the same loop once through an orb portal, and compare the two, e.g. comment-to-visible-change time.
- **Setup:**
  - **Live app:** the one the owner uses, a local build of `main`.
  - **Preview:** the draft runs in a separate folder (a Git worktree) on its own server with Vite in middleware mode (hot reload); the agent works there.
  - the owner comments in the preview through our own in-app layer, which sends the element context to the draft's chat.
  - **Ship:** a deliberate step that merges the draft into `main`; the live app then builds and reloads automatically.
- **Why:** near-instant loop on his own device (O). A bad edit breaks only the preview, not the client he uses to fix it. Ship becomes an explicit promote step, as in his thinking.
- **Trade-offs:**
  - Needs the Mac on and the Mac app open, which runs the client's server and the draft's preview under launchd (since 2026-11-30, [intent, Lifecycle](../intent-and-direction.md#lifecycle-the-app-runs-the-helper-decided-2026-11-30)).
  - The agent uses the Mac's own files and Git credentials, without an orb's isolation (D); a bad command can touch the Mac (I).
  - Two instances to run, and each draft must catch up with `main` (Catch Up merges it in).
  - No preview from the phone: runner portals are owner-only by default and have no review button (D).
- **Teaches about the pattern:** the comment-to-change loop inside the product; which context (element, source, screenshot, state) makes edits land the first time; how "the app I use" and "the app being shaped" sit side by side; how a promote step feels.
- **Doesn't teach:** cloud preview for someone with no dev machine (likely most future users; the orb-portal run covers part of this); per-user versions; an agent beside a deployed app with live data.

### Rollback (local built; deployed apps not handled)

- **We don't handle deployment for now.**
- **Local Mac client:** nothing is deployed, so rollback means getting back to the last working version:
  - Git: a snapshot commit after every request, kept forever, so there is always a point to return to (decided 2026-11-27; details in the [build plan](../build-plan.md#shaper-loop-end-to-end)). Snapshots cover code only, not Amp data.
  - A way back that doesn't need the client: the last-good build (see [Terms](../build-plan.md#terms)), plus any coding agent in the repo.
- **Deployed apps (general pattern):** the host (e.g. Vercel) owns deploys and rollback. Shaper only asks the host to roll back.
- **Caveats:**
  - **Live edits vs a draft folder:** if the agent edited the running client's files, a bad edit would break it at once (I). With a separate draft folder, the agent edits a copy, so the running live app is safe; the draft's commits undo bad previews (I). Risk returns at ship: a bad merge to `main` reaches the live app on its next rebuild, so the last-good build still matters (I).
  - **Vercel plan limits (verified 2026-11-27):** Hobby can roll back only to the previous production deployment; Pro and Enterprise can roll back to any deployment that was ever aliased to a production domain (D, [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)). On Hobby, `vercel rollback` to an older one fails with "To rollback further than the previous production deployment, upgrade to pro" (D, [vercel rollback](https://vercel.com/docs/cli/rollback)).
  - **After a Vercel rollback, new pushes don't go live** until someone promotes a deployment (`vercel promote`) (D, Vercel). Shaper's ship step must know this, or later fixes silently won't deploy (I).
  - **Credentials:** Shaper needs host access to roll back, e.g. `vercel rollback --token` (D, Vercel), with a role allowed to roll back (Pro: Owner, Member, Developer, or Full Production Deployment permission) (D, Vercel). Anyone who can prompt the agent could then roll back production (I).
- Boxes keep only 3 releases and have no rollback command, so they don't give Vercel-style rollback (I).

## Name

- **Decided 2026-11-27:** **Shaper** is the internal working name. Not a permanent product name.
- Why: it names the job (shape the app) and works for both owner and user.

## Open questions

- Ideas to track and the reconciliation UX: in the build plan, [Decisions after first use](../build-plan.md#decisions-after-first-use-2026-11-28) and [Open items for later](../build-plan.md#open-items-for-later). Background in [prior art](prior-art.md#market).
- For a deployed app: which host, and how Shaper gets scoped credentials for it.
- Whether the source-tagging plugin is worth building (decided by the with/without-hint comparison).
- Does Amp's widget work on our local client at `http://localhost`? Worth trying as the baseline.
- Does the thread get the full payload (selector, source)? Docs say yes for the element (D); our read showed only text and URL (O, unresolved).

## Sources

- Box test thread (2026-11-27)
- Amp docs: [Feedback widget](https://ampcode.com/docs/feedback-widget), [Boxes](https://ampcode.com/docs/boxes), [Portals](https://ampcode.com/docs/orbs/portals), [Shipping](https://ampcode.com/docs/orbs/shipping), [Runners](https://ampcode.com/docs/cli/runners)
- Vercel docs: [Instant Rollback](https://vercel.com/docs/instant-rollback), [vercel rollback](https://vercel.com/docs/cli/rollback)
