# Amp routes: how the client calls Amp

Status 2026-12-08. Reference for how the client reaches Amp: the credential, terms, routes, private-call risks, and the request shapes and sources (Appendices A to E). Which capability uses which route, whether Amp's app has it and whether the client has it is in the [capability map](capability-map.md). The first survey used CLI `0.0.1795725032` (2026-11-26); later checks carry their own date. Marks: D (documented), O (observed), I (inferred or untested); M marks a test with the CLI's saved key on the Mac.

## Terms

- **Orb:** an Amp cloud sandbox that runs a thread. **Runner:** your own machine running threads. **Box:** an always-on Amp machine for deployed apps.
- **Space:** a shared chat in which Amp starts and coordinates threads, shown as thread cards. **Puck:** Amp's assistant chat, which runs on Amp's servers with no machine.
- **Dialog:** a question a thread asks its owner, such as a multiple-choice question or a tool approval. A **human-only dialog** cannot be answered with a chat message.
- **Steer:** send a message into the running turn instead of queuing it until the turn ends.
- **CIMD:** Client ID Metadata Document, an OAuth client description at a public URL. **PKCE:** an OAuth check for clients that cannot keep a secret. **M2M:** machine-to-machine, app credentials with no user.

## Routes

The route names (SDK, CLI, API, Agent, Message, Private, App only, Own, None) are defined once, in the capability map's [How to read it](capability-map.md#how-to-read-it). What we know about each:

- **SDK:** `@ampcode/sdk`, renamed from `@sourcegraph/amp-sdk` (D, Amp news, "npm Package Changes", 2026-05-14). It only wraps `amp -x --stream-json` and three thread helpers. One SDK `execute()` test replied in 5.6 s. Install it with an explicit version; plain `npm i @sourcegraph/amp-sdk` failed (notarget). Its threads default to workspace visibility. The client does not use it.
- **CLI:** the `amp` command. It updates itself (`amp update`, and `amp.updates.mode` in its settings) (D, CLI help).
- **API:** Puck MCP, the documented server at `https://ampcode.com/mcp`, tested; its limits are in the map's [Puck](capability-map.md#puck) findings and its sign-in in Appendix B. The External API v2 is documented but refuses the access token with 401, so it does not count (Appendix D).
- **Private:** request shapes are in Appendix A; risks under Private-call risks.
- **Agent:** a helper agent thread calls an Amp tool (`update_thread`, `artifact`, `manage_amp`). Each turn takes about 10-25 s and uses a small amount of model usage.
- **App only:** Amp's web page or app. Web remote commands under `/_app/remote/<hash>/` need a browser session (Appendix A, Refused).

**Choosing a route:** use a supported route when it does the whole job. Otherwise use the private call, with the listed fallback. Check again for supported routes when you build each feature.

**Coordinator read slice (O source/fixture, 2026-12-02, review branch only):** local `GET /api/coordinator` composes existing `sidebar()` and `puckConversations()` reads, with `accountUserId()` checked before and after the read. It adds no Amp method. The response names verified personal owner scope, observation time, loaded-work coverage and Puck conversations. Legacy/unverified helpers return 503; workspace-specific context is not implemented. Existing sidebar mapping now preserves nullable `statusMessage.waitingOnInput` and unread flags, including loaded Space children in Work; bounded lists are always labeled partial. `?coordinator=1` opts into this incomplete screen. Source evidence uses the original rich actor/history renderer without a mutation composer or mark-read write; opening the primary conversation keeps its existing read behavior. New coordinator sending remains disabled, with no reservation/dispatch/retry endpoint yet. Live Amp, external portal identity and full recovery acceptance remain unverified for this slice.

**Reader recovery follow-up (O source/fixture):** browser WS `error` now includes optional numeric `status` from the existing helper read error, not a new Amp call. Untyped/temporary errors retain loaded context and expose source-local Retry Read; 401/403 remains an access refusal. Retry closes the old subscription before reconnecting, and closed/replaced readers reject late events/errors. Coordinator revalidates owner scope on an untyped error, and confirmed refusal invalidates pending reads before purging. This is not exact dispatch recovery, a new account grant or full-app revocation acceptance. Astra subsequently verified external signed-in fixture access.

**Scoped recovery follow-up (O source/fixture):** local `GET /api/coordinator/topics/:id` performs exact `listThreads {threadIDs:[id], includeArchived:true, limit:1}` and successful first-message access validation. It requires the authenticated creator/owner, `agentMode: puck`, nonarchived metadata and a non-editor source; no bounded-list absence is treated as deletion. Missing/unverified topics return unavailable rather than creating a replacement. No new Amp method is added. Account API replies include `X-AMC-Recovery-Scope`, a local owner/personal/helper UUID/base tuple, not a credential. Same-page tuple change or terminal refusal purges the full protected root and rejects late replies. Scoped browser recovery retains authored text/ranges/places and saved IDs, never source bodies. No reservation/dispatch/retry route exists yet; sending remains disabled. Workspace context and live/fresh-page recovery acceptance remain unverified.

