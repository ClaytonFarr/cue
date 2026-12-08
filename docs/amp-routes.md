# Amp routes: how Cue calls Amp

Status 2026-12-08. How Cue reaches Amp: the credential, the terms, every call Cue makes with its route, the risks of Amp's unpublished calls, and the request shapes and sources (Appendices A to E). Which capability uses which route, whether Amp's app has it and whether Cue has it is in the [capability map](capability-map.md). The first survey used CLI `0.0.1795725032` (2026-11-26); later checks carry their own date. Marks: D (documented), O (observed), I (inferred or untested); M marks a test with the CLI's saved key on the Mac.

Cue relies on calls Amp has not published. They work with the person's own access token, but Amp can change or remove them without notice, so an Amp update can break Cue. `pnpm smoke --full` checks them after each Amp CLI update.

## Terms

- **Orb:** an Amp cloud sandbox that runs a thread. **Runner:** your own machine running threads. **Box:** an always-on Amp machine for deployed apps.
- **Space:** a shared chat in which Amp starts and coordinates threads, shown as thread cards. **Puck:** Amp's assistant chat, which runs on Amp's servers with no machine.
- **Dialog:** a question a thread asks its owner, such as a multiple-choice question or a tool approval. A **human-only dialog** cannot be answered with a chat message.
- **Steer:** send a message into the running turn instead of queuing it until the turn ends.
- **CIMD:** Client ID Metadata Document, an OAuth client description at a public URL. **PKCE:** an OAuth check for clients that cannot keep a secret. **M2M:** machine-to-machine, app credentials with no user.

## Routes

The route names (SDK, CLI, API, Agent, Message, Unpublished, App only, Own, None) are defined once, in the capability map's [How to read it](capability-map.md#how-to-read-it). Cue itself calls Amp through two of them: the CLI and unpublished calls. What we know about each:

- **SDK:** `@ampcode/sdk`, renamed from `@sourcegraph/amp-sdk` (D, Amp news, "npm Package Changes", 2026-05-14). It only wraps `amp -x --stream-json` and three thread helpers. One SDK `execute()` test replied in 5.6 s. Install it with an explicit version; plain `npm i @sourcegraph/amp-sdk` failed (notarget). Its threads default to workspace visibility. Cue does not use it.
- **CLI:** the `amp` command. It updates itself (`amp update`, and `amp.updates.mode` in its settings) (D, CLI help).
- **API:** Puck MCP, the documented server at `https://ampcode.com/mcp`, tested; its limits are in the map's [Puck](capability-map.md#puck) findings and its sign-in in Appendix B. The External API v2 is documented but refuses the access token with 401, so it does not count (Appendix D). Cue uses neither.
- **Unpublished:** calls Amp's own apps make that Amp has not documented: `/api/internal?<method>`, the thread WebSocket and a few direct requests. Request shapes are in Appendix A; risks under Unpublished-call risks.
- **Agent:** a helper agent thread calls an Amp tool (`update_thread`, `artifact`, `manage_amp`). Each turn takes about 10-25 s and uses a small amount of model usage.
- **App only:** Amp's web page or app. Web remote commands under `/_app/remote/<hash>/` need a browser session (Appendix A, Refused).

**Choosing a route:** use a supported route when it does the whole job. Otherwise use the unpublished call, with the listed fallback. Check again for supported routes when you build each feature.

## Calls Cue makes

Every call to Amp in `server/`, with its route. The page itself loads only Puck's avatar thumbnails from `ampcode.com/puck/avatars/`, which need no sign-in; his full image comes through Cue's server. `pnpm check:map` fails when the code makes a call this table does not list, when the table lists a call the code no longer makes, or when a route is not SDK, API, CLI or Unpublished. Cue makes no SDK or API call today.

