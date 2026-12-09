# Cue: intent and direction

What Cue is for, the decisions behind its design, and how it is built. The [README](../README.md) gives the short version. Decisions are marked decided, leaning or open; claims about Amp are marked D (documented), O (observed) or I (inferred or untested). The earlier day-by-day decision log, including the pause, recovery and review rounds, is in the private archive repository.

## Goal

- Give one person a better way to direct and stay oriented across many streams of AI work: a personal coordinator that sits between them and the agents, takes the coordination off them, and brings them one decision at a time.
- Run it as a full client for [Amp](https://ampcode.com), so the coordinator works across real Amp chats, Spaces and projects. Amp's own apps stay usable beside it.
- Learn the edges quickly without getting painted into a corner. The design ideas don't depend on Amp; the client does, for now.

## Principles

- **Reach Amp through the routes in [Amp routes](amp-routes.md) and the [capability map](capability-map.md):** supported routes first; private calls behind one adapter per capability, each with its fallback.
- **Don't rebuild what Amp's pages do well.** Hand off to Amp's pages for Space settings and members, Huddle, Desktop, billing and settings.
- **Settings:** the main way to change them is asking an agent. Amp's settings pages are the explicit view, through each setting's deep link. No rebuilt settings screens.
- **Smoke test** the private calls after each Amp CLI update (`pnpm smoke --full`).

## Cue design

The design source is a private prototype (commit `57761c4`), with its decisions and readout-writing notes. The original [design brief and diagram](design/personal-coordinator/README.md) are kept unchanged. This section owns the current decisions.

**Product (decided).** Cue is the app; Puck, Amp's personal agent, is its coordinator. Arrival, current subjects and direction come first. Projects, Spaces and chats are secondary Work infrastructure, reached through the Work drawer ([Navigation](#navigation-decided-2026-12-08)). The client keeps its project management, rename, rich conversation and settings functions.

### Navigation (decided 2026-12-08)

- **Rail:** Home, Boxes and Settings, with a quieter Work below Boxes (and Demo States for developers), and no unread dot: Home almost always has something waiting, so a dot there says nothing. Home always opens Cue's Home. Boxes is separate from directing work, so it has its own page with its own list, and no sidebar.
- **Home** is where the work comes to you: asks, What's in Play and the box that talks to Puck. Puck is not a place in the navigation. You reach it by writing or talking on Home, and a send goes to its conversation.
- **Work** is the full list, kept secondary as in the prototype: a temporary drawer beside the rail, opened by Home's Work button (left of What's in Play), a quieter Work icon in the rail below Boxes (added 2026-12-08 at Clayton's request), a chat's or Space's header button, or ⌘B from any view. Picking something, Escape, a click outside or the close button closes it. It never docks, and the rail never opens it on hover.
- **What Work holds:** Pinned, Projects (each with its Spaces and chats), No Project (Spaces, then chats outside any project). Schedules show on the chat or Space they wake, not as a group ([build plan, Schedules on their work](build-plan.md#schedules-on-their-work-2026-12-08)). It has no Puck row and no New Chat row. New direction starts on Home. A new chat in a project starts from that project's row, and the No Project heading adds a Space. Rename, archive and other menus stay on each row.
- **Work from a chat or Space (decided 2026-12-08):** a quiet Work icon at the right of a chat's header, and at the right of a Space's list header, opens the same drawer.
- **A Space (decided 2026-12-08):** a Space reads as your conversation with its coordinator, with no label of its own (Amp calls it Posts). The Space's name heads its list of threads, where "Chats" was, and picking it opens that conversation. Picking a thread puts that thread in the main header. The coordinator's full transcript is not a view of its own: **Activity Log** in the ⋯ menu, with the line "Everything the coordinator did behind the conversation: reports from threads, tools it used, notes.", shows it in place of the conversation, with Back to Conversation in the header.

**Home and attention (decided).** Needs You holds actual asks, not unread activity. At most three pressing asks get prominence: work explicitly blocked by the answer, or a real external due date within three days. Further pressing asks lead the smaller rows; other asks follow. Order communicates priority. Done holds outcomes, including explicit partial outcomes, not sends or progress. What's in Play shows priorities, running work, open asks, parked concerns and earlier directions. New reports don't replace the current subject, evidence, draft, scroll or focus. Coming back after time away brings back due parked work and unresolved concerns, not a firehose. Age never resolves an ask.

**Words and identity (decided).** Every readout separates project, work item and current question. One work item has at most one current ask. A title or Amp's waiting flag is not a question or proof of a blocker. Dates need an external source. Recommendations need an inspectable reason.

### Direction and receipts

- **A reply reads as one sent message (decided 2026-12-09).** A reply sent as written to the work that asked shows once: its words, then one quiet line with the time, the work and its receipt (Sending…, Received). No quote of it and no toast. A split to several pieces of work, or one whose words were edited, shows each leg with its own words and receipt. Send a Correction writes a correction that goes to the same work as a new message after the first; the first is never changed. Only the newest reply offers it (2026-12-09): a newer reply or correction takes its place. While a reply waits to go, Don't Send sits on its status line, so nothing moves when it goes. The ask page's box has no model menu, because a reply goes to the asking work, which keeps its own model.
- **A settled ask is read-only (decided 2026-12-09).** Opened from Done, an ask says "Done" where its due date or blocker would be, and one line says when and how it ended ("Done today · You replied in its work."). It offers See Evidence and Open Work only: the helper refuses parking, answering or correcting a resolved ask, so Not Now, Not Right? and Send a Correction are gone, and its box is Puck's, as on Home.
- **Decided (no model since 2026-12-08).** Direction on an ask goes, word for word, straight to the work that asked, with its own receipt. No model splits or rewrites it: the receiving agent takes its own part. To reach more work, the More menu's Send to More Work shows every piece of work with an open ask, each with the same words, in an editable preview; the person leaves out or trims legs, then sends, to at most 8 at once. A correction goes the same way. Cue no longer flags consequential direction for review on its own: the words are the person's, sent where they chose. Each leg has immutable sent text, destination, message ID and its own delivery state. Only uncertain legs are rechecked; confirmed delivery is never replayed. Lack of a receipt is not proof of non-delivery. A correction after sending is a new direction, not rewritten history.
- **Live sending (decided 2026-12-08; O, real account).** Direction goes only to a work conversation the account owns, never to Puck, a Space or an archived thread. Each leg is a user message carrying the journal's message ID. A send re-reads only the asks it depends on, and one read of a thread's history serves every source in it and every step of a send for 15 seconds, because Amp limits repeated full reads of one thread. Amp may not list a message the moment it accepts it, so the receipt looks twice, at 5 and 20 seconds. Catch-up shows Puck only legs the work received. Finished, Not Confirmed and queued legs to work that is archived or gone block nothing else; a queued one shows "Waiting: work archived or unavailable" and can be cancelled. `AMC_CUE_SENDING=0` turns sending off.
- **Known limits.** Evidence, and a queued leg's archive status, can be up to 15 seconds old at send. A refused read before a leg is claimed leaves it queued until a later refresh. A failure of the send itself leaves the leg Not Confirmed: it is never resent, and later legs to that work wait. In a long work thread, each receipt look is a full read. The server does not require a plan before a send (leaning): the route is owner-only, and every leg is still checked against open work and current evidence.
- **Mark Not Sent (decided 2026-12-08).** Check Again on a Not Confirmed leg reads that work's queue and its whole history. The queue comes from the snapshot Amp sends when a work thread's socket resumes (O); with no snapshot, Cue refuses. A message queued, or taken from the queue for a turn, counts as on its way, and a look that sees it restarts the wait (from that look, not from when the message left the queue). Cue offers Mark Not Sent only after 10 minutes have passed since the leg became Not Confirmed or a look last saw it on its way, and then two looks at least 2 minutes apart both find the words in neither place. The second look catches a message that left the queue between looks and is listed late. Amp was seen to list a message about a minute late (O); the rest of the margin covers a timed-out send that Amp processes late, whose bound is unknown (I). Clicking it reads again and changes the leg to Not Sent only if the words are still absent; it is never sent again, and later legs to that work go. A failed read is never taken as absence, and any match in the history counts as Received. Words the person removed with edit and rerun in Amp read as absent. Only Cue's journal has this step; the coordinator's keeps the rule that an uncertain operation only reconciles. Each look is about two full reads of the work, so on a long thread Amp's read limit can refuse it; it then changes nothing.

### Evidence and work

See Evidence opens a short summary beside the ask: what changed, the readout, the question, what waits on it, any due date, how long it has been open, the sources and the directions given so far. Each source opens its full transcript one step deeper in the same sheet, with the source message marked (a rule and "Source message") and ‹ Evidence where the heading was. The transcript has no Inspect Source Message link: it moved the marked source to whatever reply was clicked. Times on the ask and its evidence read in day words to the minute, such as "Today, 5:39 AM" (2026-12-09). Closing restores the same draft, selection, scroll and focus. On narrow screens the evidence names where it returns to. Changed evidence holds old answers until Review Update; it never silently rewrites the question or sends a stale draft. Only Open Work changes where a reply goes; its composer has a separate draft, and Back names the Cue subject.

### Producing asks

Asks come from Amp's own "waiting on you" flag first (decided 2026-12-08, replacing Puck reading every report since 2026-12-07). Catch-up runs automatically, with no button, and looks only at work that finished since its last look. Its check is Amp's thread list, with no model call ([Amp routes](amp-routes.md), Cue catch-up).

- **Flagged work is an ask, with no model.** A thread counts as waiting, as Amp's app counts it, when its waiting flag was set after the person's last message. The ask's question is the reply's closing question, else Amp's status text; its summary is the reply's opening paragraph; its subject is the thread title. It states no blocker and no due date. A message from the person, or a Cue direction, makes the flag stale until the work sets it again. A later flag on work with an open ask revises that ask, for review; on work without one, it is a new ask. A failed Puck reading never holds flagged asks back: they are written first.
- **Finished work without the flag gets one Puck reading.** The flag misses real asks: on the owner's account (O, 2026-12-08), it covered 3 of 11 open asks. 2 misses came from idle threads that asked without setting it; 4 were threads still running; 3 were no longer in Amp's recent list. A closing question mark misses them too: 3 of the 12 asks Puck had found ask for a decision in plain sentences ("Four decisions there wait on Clayton"), with no flag and no "?". So every finished reply without the flag goes to Puck, which says whether it asks the person something. Each reading is a new Puck conversation titled "Cue (background)", archived as soon as it answers or fails, so Puck never re-reads earlier readings and the conversations leave Amp's and Cue's Puck lists. A reading holds at most 60,000 characters of report text. Puck gets only the end of each report, its last 4,000 characters from a paragraph start where there is one, without its suggested replies, because a report states what it needs from the person at its end; the opening cost tokens and invited asks about settled context (decided 2026-12-08). A reply the person already answered in its work, after it finished, is not read at all and raises no ask. The prompt shows the leg each work thread last received, so a repeated question reads as unanswered rather than unchanged.
- **Asks settle when their work moves on (decided 2026-12-08), with no model call.** At the start of every check, an open ask settles when its work is archived or no longer the person's, or when the person wrote to the work after the reply the ask came from (Amp's last-message time, counted only when Amp names the person as its author, so another person's message in a shared thread settles nothing, and one sent after the person's own leaves the ask open until the work replies or the person resolves it), including while Puck was still reading it; when that reply's time is unknown, after Cue raised the ask. It stays when its source is already the work's newest reply, finished after that message. An ask with a Cue direction, given on it or reaching its work through Send to More Work after the reply it came from, stays until the work replies after it, so its receipts and Send a Correction stay in reach; a leg still on its way also holds it. When the work replied after the person's message, that reply is read afresh, as a new ask if it asks something. A reply that was already a settled ask is never raised again. A settled ask keeps its outcome and its directions, and stays readable in the done list; it does not reopen. Work missing from one Amp reply is treated as unknown, not gone. A failed look skips settling for that check and never blocks new asks. Settling compares Amp's time with Cue's local time, so a large clock skew can delay it, and a Cue clock more than a minute behind Amp's can settle an ask whose direction went out just after its reply (I).
- **An agent that stopped with an error needs the person (decided 2026-12-08), with no model.** Amp's agent state `error` becomes an ask: "It stopped with an error. Retry it, or give it new direction?", with its last status before it stopped, if any, as its summary, and the failed or last reply as its source. Each stop is its own signal, so one stop asks once and a later stop asks again, even on the same reply. The ask settles when the work finishes a new reply after it, or as any ask does. Stops older than a week are left alone, and a thread that fails before its first reply raises no ask, because an ask needs a reply as its source (O 2026-12-08: no thread on the owner's account was in `error`; the case is checked with fakes).
- **Ranking on Home (decided 2026-12-08), with no model.** Open asks go: first those in a project his current priority names (earlier names first) or in work he pinned in Amp; then a due date within 3 days, soonest first; then blocking work, longest waiting first; then the rest, newest first. The first three groups fill the cards and "Now". An ask that arrived since Cue first showed Home on this computer, within the last day, carries a "New" mark until he opens it. Sample Data shows a last visit 3 hours ago, so its two newest asks carry the mark. A new ask never replaces the subject he has open.
- **Finished Since You Looked (decided 2026-12-08), with no model.** Home lists, one line each, his work that finished in the last day, that he has not opened since (Amp's unread), that asks nothing (no waiting flag and no open ask) and that no other thread started (it reports there): the title, its status line, and its linked commits or the time. A line leaves when he opens the work (it opens the work's conversation) or after a day. Amp's list has `linkedCommitCount` but no pull request field (O 2026-12-08, 34 threads), so pull requests are not shown.
- **Check interval (decided 2026-12-08).** Settings > Cue > Check Work Every: 30 seconds, 1 minute (default) or 5 minutes, saved on this computer. Checks run only while Cue is open and its tab visible; nothing runs while it is closed.
- **Known limits.** A question asked only through a dialog (such as a multiple-choice question) is not seen while the dialog is open, because catch-up reads only finished, idle work (I: the thread list shows no dialog). A reading stays in Amp's Puck list for the few seconds until Puck answers. If its archive fails, or a helper restart ends it first (O 2026-12-08: a restart during a reading left one in the owner's Puck list), the helper keeps its ID and archives it before the next reading starts (the next unflagged report; an archive that fails three times is dropped); Cue's own list hides it by its title meanwhile. The old background conversations ("Cue catch-up", "Cue direction planning") were archived on 2026-12-08.