**Recovery 5 correction (O source/fixture):** an initial failed HTTP response cannot establish browser recovery scope; a later changed identity tuple still fails closed, including on an error response. Authored/private storage requires the verified tuple, base/embed and schema; exact current history additionally gates conversation draft restoration. Pending edits win and retain earlier versions for explicit same-scope recovery. Unscoped legacy values are retained but never restored, previewed or automatically attributed; this is app-level exclusion, not encryption or protection from browser-storage inspection. Space closed both reproduced HIGH findings on frozen Recovery 5 after Astra's 36 PASS / 1 LOW visibility FAIL and 57 distinct isolated passes. No real-auth/full-cache or legacy Mac parity acceptance follows.

**Journal and verified local identity (O isolated implementation, I integration):** the real-SQLite journal now acquires an exclusive helper lifecycle lock before constructor interruption recovery. Competing helpers/workers cannot rewrite live claims; OS exit/SIGKILL releases the lock. It is not imported by production routes and adds no Amp call; no reservation/discovery/dispatch endpoint exists. Opt-in nonportal `AMC_LOCAL_AUTH=1` verifies the exact selected existing credential through the same bounded fixed-origin `getUserInfo`, then pins one HTTP/CLI/actor epoch and provides verified recovery headers. Account mode retains expected-owner validation. CLI children receive that exact key and isolated HOME/XDG, not changed external credentials. `/status.authentication` names verified owner and `restart-only` policy; Settings states restart/reverification and no automatic replacement detection. Terminal refusal invalidates epoch and browser SSE/WS, and late parsed/media/actor/child results are rejected. No generic 401 fallback, browser identity, legacy import or new grant. Running account setup is unchanged. Mac packaging/draft parity, Shaper preview/runner identity parity, workspace/attachment/full/live acceptance remain open; sending stays locked.

**Operations 7 integration (O isolated source/fake-upstream checks, not live acceptance):** supersedes the earlier no-route status above. Verified helpers can opt into `AMC_COORDINATOR_OPERATIONS=1` for `GET /api/coordinator/operations`, `POST /api/coordinator/operations` with `{generation,reservation}`, `POST /api/coordinator/operations/acknowledge` with `{generation}`, and `POST /api/coordinator/operations/:id/cancel` or `/reconcile`. The retained root journal is helper-owner/personal/UUID/base scoped. Current exact personal-Puck ownership and exact source-message access precede returned payloads and reservations, including a topic's previously bound recipient. Stale generations and changed immutable payloads return 409; text/JSON have explicit byte caps and unsupported attachment/authority fields fail rather than being discarded. Disabled operation recovery returns 501 without claiming authentication loss. Internal dispatch reuses the durable actor ID through verified no-retry transport; read-only reconciliation requires an exact user-message ID from the authorized recipient, never matching body/title or absent history. No new Amp method is added. There is deliberately no public dispatch/retry endpoint. Composer 8 connects explicit local preparation, discovery, known-unsent cancellation and exact receipt inspection to the locked rich/fresh composers; it does not connect sending. Browser generation mismatch, failed discovery and denied durable storage fail closed, without volatile reservation fallback. Mac packaging/parity, workspace/attachments/full/live security and independent Composer 8 review remain open.