| Call | Route | What Cue uses it for | Where |
| --- | --- | --- | --- |
| `amp -ox` | CLI | Start a chat in an orb, with or without a project | `server/amp/cli.ts` |
| `amp -x` | CLI | Start a chat on the Mac runner, in a chosen folder | `server/amp/cli.ts` |
| `amp account list` | CLI | The signed-in user's ID | `server/amp/cli.ts` |
| `amp runner list` | CLI | Find the Mac runner | `server/runner.ts`, `server/install.ts`, smoke test |
| `amp runner dirs list` | CLI | Folders the runner serves (New Chat) | `server/amp/cli.ts`, `server/install.ts` |
| `amp runner dirs add` | CLI | Add a folder to the runner | `server/amp/cli.ts` |
| `amp runner dirs remove` | CLI | Remove a folder from the runner | `server/amp/cli.ts` |
| `amp projects list` | CLI | Projects in Work and in Settings > Archived | `server/sidebar.ts`, `server/api.ts` |
| `amp projects create` | CLI | Add a project | `server/api.ts` |
| `amp projects update` | CLI | Rename a project | `server/api.ts` |
| `amp projects archive` | CLI | Archive or unarchive a project (`archive` or `unarchive`) | `server/api.ts` |
| `amp spaces create` | CLI | New Space without a project | `server/api.ts` |
| `amp threads search` | CLI | Puck conversations (`puck:true archived:false`) | `server/sidebar.ts` |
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

**Cue catch-up (decided 2026-12-08: Amp's waiting flag first):** `POST /api/cue/catch-up`, which the page calls when it opens, when the tab becomes visible again and every minute while visible. The check makes no model call: the Work data Cue already reads (`listThreads` and `listSidebarRecentThreads`) gives each work chat's `meta.lastKnownAgentState`, the state and the `messageID` of the last finished turn. A chat is new when it is idle and that ID differs from the one saved per owner (`cue-producer-<owner>-watch.json`). Only those chats' newest finished replies are read (`getThreadMessagesPage`, tail). `hasUnreadMessages` is not used: it changes when the person views a thread, not when work finishes.

- Work whose waiting flag (`statusMessage.waitingOnInput`) was set after the person's last message becomes an ask with no model call. Its question is the reply's closing question, else Amp's status text.
- Finished work without the flag goes to a Puck reading: a new Puck conversation titled "Cue (background)" (`POST /api/thread-actors`, `updateThread`), one prompt (`client_append_user_msg`), its reply read from message pages, then archived (`archiveThread`), also when it fails. One reading holds at most 60,000 characters of report text, and a report over 15,000 characters keeps its start and its end. Flagged asks are written before any reading.
- Readings start at most once per 5 minutes; after a failure the gap doubles, up to 80 minutes. The first visit reads only the last 7 days. `server/cue-producer.ts` (`cueCatchUp`, `cueProduce`) validates Puck's JSON strictly and writes through `CueService`. It never sends to the threads it reads. Each reading uses the owner's Amp usage.

**Cue direction (decided 2026-12-08: words sent as written, no model):** `POST /api/cue/direction/plan` returns the person's words unchanged for the work that asked; with `several`, for every piece of work with an open ask, shown first in an editable preview (Send to More Work). A send takes at most 8 pieces of work; more is refused (400). `POST /api/cue/direction` reserves one journal operation per leg (`server/coordinator-journal.ts`; recipient is the work thread, source is the ask's source message), records the words and operation IDs, then sends (`client_append_user_msg` with the journal's message ID). A leg counts as received only when that exact message is in the work's history. `GET /api/cue/directions` joins each leg with its journal state; `POST /api/cue/direction/legs/<op>/(check|cancel|abandon)` checks a leg, cancels an unsent one, or marks a Not Confirmed leg Not Sent.

- Recipients must be work threads the account owns (`listThreads`: creator, not `puck` or `project-puck`). New direction to archived or missing work is refused (409); earlier legs to it block nothing else. The message goes in the work's own agent mode. `AMC_CUE_SENDING=0` turns sending off (501).
- `getThreadMessagesPage` refuses repeated full reads of one thread with `rate-limit-exceeded` ("Too many full reads of this thread. Try again in a minute."; O, about 6 reads in a few seconds). So a send re-reads only the asks it depends on, and one source or work check serves for 15 seconds.
- A just-accepted message was missing from the history on the first read and present a minute later (O). Receipts look twice, at 5 and 20 seconds.
- Mark Not Sent needs proof of absence: the work's queue on a resumed socket (`queued_messages` and the queue events), then every history page. A missing queue snapshot or any failed read changes nothing. It is offered only after 10 minutes and two absent looks at least 2 minutes apart. O, read-only probe: resuming an idle work thread replays `queued_messages` (`{messages: [], openConversationBatchId: null}` when empty); resuming a Puck conversation sent none. Marking a leg Not Sent has not been exercised on the real account.

**Cue knowledge:** `GET /api/cue` returns `{generation, record, staleSources, unavailable}` from the helper's Cue store; `POST /api/cue` takes exactly `{generation, revision, change}`. Each saved source is rechecked through `getThreadMessagesPage`, and each visit through `listThreads`. A plain read waits for Amp only for a source the helper has never checked. A source checked before answers from its last good check, and once that is a minute old it is re-checked behind the read, one source at a time. The last good checks (each source's hash and time, never its text) are saved per owner in `cue-source-checks-<owner>.json` under the helper's state, so the first read after a restart or deploy also answers at once; each saved check is re-checked behind that read and is dropped if that re-check fails, so storage alone never keeps an ask showing; one older than 30 days is dropped too. A source Amp reports gone drops out of the first read after its re-check (decided 2026-12-08: checking every source in line made one reload on the owner's account wait 18.6 s for its asks, O). Planning and sending still check the sources they depend on first.