### Continuity and data

- **Continuity (decided).** The person sees one Cue conversation with context by subject. Each subject visit uses a fresh Puck conversation that references earlier visits; the helper keeps that relationship, not a filing hierarchy in Amp. Read-only page loads don't create orphan conversations.
- **Data boundary (O/I).** O: Amp supplies Puck conversations, thread history, project and Space membership and observable waiting and error states. The work read is bounded to 200 threads and can't prove full coverage. I: asks, priorities, subject grouping and timed parking need Cue's own records. The helper keeps them durably (`server/cue-store.ts`), isolated by owner, helper and base, with revision conflict checks, provenance and visible errors rather than silent resets. The operation journal records delivery; a UI record never manufactures a receipt.
- **Puck's avatar (O).** The client shows the avatar from Amp's `puck_avatar` setting. Custom "texture" avatars need a signed-in ampcode.com session, so for those the client shows Amp's classic Puck, as Amp's own fallback does. On Home he is live (decided 2026-12-08): his eyes follow the pointer, his body leans after them, he blinks and he hops when clicked; with reduced motion only his eyes move, without easing, as in Amp. Amp's app draws him in 3D from files only ampcode.com may load, so Cue animates the flat image instead (capability map, Puck findings).

### Themes

Seven themes: Spotlight, Swiss, Editorial, Terminal, Neo-Brutal, Bento and Agenda. Theme and Auto/Light/Dark appearance are separate choices. Each theme supplies shared shape, type and icon tokens, distinct light and dark palettes, reusable part styles and layout choices; stack, board and slots layouts are real structure. Contrast is checked by `pnpm check:theme` and `pnpm check:cue-theme`.