**Cue knowledge routes (O own checks, candidate, not accepted):** `GET /api/cue` returns `{generation, record, staleSources, unavailable}` from the helper-scoped Cue store; `POST /api/cue` takes exactly `{generation, revision, change}`. Stale revisions and changed generations return 409; extra fields return 400; unavailable-subject markers cannot be written back. Both are client-owned and add no Amp method, but every read reuses existing read calls: each saved source is rechecked through `findHistoryMessage` (`amp.messagesPage` paging) and each visit through `puckConversation`. Cue repeats this every 15 seconds while it is open; caching by source and hash is not yet done. The fake preview alone adds `POST /api/cue-preview/incoming` to simulate a changed source report. [Candidate state](intent-and-direction.md#cue-design).

**Account session failures (O own checks and real-account helper, 2026-12-07):** a 401/403 from one Amp call, a nonzero CLI exit or a failed socket renewal no longer stops the whole account session. The helper first re-reads `getUserInfo` with the same key. Only a 401/403 there, or a different or unreadable owner, stops the session; that is logged as `account session stopped: <reason>` and the account helper exits (code 75) so its supervisor restarts it and verifies the key and owner again. Otherwise that one item fails (404 "Amp refused this item for your account", or 502 for the CLI) and everything else keeps working. Only a stopped session is reported to the page as `ACCOUNT_ACCESS_UNAVAILABLE`; other 503s, such as Cue storage, are ordinary errors. The page reloads by itself at most once per outage (a refusal within a minute of its last automatic reload shows Try Again).

**Cue catch-up (O own checks with fakes; first live run 2026-12-07):** `POST /api/cue/catch-up`, called by the page on open, on return to the tab and every 3 minutes while visible. Cheap check, no model call: the sidebar data it already reads (`listThreads` + `listSidebarRecentThreads`) gives each work chat's `meta.lastKnownAgentState` (state and the `messageID` of the last finished turn; O: present on all 34 recent threads). `hasUnreadMessages` is not used: it changes when the person views a thread, not when work finishes. A thread is new when it is idle and its finished-turn ID differs from the one saved per owner (`cue-producer-<owner>-watch.json`). Only those threads' newest completed replies are fetched (`getThreadMessagesPage` tail) and sent, newest first, to a dedicated personal Puck conversation titled "Cue catch-up" (`POST /api/thread-actors`, `client_append_user_msg`; reply read from message pages). One catch-up reads every new report, in consecutive Puck calls of at most 60,000 characters of report text each; a report over 15,000 characters keeps its start and its end. The conversation is replaced once it holds 60,000 characters of earlier readings, because Puck re-reads it every turn. A catch-up starts at most once per 5 minutes; after a failure the gap doubles (up to 80 minutes). First visit reads only the last 7 days and marks older threads seen unread. `server/cue-producer.ts` (`cueCatchUp`, `cueProduce`) validates Puck's JSON strictly and writes through `CueService`. It never sends to the threads it reads. Each reading uses the owner's Amp usage. The fixture preview uses the same code with a scripted reader.

**Cue direction (O own checks with fakes, fixture only, 2026-12-08):** `POST /api/cue/direction/plan` asks Puck how the person's words split between pieces of work that have an open ask (`server/cue-direction.ts`; strict JSON, at most one leg per work). Only one leg back to the work that asked may skip the preview; more legs, or anything Puck marks consequential, is shown as an editable split. `POST /api/cue/direction` reserves one operation per leg in the existing journal (`coordinator-journal.ts`, recipient = that work thread, source = the ask's source message), records the words and operation IDs in the Cue record, then dispatches (`client_append_user_msg` to the work thread, receipt = that exact message ID in its history). `GET /api/cue/directions` joins each leg with its journal state; `POST /api/cue/direction/legs/<op>/(check|cancel|abandon)` checks, cancels an unsent leg, or marks a Not Confirmed leg Not Sent once a strict look finds it absent; either lets the next queued leg to that work go. A repeated send with the same ID sends nothing new; a leg behind an unconfirmed one to the same work waits. **On the real account sending is on (O, 2026-12-08 live test, see intent-and-direction, Live sending on):** recipients must be work threads the account owns (`listThreads`: creator, not `puck` or `project-puck`). Received, cancelled and Not Confirmed legs are not re-checked, and a queued leg that fails its check is marked, so legs to archived or deleted work block nothing else; new direction to such work is refused (409), and queued legs to it wait. The message goes in the work's own agent mode. Planning is a Puck turn in a dedicated conversation, and `AMC_CUE_SENDING=0` returns 501. Two limits shape the calls:
- `getThreadMessagesPage` refuses repeated full reads of one thread with `rate-limit-exceeded` ("Too many full reads of this thread. Try again in a minute."; O, about 6 reads in a few seconds). The helper's 200 response reads as "request rejected". So a send re-reads only the asks it depends on, and one source check serves for 15 seconds.
- A just-accepted message was missing from the history on the first read and present a minute later (O). Receipts look twice, at 5 and 20 seconds.

Mark Not Sent's strict look (2026-12-08): the work's queue from the WebSocket events (`queued_messages`, `queued_message_added`, `queued_message_dequeued`, `queued_message_removed`, `message_added`) on a resumed socket, then every `getThreadMessagesPage` page; no snapshot or any failed read refuses. O, read-only probe of the real account: resuming an idle work thread replays `queued_messages` (`{messages: [], openConversationBatchId: null}` when empty); resuming a Puck conversation sent none. Marking not sent has not been exercised on the real account.

The fixture preview uses the same code with an in-memory work transport and a scripted planner.

## Credential

**Portal activation (O, 2026-12-02, development baseline):** the authenticated helper forwards original API/chat WebSocket routes behind owner/Host/Origin checks. Live reads and disposable normal/Puck sends, streaming, reload, interrupt, attachments, queue controls, question response and Space posting pass. A held actor remained usable beyond four minutes; helper restart with fresh CLI HOME also passed. Credential-free mode remains gated. Native voice/runner and Shaper/draft proxy remain unavailable; the separate browser-development speech path makes no audio requests to Amp. Production voice is unchanged.