**Coordinator (the first home, replaced by Cue; reachable with `?coordinator=1`):** `GET /api/coordinator` composes the Work and Puck reads; `GET /api/coordinator/topics/:id` looks up one Puck conversation (`listThreads {threadIDs:[id], includeArchived:true, limit:1}`). The operation journal's routes (`/api/coordinator/operations`, with acknowledge, cancel and reconcile) need `AMC_COORDINATOR_OPERATIONS=1` and a verified helper; there is deliberately no coordinator dispatch route. Both need a verified helper (`AMC_ACCOUNT_AUTH` or `AMC_LOCAL_AUTH`).

**Account session failures (O, 2026-12-07):** a 401 or 403 from one Amp call, a nonzero CLI exit or a failed socket renewal does not stop the whole account session. The helper first re-reads `getUserInfo` with the same key. Only a 401 or 403 there, or a different or unreadable owner, stops the session; the account helper then exits (code 75) so its supervisor restarts it and verifies the key and owner again. Otherwise that one item fails (404 "Amp refused this item for your account", or 502 for the CLI). Only a stopped session reaches the page as `ACCOUNT_ACCESS_UNAVAILABLE`. The page reloads by itself at most once per outage.

## Credential

- **Use:** the "Legacy Access Token" (`sgamp_…`) in [Settings → Access Tokens](https://ampcode.com/settings/security#access-token). Send it as `Authorization: Bearer`. Anyone who holds it can act as you, including answering human-only dialogs. Rotating it breaks anything that uses the old value.
- **Where Cue reads it on a Mac (`server/token.ts`):** the Keychain item (service `cue`, account `access-token`; before the rename, `amp-malleable-client`, which is copied to the new name on first use), then `AMP_API_KEY`, then the key the Amp CLI saved at login (`~/.local/share/amp/secrets.json`). When the Keychain item differs from the CLI's saved key (after `amp login`), the CLI key wins and the item is updated, without a restart; this applies only to the Keychain, so `AMP_API_KEY` wins over the saved file when there is no item. The token goes to `security -i` on stdin, never on a command line or in a log. The item trusts `/usr/bin/security`, so any process run as the owner can read it, about the same exposure as the CLI's saved file (O).
- **In an orb (`server/account-auth.ts`):** `AMC_ACCOUNT_AUTH=1` uses one named account key after checking its owner through `getUserInfo {}` (`result.id`), with its own CLI home. `AMC_LOCAL_AUTH=1` does the same for a key chosen by the rules above, on a helper that is not a portal. A changed key needs a restart. Under an environment key, `amp account list` reports an override without a user ID, so it cannot check the owner (O).
- **Tested:** the token alone covers every tested unpublished call, the CLI and the SDK (both as `AMP_API_KEY`), including the Terminal, keeping a WebSocket open and human-only dialogs. Tool approvals were tested only with the CLI's saved key on the Mac, and Amp removed them on 2026-12-04.
- **Web session (O, 2026-11-30):** Amp's web session cookies get 401 on `POST /api/internal?updateThread`; only the access token works there.

## Unpublished-call risks

- **Source:** shapes come from minified bundles and server checks.
- **Likely breakage points:** the `pk_` key, the WebSocket URL and subprotocols, the 5-minute token cycle, the `messageId` format, renamed methods or parameters.
- **Debugging:** WebSocket errors don't show the expected schema; the bundle's schema tables do.
- **Mitigation:** one adapter per capability, the listed fallback, and a smoke test after each Amp CLI update.

## Appendix A: Unpublished transport

**Internal calls (unpublished):** `POST https://ampcode.com/api/internal?<method>` with header `Content-Type: application/json` and body `{method, params}`. The response is `{ok, result}`.

**Thread WebSocket** (one per thread, JSON-RPC 2.0):

- **Token:** `POST /api/thread-actors {threadId, usesThreadActors:true}` returns a `wsToken`. The call takes about 80-160 ms. The token is valid for 5 minutes.
- **Connect:** `wss://ampcode.com/actors/gateway/threadActor/websocket/?rvt-namespace=default&rvt-method=get&rvt-key=<threadID>&rvt-token=<pk_ key>&rvt-skip-ready-wait=true`. The `pk_` key is a fixed string in the CLI binary; find it by searching the binary for `pk_`.
- **Subprotocols:** `rivet`, `rivet_encoding.bare`, `rivet_skip_ready_wait`, and `rivet_conn_params.<URL-encoded {wsToken, clientApplication:{type,name,version}, interactiveClient, transport:"json-rpc"}>`. Put `wsToken` in the conn params, not in `rvt-token`, or the server closes the socket with code 1008.
- **Keep it open:** every 4 minutes, send `client_reauthorize {wsToken}` with a fresh token. Without it, the server closes the socket at 5 minutes with code 4001 (closed at 299.6 s in a control run; with reauthorize, a socket stayed open 458 s).

**WebSocket shapes (2026-11-27, O):** the `client_resume` replay arrives as plain JSON arrays of `{type, …}` events, not JSON-RPC; live events arrive as JSON-RPC notifications. Text and thinking `delta` blocks are appended chunks; tool-use `delta` input is the whole input so far. Pending dialogs come in `plugin.ui.snapshot`.

**Schemas:** the web app's bundle holds the full `/api/internal` table (about 346 methods) and the `client_*` schemas. Chunk file names change per deploy.

Credential column: **S** = Settings token, **M** = Mac `secrets.json` key, **O** = orb thread token.

**Internal methods tested:**

| Method | Use | Credential |
| --- | --- | --- |
| `listSidebarRecentThreads {}` | Thread list with `hasUnreadMessages`, `readThrough`, `labels`, `pinned`, `createdByThreadID`, `parentThreadID`, `origin`, and on a Space's grandchildren `joinedSpaceThreadID`; beside it, `sourceThreadAncestors` maps each thread to its starters, nearest first. About 160 ms. | S |
| `listThreads {limit, offset, includeArchived, threadIDs}` | Thread list, with `agentMode`, `pinned`, `project`, `env` (the repository), `parentThreadID` and `creatorUserID` | S |
| `getThreadMetadata {thread, includeStartedThreads}` | One thread, with its child threads | S |
| `getThreadMessagesPage {thread, fromIndex, limit}` | Messages. `limit` 1-500, `fromIndex` 0 or more; past the end it returns none. Each message has `messageId` (its 1-based index) and `protocolMessageID` (the `M-` ID the WebSocket uses). Content is the same as the `client_resume` replay, with keys in another order; it also has compaction summaries (`role: "info"`), which the replay leaves out. 80-200 ms a page; 500 messages (1.2 MB) about 1 s (O, 2026-11-28). | S |
| `updateThread {thread, …}` | Tested: `title`, `labels.add/remove`, `pinned`, `snooze` (`one_hour`, `off`), `parentThread` (set, null), `color`, `visibility` (workspace, private), `archived`. 64-774 ms. Untested: `sharedUsers`. To verify: `getThreadMetadata` shows pinned, snooze (as `{until}`), labels, visibility, archived; `listSidebarRecentThreads` shows color and `parentSetByUser` (stays true after setting the parent to null) and reports workspace visibility as `thread_workspace_shared`; the parent's `getThreadMetadata.startedThreads` shows its children. | S |
| `archiveThread {thread, archived}`, `deleteThread {thread}` | Archive, about 360 ms; delete, about 100 ms | S |
| `markThreadRead` / `markThreadUnread {threadID}` | Read state, 100-423 ms | S, M, O |
| `createSpace {name, sharedWith:"only-me"}` | Defaults to workspace-shared | S, M |
| `sendMessageToPuckThread {threadID, message}` | Message a Puck chat | S, M |
| `listAgentModes {client:"model-picker"}` | The model picker's list: top models, summaries, Staff Pick, efforts, `disabled` and `notice`; no `billing` (the client derives who pays from `amp config model-providers list --json`) | S |
| `listAutomations {}` | Scheduled automations (fields in the capability map, Automations) | S |
| `getAutomation {automationID}` | One automation, with its saved `prompt` | S |
| `updateAutomation {automationID, enabled}` | Pause or resume; returns the automation. Also takes `title`, `prompt`, `trigger`, `runMode`, `agentMode`, `reasoningEffort` (the client does not send them) | S |
| `deleteAutomation {automationID}` | Delete; `{ok:true}` | S |
| `getAgentSettings {keys?}` | Account settings as `{settings:[{key, value}]}`; without `keys`, all of them. About 130 ms for one key | S |
| `POST /api/thread-actors {executorType:"virtual", agentMode:"puck", usesThreadActors:true, features:[]}` | Start a Puck chat, about 530 ms | S, M |

**WebSocket methods tested:**

| Method | Use | Credential |
| --- | --- | --- |
| `client_resume {version}` | With `version: 0`, replays the whole history: 0.8-7.1 s for chats of 161-724 messages (up to 2.2 MB) (O, 2026-11-28). With the thread's current version (`v` in `listThreads` and `listSidebarRecentThreads`), it replays no messages, only state (title, `agent_state`, queued messages, dialogs), in 0.4-0.7 s; with an older version, only the messages since (O). Result: `{replayMessageCount, storedEventCount, replayThroughSeq}`. Amp's web app sends the thread's version (O, from its WebSocket frames). Replays history, pending dialogs (`plugin.ui.snapshot`), and queued messages (`queued_messages`), then streams `delta`, `message_added`, `tool_progress`, `agent_state` (about 60 ms after a change), `plugin_message`, `observers`. Without it, only pong. Usually 57-307 ms; one took 9.6 s. | S, M |
| `client_append_user_msg {messageId, agentMode, content, steer?}` | Send a message. While the agent works it is queued (`queued_message_added`). `steer:true` returns ok but its effect was not confirmed; the client sends, then steers the same `messageId` (O, 2026-11-29). | S, M |
| `client_steer_queued_msg {queuedMessageId}` | Steer a queued message, about 114 ms. `queued_messages` then shows `steer: true`; the message reaches the agent after its current tool call, and the turn goes on from there (O, 2026-11-29: the agent ran 1 of 4 sleeps, then answered the steer). | S |
| `client_reorder_queued_msgs {queuedMessageIds}` | The full new order of the queue; `queued_messages` follows (O, 2026-11-29) | S |
| `client_edit_message {messageId, replacementMessageId?, editId, content, agentMode?, seenThroughSeq?}` | Replace an earlier user message. `editId` is `E-` + 22 base62 characters. Amp sends `thread_truncated {truncateFromMessage}`, adds the new message, and the agent runs again; history reads show only the new branch. Failure event: `edit_rejected {editId, message}` (untested) (O, 2026-11-29) | S |
| `client_remove_queued_msg {queuedMessageId}` | Remove a queued message, about 93 ms. Untested: `client_remove_queued_msgs`. | S |
| `client_cancel {}` | Interrupt the running turn, about 300 ms. The next queued message starts at once. | S |
| `client_update_thread_feature {feature:"fast", enabled}` | Speed for the next messages; the client sends it before the message it applies to | S |
| `client_post_space_chat_message {messageId, content:[{type:"text",text} \| {type:"image",source:{type:"base64",mediaType,data} \| {type:"url",url},sourcePath}]}` | Post to a Space as you, about 250 ms. Image blocks are the message schema in Amp's web code (I, not yet posted with the token). `messageId` is `M-` + 22 base62 characters; use the ID in the ack, which can differ. | S, M |
| `executor_plugin_message {message:{type:"request", id:"plugin-ui-respond-<requestId>-1", method:"plugin.ui.respond", params:{requestId, result}}}` | Answer a dialog, about 50-80 ms. `requestId` comes from `plugin.ui.request_added`; `requireHuman` is in `params.options`. Tool approvals: M only. | S, M |
| `client_terminal_open/input/resize/close` | Orb Terminal. Input `{terminalId, dataBase64}`; output arrives as `client_terminal_output`. Echo 91-281 ms; resize ack 50-84 ms. | S, M |
| `client_filesystem_read_directory_v2`, `client_filesystem_read_file_v2`, `client_filesystem_write_file_v3 {path, contentBase64, overwrite}` | Files pane. Results arrive as `client_filesystem_*_result`, about 100-145 ms. Untested: `client_filesystem_delete_v2`. | S |
| `client_mark_mentions_seen {}` | Returned ok; effect not confirmed | S |
| `client_tool_approval_response` | Returns ok but does nothing. Don't use it. | M |

**Refused or not tested:**

- **Refused (session only):** `answerThreadToolApproval` ("Only a browser or app session may call this method"), `getThreadUserInputRequests` and `answerThreadUserInputRequest` (permission denied).
- **Refused:** `listSpaceThreads` and `updateSpace` (permission denied with the orb token; Space-agent calls). Web remote functions under `/_app/remote/<hash>/` need a browser cookie: `listPuckConversations`, `listSidebarThreadMentions`, `getThreadSpaceModels` (401).
- **Inconclusive (400):** `listSidebarMentionedThreads`, `listUserNotificationHistory`.
- **Never called:** `setThreadSpaceModels`, `dispatchUserNotification`.
- **Sent by the client, untested live:** `client_retry {}`, Amp's Retry on an error banner (runs the failed turn again; `server/api.ts`, the out-of-usage banner). The active error arrives as `error_set {seq, error}` and ends with `error_cleared` (O, Amp's web code; no real failed turn seen).