### Voice

Real-time voice is a lead mode. On a Mac, in the Mac app or `pnpm dev`, calls and dictation run on local speech models on an Apple Silicon Mac. When Cue runs from `pnpm dev` on another computer or in an orb, dictation, calls and Read Aloud run in Chrome, on the device. The fixture preview explains that voice is unavailable there. The current contract and its verification limits are in [voice design](voice-input-design.md).

## How the client organizes work

- **Projects** hold Spaces and chats. A chat can live at the project level, without a Space.
- **Spaces** orchestrate persistent work. Most belong to a project; some have none.
- **Chats** can also have no project and no Space.
- **Puck** sits one level higher, across projects and Spaces. In Cue it is the coordinator; it doesn't orchestrate persistent threads itself (Spaces do that).

## Client implications

How what the client builds maps to Amp (the Amp facts are in the [capability map](capability-map.md)).

- A project-level chat is a thread in that project.
- A Space with no project belongs to the workspace, and its threads run in orbs with no repository.
- A chat with no project and no Space is a No Project thread or a Puck chat.
- Amp moves Puck chats unused for 72 hours into an Inactive group. Subject continuity is the client's own logic.
- **Puck route:** returning to older Puck conversations needs the private route, which streams. Puck MCP is the supported fallback; it can start new conversations but can't return to an old one.
- **Desktop:** open Amp's page.
- **Terminal:** a local pty bridge is practical: raw stdin to `client_terminal_input`, output to stdout, SIGWINCH to `client_terminal_resize`, a reauthorize timer, and reconnect on close.

