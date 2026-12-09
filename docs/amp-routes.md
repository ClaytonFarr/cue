# Amp routes: how Cue calls Amp

Status 2026-12-08. Every call Cue makes to Amp, which of them Amp has published, and why Cue needs the ones it hasn't. Which capability uses which call, and whether Amp's own app has it, is in the [capability map](capability-map.md). Marks: D (documented), O (observed), I (inferred or untested).

## Why Cue uses unpublished calls

Cue is an experiment in a personal coordinator on top of Amp. Amp's published routes, the `amp` CLI and the SDK, start threads, send turns and manage projects, and Cue uses them wherever they do the whole job. A coordinator also needs to follow work as it happens: live output, steering and queued messages, questions an agent asks, Spaces and Puck conversations. Amp's own apps do that through calls Amp has not documented, and Cue uses those same calls.

How Cue treats them:

- **Your account only.** Cue acts as the signed-in person, with their own access token, on their own work. Every call does something the person can also do in Amp's app.
- **Published first.** When Amp publishes a route that covers a job, Cue moves to it. The [open questions](capability-map.md#open-questions) list what we have asked, or will ask, Amp for.
- **Expect breakage.** Amp can change these calls at any time, and that is Amp's right. An Amp update can break Cue until Cue catches up. `pnpm smoke --full` exercises the main calls; run it after an Amp CLI update.
- **No more than needed.** This doc names each call and what Cue uses it for. It leaves out request formats and how the calls were found.

## Routes

The route names (SDK, CLI, API, Agent, Message, Unpublished, App only, Own, None) are defined in the capability map's [How to read it](capability-map.md#how-to-read-it). Cue calls Amp through two of them: the CLI and unpublished calls.

- **CLI:** the `amp` command (D, CLI help). It updates itself.
- **SDK:** `@ampcode/sdk`, which wraps the CLI (D). Cue does not use it.
- **API:** Puck MCP, Amp's documented server at `https://ampcode.com/mcp`; its limits are in the map's [Puck](capability-map.md#puck) findings. The External API v2 (below) refuses the access token. Cue uses neither.
- **Unpublished:** calls Amp's own apps make that Amp has not documented: internal methods, the thread connection Amp's apps use for live output, and a few direct requests. An internal method often refuses with HTTP 200 and `{"ok":false,"error":{"code":…}}` (O 2026-12-08: `thread-not-found`, `rate-limit-exceeded`). Cue reads only the code: `thread-not-found` is gone (404); any other refusal shows as "Amp didn't answer just now." (502). The log gets the method and code, never Amp's message.
- **Agent:** an agent thread calls an Amp tool such as `manage_amp`. Each turn takes about 10-25 s and some model usage.
- **App only:** only Amp's signed-in app or page can do it.

## Calls Cue makes

Every call to Amp in `server/`, with its route and what Cue uses it for. The page itself loads only Puck's avatar thumbnails from `ampcode.com/puck/avatars/`, which need no sign-in; his full image comes through Cue's server. `pnpm check:map` fails when the code makes a call this table does not list, when the table lists a call the code no longer makes, or when a route is not SDK, API, CLI or Unpublished. Cue makes no SDK or API call today.

| Call | Route | What Cue uses it for | Where |
| --- | --- | --- | --- |
| `amp -ox` | CLI | Start a chat in an orb, with or without a project | `server/amp/cli.ts` |
| `amp -x` | CLI | Start a chat on the Mac runner, in a chosen folder | `server/amp/cli.ts` |
| `amp account list` | CLI | The signed-in user's ID | `server/amp/cli.ts` |
| `amp login` | CLI | Sign In with Amp, while signed out or after Couldn't Reconnect: the device link and code it prints without a terminal | `server/sign-in.ts` |
| `amp runner list` | CLI | Find the Mac runner | `server/runner.ts`, `server/install.ts`, smoke test |
| `amp runner dirs list` | CLI | Folders the runner serves (New Chat) | `server/amp/cli.ts`, `server/install.ts` |
| `amp runner dirs add` | CLI | Add a folder to the runner | `server/amp/cli.ts` |
| `amp runner dirs remove` | CLI | Remove a folder from the runner | `server/amp/cli.ts` |
| `amp projects list` | CLI | Projects in Work and in Settings > Archived | `server/sidebar.ts`, `server/api.ts` |
| `amp projects create` | CLI | Add a project | `server/api.ts` |
| `amp projects update` | CLI | Rename a project | `server/api.ts` |
| `amp projects archive` | CLI | Archive or unarchive a project (`archive` or `unarchive`) | `server/api.ts` |
| `amp spaces create` | CLI | New Space without a project | `server/api.ts` |
| `amp threads search` | CLI | Puck conversations (`puck:true archived:false`); with the person's own login, renewing `amp login`'s short-lived session (`archived:false --limit 1`) | `server/sidebar.ts`, `server/account-auth.ts`, `server/token.ts` |
| `amp threads delete` | CLI | Delete the smoke test's throwaway chat | `server/amp/smoke.ts` |
| `amp boxes list` | CLI | The Boxes page | `server/api.ts` |
| `amp config model-providers list` | CLI | Who pays for each model | `server/amp/billing.ts` |
| `listSidebarRecentThreads` | Unpublished | Work: unread, agent state, waiting flag, origin; Cue catch-up's cheap check | `server/amp/internal.ts` |
| `listThreads` | Unpublished | Work, Spaces, Puck, archived lists; who owns a work thread before Cue sends to it; with the CLI's `puck:true` search, your latest Puck conversation, for Puck's model when none is pinned | `server/amp/internal.ts` |
| `getThreadMetadata` | Unpublished | One thread, with the threads it started | `server/amp/internal.ts` |
| `getThreadMessagesPage` | Unpublished | Chat history, latest first; source checks, receipts and catch-up reports; the model of the latest Puck reply (`usage.model`) | `server/amp/internal.ts` |
| `updateThread` | Unpublished | Rename, pin, title a Puck conversation; add a label (smoke test) | `server/amp/internal.ts` |
| `archiveThread` | Unpublished | Archive and unarchive; archive each Cue background reading | `server/amp/internal.ts` |
| `deleteThread` | Unpublished | Delete a chat or Space | `server/amp/internal.ts` |
| `markThreadRead` | Unpublished | Mark read on open | `server/amp/internal.ts` |
| `markThreadUnread` | Unpublished | Mark as Unread | `server/amp/internal.ts` |
| `listAgentModes` | Unpublished | The model menu | `server/amp/internal.ts` |
| `listAutomations` | Unpublished | Schedules on their work | `server/amp/internal.ts` |
| `getAutomation` | Unpublished | One schedule's task | `server/amp/internal.ts` |
| `updateAutomation` | Unpublished | Pause or resume a schedule | `server/amp/internal.ts` |
| `deleteAutomation` | Unpublished | Delete a schedule | `server/amp/internal.ts` |
| `getAgentSettings` | Unpublished | Enter key, steer or queue, suggested replies, theme, Puck's avatar and model | `server/api.ts` |
| `getUserInfo` | Unpublished | Who is signed in (Settings > Account); verifies the owner at start and again after a refused call | `server/api.ts`, `server/account-auth.ts` |
| `POST /api/thread-actors` | Unpublished | A thread WebSocket's token; a new Puck conversation | `server/amp/internal.ts` |
| `GET /user-content/attachments/` | Unpublished | Images in chats, through Cue's server | `server/api.ts` |
| `GET /puck/avatars/` | Unpublished | Puck's avatar image on Home, through Cue's server so the page can find his eyes; no sign-in | `server/puck-avatar.ts` |
| `client_resume` | Unpublished | Live output from the thread's version; the queue for Mark Not Sent | `server/amp/threadSocket.ts` |
| `client_reauthorize` | Unpublished | Keep a thread WebSocket open | `server/amp/threadSocket.ts` |
| `client_append_user_msg` | Unpublished | Send a message, a Cue direction or a Puck reading | `server/amp/threadSocket.ts` |
| `client_steer_queued_msg` | Unpublished | Steer | `server/amp/threadSocket.ts` |
| `client_reorder_queued_msgs` | Unpublished | Move a queued message | `server/amp/threadSocket.ts` |
| `client_remove_queued_msg` | Unpublished | Remove a queued message | `server/amp/threadSocket.ts` |
| `client_cancel` | Unpublished | Interrupt | `server/amp/threadSocket.ts` |
| `client_edit_message` | Unpublished | Edit an earlier message and rerun | `server/amp/threadSocket.ts` |
| `client_post_space_chat_message` | Unpublished | Post to a Space as yourself | `server/amp/threadSocket.ts` |
| `client_update_thread_feature` | Unpublished | Fast speed for the next message | `server/api.ts` |
| `client_retry` | Unpublished | Retry on an out-of-usage banner | `server/api.ts` |
| `executor_plugin_message` | Unpublished | Carries a dialog answer | `server/amp/threadSocket.ts` |
| `plugin.ui.respond` | Unpublished | Answer a dialog | `server/amp/threadSocket.ts` |

## Cue's own calls

These are Cue's local routes. They add no Amp call; each reuses calls in the table above.

**Cue catch-up (decided 2026-12-08: Amp's waiting flag first):** `POST /api/cue/catch-up`, which the page calls when it opens, when the tab becomes visible again and at the interval set in Settings (30 seconds, 1 minute by default, or 5 minutes) while visible. `GET /api/cue/catch-up` answers `{first}`: true until the first check for this account has run, so Home can show that the first look is under way. The check makes no model call: the Work data Cue already reads (`listThreads` and `listSidebarRecentThreads`) gives each work chat's `meta.lastKnownAgentState`, the state and the `messageID` of the last finished turn. A chat whose agent state is `error` is an ask with no model call, keyed by the time of the stop. A chat is new when it is idle and that ID differs from the one saved per owner (`cue-producer-<owner>-watch.json`). Only those chats' newest finished replies are read (`getThreadMessagesPage`, tail). `hasUnreadMessages` is not used: it changes when the person views a thread, not when work finishes.

- Work whose waiting flag (`statusMessage.waitingOnInput`) was set after the person's last message becomes an ask with no model call. Its question is the reply's closing question, else Amp's status text.
- Finished work without the flag goes to a Puck reading: a new Puck conversation titled "Cue (background)" (`POST /api/thread-actors`, `updateThread`), one prompt (`client_append_user_msg`), its reply read from message pages, then archived (`archiveThread`), also when it fails. A reading a restart or a failed archive left behind is archived before the next one starts. One reading holds at most 60,000 characters of report text, and Puck gets only the last 4,000 characters of each report, from a paragraph start where there is one, without its suggested replies. A reply the person already answered in its work (`lastUserMessageAt` after `lastKnownAgentState.updatedAt`, counted only when `lastUserMessageBy` is the thread's creator) is not read. `listSidebarRecentThreads` names the last message's author in `meta.lastUserMessageBy` (O, 2026-12-08: on the owner's account all 29 listed threads with a message named the owner; another author was not observed). A message by anyone else, or with no author, leaves the time unknown. Flagged asks are written before any reading.
- Readings start at most once per 5 minutes; after a failure the gap doubles, up to 80 minutes. The first visit reads only the last 7 days. `server/cue-producer.ts` (`cueCatchUp`, `cueProduce`) validates Puck's JSON strictly and writes through `CueService`. It never sends to the threads it reads. Each reading uses the owner's Amp usage.

**Cue direction (decided 2026-12-08: words sent as written, no model):** `POST /api/cue/direction/plan` returns the person's words unchanged for the work that asked; with `several`, for every piece of work with an open ask, shown first in an editable preview (Send to More Work). A send takes at most 8 pieces of work; more is refused (400). `POST /api/cue/direction` reserves one journal operation per leg (`server/coordinator-journal.ts`; recipient is the work thread, source is the ask's source message), records the words and operation IDs, then sends (`client_append_user_msg` with the journal's message ID). A leg counts as received only when that exact message is in the work's history. `GET /api/cue/directions` joins each leg with its journal state; `POST /api/cue/direction/legs/<op>/(check|cancel|abandon)` checks a leg, cancels an unsent one, or marks a Not Confirmed leg Not Sent.

- Recipients must be work threads the account owns (`listThreads`: creator, not `puck` or `project-puck`). New direction to archived or missing work is refused (409); earlier legs to it block nothing else. The message goes in the work's own agent mode. `AMC_CUE_SENDING=0` turns sending off (501).
- `getThreadMessagesPage` refuses repeated full reads of one thread with `rate-limit-exceeded` ("Too many full reads of this thread. Try again in a minute."; O, about 6 reads in a few seconds). So a send re-reads only the asks it depends on, and one read of a thread's history serves every source in it, and every step of a send, for 15 seconds; a message missing or unfinished in that read gets one more read.
- A just-accepted message was missing from the history on the first read and present a minute later (O). Receipts look twice, at 5 and 20 seconds.
- Mark Not Sent needs proof of absence: the work's queue on a resumed socket (`queued_messages` and the queue events), then every history page. A missing queue snapshot or any failed read changes nothing. It is offered only after 10 minutes and two absent looks at least 2 minutes apart. O, read-only probe: resuming an idle work thread replays `queued_messages` (`{messages: [], openConversationBatchId: null}` when empty); resuming a Puck conversation sent none. Marking a leg Not Sent has not been exercised on the real account.

**Cue knowledge:** `GET /api/cue` returns `{generation, record, staleSources, unavailable}` from the helper's Cue store; `POST /api/cue` takes exactly `{generation, revision, change}`. Each saved source is rechecked through `getThreadMessagesPage`, and each visit through `listThreads`. A plain read waits for Amp only for a source the helper has never checked. A source checked before answers from its last good check, and once that is a minute old it is re-checked behind the read, one source at a time. The last good checks (each source's hash and time, never its text) are saved per owner in `cue-source-checks-<owner>.json` under the helper's state, so the first read after a restart or deploy also answers at once; each saved check is re-checked behind that read; a refused re-check keeps the last good check and is tried again a minute later (dropping it sent the next read to check in line, and Amp's refusal then failed the whole page: O 2026-12-08, "getThreadMessagesPage: 200 request rejected" on Home); one older than 30 days is dropped too. A source Amp reports gone (`thread-not-found`, which Amp sends with HTTP 200 and `ok: false`, O 2026-12-08) drops out of the first read after its re-check (decided 2026-12-08: checking every source in line made one reload on the owner's account wait 18.6 s for its asks, O). Planning and sending still check the sources they depend on first.

**Coordinator (the first home, replaced by Cue; reachable with `?coordinator=1`):** `GET /api/coordinator` composes the Work and Puck reads; `GET /api/coordinator/topics/:id` looks up one Puck conversation (`listThreads {threadIDs:[id], includeArchived:true, limit:1}`). The operation journal's routes (`/api/coordinator/operations`, with acknowledge, cancel and reconcile) need `AMC_COORDINATOR_OPERATIONS=1` and a verified helper; there is deliberately no coordinator dispatch route. Both need a verified helper (`AMC_ACCOUNT_AUTH` or `AMC_LOCAL_AUTH`).

**Account session failures (O, 2026-12-07):** a 401 or 403 from one Amp call, a nonzero CLI exit or a failed socket renewal does not stop the whole account session. The helper first re-reads `getUserInfo` with the same key. Only a 401 or 403 there, or a different or unreadable owner, stops the session; the account helper then exits (code 75) so its supervisor restarts it and verifies the key and owner again. Otherwise that one item fails (404 "Amp refused this item for your account", or 502 for the CLI). Only a stopped session reaches the page as `ACCOUNT_ACCESS_UNAVAILABLE`. The page reloads by itself at most once per outage.

## Credential

- **Use:** the "Legacy Access Token" (`sgamp_…`) in [Settings → Access Tokens](https://ampcode.com/settings/security#access-token). Send it as `Authorization: Bearer`. Anyone who holds it can act as you, including answering human-only dialogs. Rotating it breaks anything that uses the old value.
- **Where Cue reads it on a Mac (`server/token.ts`):** the Keychain item (service `cue`, account `access-token`; before the rename, `amp-malleable-client`, which is copied to the new name on first use), then `AMP_API_KEY`, then the key the Amp CLI saved at login (`~/.local/share/amp/secrets.json`). When the Keychain item differs from the CLI's saved key (after `amp login`), the CLI key wins and the item is updated, without a restart; this applies only to the Keychain, so `AMP_API_KEY` wins over the saved file when there is no item. The token goes to `security -i` on stdin, never on a command line or in a log. The item trusts `/usr/bin/security`, so any process run as the owner can read it, about the same exposure as the CLI's saved file (O).
- **In an orb (`server/account-auth.ts`):** `AMC_ACCOUNT_AUTH=1` uses one named account key after checking its owner through `getUserInfo {}` (`result.id`), with its own CLI home. `AMC_LOCAL_AUTH=1` does the same for a key chosen by the rules above, on a helper that is not a portal: the Mac app's helper and `pnpm dev`. **`amp login`'s session token:** the current CLI saves a short-lived OAuth session token in `secrets.json`, not an `sgamp_` access token, and refuses it in `AMP_API_KEY` ("AMP_API_KEY holds an OAuth session token, which is short-lived") (O, 2026-12-09, the owner's Mac). Cue's handling (decided 2026-12-09; I, tested with a fake CLI only): when Cue's key is the one `amp login` saved, every CLI call runs with the person's own login from the start (their `HOME` and `PATH`, no `AMP_API_KEY`, no other settings), as in Terminal. Before, Cue passed its pinned key in `AMP_API_KEY` from an empty home and fell back to the own login after a refusal; calls in flight at the switch failed, so the first catch-up after each start failed (O, the owner's laptop). The CLI acts as whoever its saved login names, so before each CLI call and each Amp request Cue re-reads the saved token and takes it only if `getUserInfo` names the verified person, and otherwise ends the session. Requests and the CLI use the same key. When Amp refuses the token Cue holds, Cue runs `amp threads search` that way so the CLI renews it, and takes the renewed token on the same check; a start whose saved session expired renews it and restarts within 20 s. An environment key or a Keychain-only key never uses the saved login: it keeps the pinned, isolated CLI and must be an `sgamp_` access token. A file the CLI is rewriting fails only that call; a CLI call that finished after the saved login changed counts only once Amp confirms the same person. That a CLI call renews the saved session is inferred from the CLI's message, not documented. `amp logout` calls `/api/auth/oauth-logout` to revoke the session (I, from the CLI's strings). A changed key needs a restart. The orb's live Cue (`scripts/account-helper.mjs`, service `account-portal`) runs from its own clean checkout of `origin/main` and serves that checkout's built UI (`AMC_UI_DIR`), not Vite, so edits in another checkout never reach it; `scripts/update-live-cue.sh` updates it, building before the restart. Under an environment key, `amp account list` reports an override without a user ID, so it cannot check the owner (O).
- **Scope:** Cue uses the token only for the signed-in person's own account, from a helper they run, on their Mac or in their own orb. It never sends the token anywhere but Amp.
- **Signing in from the page (2026-12-08):** Cue's Sign In with Amp button runs the CLI's own `amp login` in the helper. Run without a terminal, it prints a device link (`https://ampcode.com/auth/cli/device?user_code=…`) and a code to match, then waits for the person to confirm in the browser (O). The helper opens the link and the page shows the code. On confirmation the CLI saves its key in `secrets.json`, which Cue already reads, so this is the same sign-in as `amp login` in Terminal and a Terminal sign-in also counts. Untested live: confirming in Amp and Cue continuing after it (the restart that follows a new key was tested on its own).
- **Sign in with Amp (OAuth) can't replace it (D, 2026-12-08):** Amp's OAuth clients give an app the person's identity and only the scopes `amp.api:workspace.members:read`, `amp.api:projects:read`, `amp.git:read` and `amp.git:write`, and each needs a server-side client secret made by a workspace admin for a deployed app. Cue needs threads, Spaces, Puck and the CLI, which only an access token or the CLI's key reaches.

## The External API v2

- **Purpose:** Amp's API docs say it is for workspace data integrations, and that "for integrations and automations using the Amp product itself" you should use the CLI or SDK. Even fully unlocked, it covers less than Cue needs: no Spaces, Puck, dialogs or live transcript.
- **The access token:** returns 401 on every endpoint (about 60 ms).
- **Scoped personal access token** (`/settings/access-tokens` in the spec): reads your threads, starts orb threads, sends messages. That page redirects to general settings for this account, and no setting turns it on.
- **Sign in with Amp (OAuth):** needed for the experimental writes (rename, labels, pin, snooze, archive, read and unread, and the event stream). Workspace Settings → External API Apps can create a server-side or native app, but its thread scopes show "Not yet available for Sign in with Amp apps".
- **M2M app** (same page): reads workspace threads and members, and deletes threads. It cannot start threads, send messages, or see pinned or unread state. It acts for one workspace, so it likely cannot see threads in personal projects. Its only gain would be a supported route for reading threads.