**Current orb implementation (2026-12-02, provisioned):** Opt-in `AMC_ACCOUNT_AUTH=1` uses one explicit named account key after fixed-owner validation through private `getUserInfo {}` (`result.id`), with isolated CLI environment, restart-only replacement, terminal HTTP/CLI/actor refusal and no uncertain mutation replay. Under the environment key, `amp account list` reports an override without a user ID and cannot validate the owner (O). The secure project grant and environment refresh are complete. Thirteen synthetic tests cover failure/replacement/renewal lifecycle, distinct from the live acceptance above. Actual account-token revocation/rotation, recreated-orb recovery and human-only sensitive approvals remain untested. Actor reauthorization is not account-token refresh; no automatic account refresh bridge or indefinite validity is promised. Second signed-in identity denial remains unverified. The owner authorized the safe source snapshot despite unfinished speech; physical-device dictation FAILED and playback is unconfirmed. This publication is not a security waiver or deployment. The owner boundary assumes a loopback-only listener behind Amp's identity-setting proxy and trusted local processes, not a generic public proxy.

**Source clarification (O, 2026-12-01):** the saved CLI key wins over a differing Keychain item. Without Keychain, `AMP_API_KEY` wins over the saved file, even after a 401 causes reload. `freshToken()` rereads a saved legacy value; it does not refresh an OAuth session. See `server/token.ts`. Thus the following historical shorthand that the CLI key "always wins" applies only to Keychain reconciliation, not every credential source.

- **Use:** the "Legacy Access Token" (`sgamp_…`) in [Settings → Access Tokens](https://ampcode.com/settings/security#access-token). Send it as `Authorization: Bearer`; keep it in the Keychain. The client reads the Keychain item (service `amp-malleable-client`, account `access-token`) first, then `AMP_API_KEY`, then the CLI's saved key; the item was added 2026-11-29 from the CLI's key (O). When the item differs from the CLI's saved key (after `amp login` or a rotation), the client uses the CLI key and updates the item itself: at start, before each CLI call, and after Amp refuses a token (401, one retry). The token goes to `security -i` on stdin, never on a command line or in a log (O, 2026-11-29). So the CLI key always wins; a separate Keychain token cannot stay in use. The item trusts `/usr/bin/security`, so any process run as the owner can read it, about the same exposure as the CLI's `secrets.json` (O). Each account has one. Rotating it breaks anything that uses the old value.
- **Tested:** it alone covers every tested private call, the CLI, and the SDK (both as `AMP_API_KEY`). This includes the Terminal, keeping a WebSocket open, and human-only dialogs. The only exception is tool approvals: they were tested with the key `amp login` saved on the Mac (`~/.local/share/amp/secrets.json`), and they go away on 2026-12-04.
- **Web session (O, 2026-11-30):** Amp's web session cookies get 401 on `POST /api/internal?updateThread`; only the access token works there (verification record, section 29).
- **Risk:** anyone who holds the token can act as you, including answering human-only dialogs.

**Coordinator hardening (O, 2026-12-02):** source and receipt checks look up the exact message page (`getThreadMessagesPage`), not a replayed history, so a later streaming reply cannot hide an earlier message. Later fixture audits and independent reviews of drafts, scope isolation and identity added no Amp call.

## Private-call risks

- **Source:** shapes come from minified bundles and server checks.
- **Likely breakage points:** the `pk_` key, the WebSocket URL and subprotocols, the 5-minute token cycle, the `messageId` format, renamed methods or parameters.
- **Debugging:** WebSocket errors don't show the expected schema; the bundle's schema tables do.
- **Mitigation:** one adapter per capability, the listed fallback, and a smoke test after each Amp CLI update.

## Appendix A: Private transport

**Internal calls:** `POST https://ampcode.com/api/internal?<method>` with header `Content-Type: application/json` and body `{method, params}`. The response is `{ok, result}`.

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
| `client_post_space_chat_message {messageId, content:[{type:"text",text}]}` | Post to a Space as you, about 250 ms. `messageId` is `M-` + 22 base62 characters; use the ID in the ack, which can differ. | S, M |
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

- Puck Space test and `manage_amp settings` reads (its record: [history/puck-chat-2026-11-24-to-2026-11-27.md](history/puck-chat-2026-11-24-to-2026-11-27.md))
- Unread test
- Private-call test in an orb (O)
- Private-call test on the Mac (M)
- Settings and approvals test (M)
- Access-token test (S)
- Puck MCP test
- Final Settings-token tests (S): Terminal resize, reauthorize, settings dialogs, reconnect, `updateThread`, Puck start, SDK
- Build plan and project-move check (O): changing a thread's project
- Audits: first, fact audit, clarity review
- Amp docs, the External API spec (`/api/v2/openapi.json`), and CLI help.
- **Housekeeping:** the Puck test Space is archived, not deleted.
