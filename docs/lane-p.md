# Lane P - Amp checks

Dec 15, 2026. [Fresh build](fresh-build.md), lines 2a and 2b. Checks before probes, all initially Not Verified. Live evidence only. A missing comparison stays unknown.

| Check | Evidence required | Control |
| --- | --- | --- |
| 2a.1 Settlement | Compare an open question before and after relay and scheduled activity, then after an actual answer | Neither unrelated event is an answer, even if the waiting flag clears |
| 2a.2 Recipient | Compare waiting state for a child asking its parent and one asking the owner | Same flag for both cannot identify the recipient |
| 2a.3 Shared waiting | Compare owner and teammate waits in the disposable Space | Ownership alone cannot identify who must act |
| 2a.4 Silence | Time child report, parent words and two subsequent checks at 30 s intervals | Distinguish silence from an intervening parent response; do not count the relay itself |
| 2a.5 Attribution | Compare child and plain parent histories across relay and direct input | Same words without source metadata must not imply relay |
| 2b.1 Dialog | Compare live request, answer acknowledgement and fresh history for a durable unique match to request and choice | Reject wrong request, other choice, dismissal and a mere echo |
| 2b.2 Posts | Compare posts naming or waiting on owner with other recipients and ordinary posts | Exclude worker messages, author alone and plain name text |

Each spike (relationships, dialogs, posts) has four active hours including review. Reserve at least one hour each and half the fixture and send limits for review. Stop an approach after two failed fixes or 45 minutes without evidence. Use isolated disposable workers only. No new Space, posts, teammates or schedules. If evidence is incomplete, retain started-from context and answer only the asking thread, open dialogs in Amp and link the Space without raising a post ask.

## Live evidence supports attribution only within the tested pair

Keep all three fallbacks. These observations use `32dfda9`, two private Cue test workers on `openai/gpt-6-luna`, and a separate read-only M0 snapshot. Times are UTC on Dec 15. O means observed, I means unverified. No product change or new route.

| Check | Self-audit | Evidence and limits |
| --- | --- | --- |
| 2a.1 | Not Verified | O: The parent asked for a tile at 02:35:00. It asked again after the child report and again after identical direct text. Only `Slate.` produced `Slate tile selected.` The relay had `fromUserID` equal to the creator and `countsAsUserActivity: true`. Neither proves a human answer. I: Cue settlement, sidebar timestamps and scheduled runs. No schedule permission. |
| 2a.2 | Not Verified | O: The same child called `set_thread_status` with `waiting_on_input: true` for the parent sample question and owner fabric question. The restricted `listThreads` result lacked `statusMessage` on both reads. A tool input does not prove a published flag. I: recipient from the live sidebar, which would require an account-wide read. |
| 2a.3 | Not Verified | O: No shared users or groups listed on the disposable Space. I: teammate waits. No invitations or real Space comparisons. |
| 2a.4 | Passed for responsive parent | O: Parent history received `Sample ready` at 02:36:08.193. Commentary followed at +5.151 s and a final question at +11.537 s. Reads at 02:36:39.165 and 02:37:08.491 both contained that final question. The relay alone at 02:36:08.781 was not parent speech. I: genuinely silent parent and whether two checks suffice generally. |
| 2a.5 | Passed | O: Child history recorded a send to its parent. In parent history the exact `Sample ready` user text occurred twice. At 02:36:08.193 `meta.fromExecutorThreadID` matched the child and `fromToolUseID` was present. At 02:37:17.386 direct `client_append_user_msg` had only `sentAt` in `meta`. The parent called even the direct copy a child reply. Use the sending turn's metadata, not the wording or the thread's initial origin. |
| 2b.1 | Not Verified | O: Live `plugin.ui.snapshot` exposed a `ui.select` request ID absent from the pending message history. The trial gate rejected `executor_plugin_message` locally (403), so no selection went to Amp. A follow-up dismissed the dialog. The tool result was `cancelled` and both the follow-up and assistant text contained `Coral`, a real option. I: durable positive receipt and wrong-request or wrong-choice comparisons. |
| 2b.2 | Not Verified | O: 02:37:13 to 02:37:15, first child message attributed to the disposable Space. Its separate `space_chat` feed contained two agent posts, each with `messageId`, `author`, `content`, `createdAt`. Each had one text block. One contained a question mark. Neither had an explicit recipient field or matched `@user_` or `@[` in text. I: named, waiting and other-recipient cases. No posts added. |

## Independent review

Read the two Lane P histories by allowlisted ID with `includeArchived: true` on the list. Compare the child's send result to the parent's two identical inputs, then compare status tool calls, final text timestamps and the cancelled result to the table. For the separate M0 snapshot use only the designated Space and child, with zero sends. The feed can change. Pending dialog state and the two timed reads need fresh fixtures to repeat. Do not broaden the list to recover missing evidence.

Budget charged conservatively: two archived workers, 12 sends (two creation prompts, two thread instructions, five direct inputs, two fixture relays and one local refusal). Reserve ten workers and 28 sends for review. No M0 writes. The private locators stay outside Git.