## Appendix B: Puck MCP sign-in

- **Client registration:** CIMD works for a local client; no client ID is needed. Host the CIMD JSON at any public HTTPS URL (served as text/plain was accepted).
- **Redirect:** `http://127.0.0.1:<any port>/callback`; the path must match exactly.
- **Request:** PKCE S256, `resource=https://ampcode.com/mcp`, scope `openid offline_access`.
- **Tokens:** access tokens last 300 s. Refresh tokens rotate and work after the access token expires; an old refresh token still worked once after rotation. Revoking the refresh token ends refresh. Revoking an access token returned 400, and it stayed valid until it expired.
- **Cleanup:** the test may have left an app consent record in your account.

## Appendix C: Desktop stream

Found in the web bundle; no test connected to it. It runs on orb port 58322 with WebSocket paths `/stream`, `/audio`, and `/control`, and subprotocols `[amp-desktop-v1, <token>]` (`amp-mac-desktop-v1` and a `/mac` prefix for Mac satellites). The token comes from the actor connection's `getDirectExecutorToken`. Transport, in order of preference: WebRTC data channels (signaling over `client_executor_relay_open`, service `amp-webrtc-signal-v1`), the actor relay, or a portal WebSocket. It is a custom protocol, not VNC.

## Appendix D: External API v2