## Using it day to day

- The daily loop is ready: Cue, chats, Puck, Spaces, projects, the rail and the model menu. 39 of the 55 built rows are verified. The 3 partly verified rows: the model picker by account (its out-of-credits states and banners ran only on stubs), the Mac app (a real logout while it is open) and a box's page (no box existed to test). Thirteen rows are Built / No: the Work drawer, the rail, Cue's themes and schedules on their work (checked in the fixture preview only), Cue's asks, direction and startup states (fakes, the fixture preview and one live send test), dictation and calls across composers, the changed Puck voice pipeline, the fixture-only cloud preview, the opt-in coordinator read slice, Settings > Account's signed-in profile and the live Puck on Home (fixture preview only).
- **Updates.** The page reloads only when the built UI changed, and keeps the open view, typed text, folds and scroll. A deploy runs the type check, the read-only smoke test and a start check of the new build before it switches; a failing check keeps the current build. When a new build fails to start twice, the launcher runs the build that most recently started cleanly.
- Private Amp calls can change when Amp updates. Run `pnpm smoke --full` after each CLI update.
- **Keep Amp's app for:** notifications, search, tabs, Import Threads, Desktop, Huddle, settings pages, Space settings, the phone and diffs.
- **Install:** `pnpm mac:install` installs and `pnpm mac:update` updates, as the [README](../README.md) describes. `mac:install` checks the tools and the sign-in before any change, then installs the helper (`server/install.ts`: creates `~/.cue/`, clones the live checkout from this checkout's `origin`, writes the job files, starts the runner, deploys `origin/main`, starts the server) and the Mac app, and opens it.
- **The runner ID** is `amc-` plus the Mac's `LocalHostName`, lowercased. The install writes it into the runner job's plist and the server reads it from there; `AMC_RUNNER_ID` at install overrides it. Two Macs must not share a local hostname.

### Swift Mac shell

- **Open it:** "Cue" in `~/Applications`, or Ctrl+Option+Command+A from any app. Closing the window hides it; quitting it stops the helper too.
- **Build and install:** `pnpm shell:mac` (SwiftPM, Command Line Tools only). It installs `~/Applications/Cue.app`, signed ad hoc for this Mac. Requires macOS 26.2 or later.
- **What it does:** one window with a WKWebView on `http://127.0.0.1:4317/`; it bundles no UI. Edit menu, Back and Forward, Reload, swipe navigation. Links to other origins open in the default browser; same-origin `window.open` opens an app window; other navigation away is blocked. It starts the helper's server job when it opens and stops every job of its copy when it quits ([Lifecycle](#lifecycle-the-app-runs-the-helper-decided-2026-11-30)).
- **Notifications and mic:** macOS asks once for each. The app grants the mic only to its own page.
- **The dev loop:** UI and helper changes deploy from `origin/main` and need no shell rebuild. A change to the shell's Swift code needs `pnpm shell:mac` (or `pnpm mac:update`) on each Mac.

## Lifecycle: the app runs the helper (decided 2026-11-30)

- **The helper and the runner run only while the app is open.** When Cue opens, it starts the server job from its job file, and the server starts the client's runner (`server/runner.ts`). When the app quits (Cmd+Q, the Dock, `kill` or a logout), it stops every job of its copy: server, runner, voice and previews. While the app is open, launchd restarts a job that crashes, and the launcher restarts a crashed server build. Amp's app runs its runner the same way (D, [Mac app docs](https://ampcode.com/docs/apps/mac)).
- **Force-quit watch.** The app writes its pid and process start time to `state/app.pid` before it starts the helper. The launcher checks every second. When that identity is gone, it stops the server and its pending job loaders, unloads this copy's runner, voice and previews, then boots out its own server job. It never stops Amp's app runner. Startup, normal quit, force-quit cleanup and repair share a file lock (`state/app.lock`), so a reopened app can't adopt jobs while they are being removed.
- **Another runner on the same Mac.** Chats on My Mac use Cue's own runner unless Settings > This Mac picks Amp's app runner (`<LocalHostName>-amp-app`). Cue no longer asks on first run when Amp's app runner is live (decided 2026-12-09: the question was friction on a fresh install, and closing it already meant Cue). With Amp's app runner, the client's own runner doesn't run. A chat stays on the runner it started on.
- **Updates: one model.** The helper looks for a new commit on `origin/main` on Check Now (Settings > Updates) and `pnpm mac:update`, and, when Check Every is set to a time, also when it starts and at each interval. A new commit gets the same checks (install, type check, smoke test, build, start check) and is then ready. "Install: Automatically" applies it after the "Apply After" time; "When I Apply" waits for Apply in the sidebar's foot or next to "An update is ready to apply" in Settings > Updates (2026-12-09). Check Every can be Never: then the helper checks only on Check Now or `pnpm mac:update`, not at start either (2026-12-09, for people who don't want Cue reaching GitHub on its own). Defaults for a new copy: When I Apply, Check Every Never, apply after 1 minute, so a copy doesn't reach GitHub or change unless someone asks (Never is the default since 2026-12-09; a copy that saved settings before keeps its saved interval). Nothing updates while the app is closed. When a version changes the Mac app or the launcher, the sidebar says to run `pnpm mac:update`.
- **Voice process.** A call or dictation holds the shared process while it runs, and it stays loaded 10 minutes after the last one, then exits ([voice design](voice-input-design.md#contract)). MLX cache is capped at 0. App quit stops the process. The last 5 calls' logs and recordings are kept.
- **No login items.** One owner per process: login items with `KeepAlive` would make launchd fight an app that stops its jobs on quit. To open the app at login, add it in System Settings > General > Login Items.
- **Gaps:** a browser tab on http://127.0.0.1:4317/ works only while the app is open; a real logout or restart with the app open is not tested.

## Shaper (set aside 2026-12-08)

- **Set aside (decided 2026-12-08):** Shaper is unfinished work in progress, worth keeping, not a feature to switch on. Its code lives together in `shaper/` (`core/`, `adapters/`, `app/` for the server routes and wiring, `ui/` for the editor panel, chat record and element picker, `ledger/`). The app doesn't import or build any of it. Bringing it back is a new decision, with its own wiring into `server/main.ts`, `server/api.ts` and `ui/App.svelte`.
- **Self-update stays in the app:** checks, builds, Apply and the last-good fallback live in `server/deploy.ts` and `server/run.ts`. `shaper/core/run.ts` stays as Shaper's own copy, so `shaper/` stays whole.
- **What it is:** an editing layer inside the client. Its agent shapes the client in a draft of the client's repository; every change can be previewed before it goes live and rolled back after. The loop talks only to four seams (agent, draft store, preview, host), so local drafts don't paint deployed web, mobile or multi-user apps into a corner.
- How it worked: the build plan's [Shaper loop](build-plan.md#shaper-loop-end-to-end). Learnings and rollback for deployed apps: the [Shaper doc](shaper.md).

## Architecture

**Decided:** each Mac runs its own copy of the client locally, wrapped as an app by a thin Swift shell. Development and the fake-data preview run in an Amp Linux orb.

### Terms, in plain words

- **The UI:** what you see and click. It is a web page (Svelte), shown in the Mac app's window or a browser tab.
- **The server (the local helper):** a small Node program on the same Mac (`server/`). It listens only on `127.0.0.1`, so nothing else can reach it (O). A web page can't read the Keychain, run the `amp` command or Git, build and deploy new versions or run a local speech model; the server does those things and the UI asks it.
- **launchd:** macOS's service starter. It runs the server, the client's runner, the voice process and previews as jobs (`server/supervisor.ts`) and restarts a job that crashes.
- **A shell (wrapper):** a small native app with a Dock icon and its own window that shows the UI. The server stays hidden behind it.

### Packaging (decided 2026-11-29)

- **Mac:** a thin Swift shell that shows the same web interface in a WKWebView loading the local server. The UI stays Svelte and the server stays TypeScript.
- **One shared source:** the web interface (`ui/`) and the local helper (`server/`) are the single source for every platform, with one thin wrapper per platform. A later Windows wrapper could use Tauri or WebView2.
- **Platform code stays inside the shell.** The page reaches a shell only through one small contract, `window.amcShell` (version 3): `version`, `platform`, `openExternal(url)`, `openWindow(url)`, `notify({title, body, url?})` and `setBadge(text)`, plus the `amc-shell-shortcut` event. The shell accepts messages only from a main frame on the app's own origin. The page checks the version or the call before using it, and falls back to plain browser behavior, so the client still works in a browser tab.
- **Two parts of the helper are Mac-only today, behind an interface:** the supervisor runs `launchctl` (`server/supervisor.ts`), and the token is read from the Keychain with the `security` command (`server/token.ts`). Another platform needs its own implementation of each.
- **Nothing in the shared code depends on one engine.** The Mac shell runs WebKit; most UI checks run in Chromium. Differences found so far: [build plan, Engine audit](build-plan.md#engine-audit-2026-11-29).
- **Echo cancellation for calls:** the Mac app uses WebKit's, which goes through Apple's voice processing (I). If that isn't enough on speakers, the next step is native voice processing in the shell (`AVAudioEngine` with voice processing on both input and output, D, Apple). Dictation doesn't need it.

### Each Mac runs its own copy

- Each Mac has the same install: the app, its background jobs and its own `~/.cue/` (`~/.amp-malleable-client/` before the 2026-12-08 rename; `pnpm mac:update` moves it once) (live checkout, builds, state, logs). The runner is named `amc-<LocalHostName>`.
- Each copy follows `origin/main`, so a change pushed from anywhere reaches every copy at its next update check while its app is open.
- **Sign-in and the token:** the server reads the token from the Keychain (item `cue` / `access-token`; an item from before the rename, `amp-malleable-client`, is read and copied once), then `AMP_API_KEY`, then the key `amp login` saved in `~/.local/share/amp/secrets.json` (O, `server/token.ts`). When the Keychain item differs from that saved key, the saved key wins and the item is updated. So on each Mac, sign in once with `amp login`. The token never goes into Git.
- **Verified-account mode on the Mac (decided 2026-12-08):** the Mac app's helper runs with `AMC_LOCAL_AUTH=1` (written into the server job by `pnpm install-app`), so Cue's Home opens the person's own saved work. It picks the key once at start, confirms it with Amp and uses only that key until it restarts. Not signed in, or a key Amp can't confirm (such as offline), still starts the helper: health answers, every other call answers `AMP_SIGNED_OUT` (the page's "Sign in to Amp") or `ACCOUNT_ACCESS_UNAVAILABLE` ("Reconnecting to Amp"), and the helper restarts itself once a key appears or every 20 s, never inside the launcher's 10 s start check. While held it also deploys `origin/main` without asking, so a fixed build can still arrive. A refusal mid-session (a revoked key, or `amp login` as someone else) restarts it the same way (O, Mac satellite and orb, 2026-12-08). Installs from before then show the `pnpm mac:update` prompt until it writes the new job files. `pnpm dev` runs the same mode (`scripts/dev.mjs`, which restarts it on exit 0), in its own home `~/.cue-dev`, so it never shares the Mac app's records (2026-12-08).
- **Why a copy on each Mac:** a laptop must work away from a desktop, voice needs the local mic, and no server with a token is exposed on a network.

### Phone (later, not planned)

- Amp's own iOS app covers the phone today (D). The client and Amp's apps share all data, because it lives in Amp.
- An iPhone can't run the `amp` CLI, Git or Node, so a phone version would be a native app showing the same UI and talking to Amp directly, with the token in the phone's Keychain (I). Keep the server's Amp calls behind their adapters (`server/amp/`) so that stays possible.

### Client-only preferences between devices

- Almost everything lives in Amp and is the same everywhere: chats, pins, projects, Spaces, Puck and settings such as model choices (O).
- What the client keeps itself is small and per device: collapsed sidebar groups, typed text, a theme picked in Settings and Cue's local record. The list is in the [build plan, What the client keeps outside Amp](build-plan.md#client-build-2-decided-2026-11-28). No place in Amp syncs these, so per-device differences are accepted.

### Other hosting

- **Always-on isn't needed for the work itself.** Threads run in orbs either way; the client only needs to run while it is used.
- **An Amp Box** could give access from other devices, but adds sign-in and deploy packaging. Avoid patterns that only work on a box.
- **Serverless hosting doesn't fit:** the client needs a real machine to run the CLI and hold connections.

## Two products (decided 2026-11-28)

- This repo holds the Amp client and, set aside in `shaper/`, an agnostic pattern underneath it: a deployable container plus a shaping agent, usable for any software. Details and the split trigger are in the [build plan](build-plan.md#two-products-one-repo-decided-2026-11-28).
- Shaper doesn't need Amp: it has its own agent that runs on vendor engines (the Claude Agent SDK and the Codex app server). Details in the [build plan](build-plan.md#agent-design-decided-2026-11-28); background in [prior art](prior-art.md).

## Open decisions

- Talk mode's visuals: how a call shows a picture, table or diff that speech cannot carry (the first [Talk mode](voice-input-design.md#talk-mode-leaning-2026-12-09) is built without them).
- Backlog ideas, with nothing waiting on an answer ([capability map](capability-map.md)): tabs, a Space's status groups and Space post writes.
- Open P3 items from the last review: raw Amp text when a fresh read fails during a send; the first page read after a helper restart can still fail if Amp rejects it; Leave Out has no undo.
- Longer term (vision, not to build): how end users of published software can shape their own version without it feeling like development, and whether their changes can flow back upstream. See the [Shaper doc](shaper.md).