- **Purpose:** Amp's API docs say it is for workspace data integrations, and that "for integrations and automations using the Amp product itself" you should use the CLI or SDK. Even fully unlocked, it covers less than the private calls: no Spaces, Puck, dialogs, Files, Terminal, or live transcript.
- **The access token:** returns 401 on every endpoint (about 60 ms).
- **Scoped personal access token** (`/settings/access-tokens` in the spec): reads your threads, starts orb threads, sends messages. That page redirects to general settings for this account, and no setting turns it on.
- **Sign in with Amp (OAuth):** needed for the experimental writes (rename, labels, pin, snooze, archive, read and unread, and the event stream). Workspace Settings → External API Apps can create a server-side or native app, but its thread scopes show "Not yet available for Sign in with Amp apps".
- **M2M app** (same page): reads workspace threads and members, and deletes threads. It cannot start threads, send messages, or see pinned or unread state. It acts for one workspace, so it likely cannot see threads in personal projects. Its only gain would be a supported route for reading threads.

## Appendix E: Sources and housekeeping

- Puck Space test and `manage_amp settings` reads
- Unread test
- Unpublished-call test in an orb (O)
- Unpublished-call test on the Mac (M)
- Settings and approvals test (M)
- Access-token test (S)
- Puck MCP test
- Final Settings-token tests (S): Terminal resize, reauthorize, settings dialogs, reconnect, `updateThread`, Puck start, SDK
- Build plan and project-move check (O): changing a thread's project
- Audits: first, fact audit, clarity review
- Amp docs, the External API spec (`/api/v2/openapi.json`), and CLI help.
- **Housekeeping:** the Puck test Space is archived, not deleted.
