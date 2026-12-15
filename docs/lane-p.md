# Lane P - Amp checks

Closed Dec 15, 2026. Independent review **passed `c7e6b2f`** against the [fresh build](fresh-build.md), lines 2a and 2b. The pass covers the findings and fallback decisions. Only attribution passed its full comparison. The [Lane P backlog](lane-p-backlog.md) records five nonblocking discrepancies.

## Keep all three fallbacks

- M4: Show “started from” and answer only the asking thread. O: Both children identified their starter in the first message. A relay can prompt a duplicate question.
- M5 dialogs: Say a dialog waits and open it in Amp. O: A cancelled dialog produced the option text. I: A durable receipt and discovery without an open socket.
- M5 posts: Open the Space without raising a post ask. O: The Space agent received a waiting worker's report without posting its question. I: Which posts name or wait on the owner.

## Checks defined before the probes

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

| Check | Reviewed result | Evidence and limits |
| --- | --- | --- |
| 2a.1 | Not Verified | O: The parent first asked at 02:34:36.850. It asked again after the child report and identical direct text. Only `Slate.` produced `Slate tile selected.` The relay had `fromUserID` equal to the creator and `countsAsUserActivity: true`. The child's `userLastInteractedAt` matched a relay. None proves a human answer. I: Cue settlement and scheduled activity. |
| 2a.2 | Not Verified | O: The child requested `waiting_on_input: true` for the parent sample question, a tile question prompted by a relay and the owner fabric question. The restricted list did not expose `statusMessage`. I: Who must answer a published wait. |
| 2a.3 | Not Verified | O: No shared users or groups listed on the disposable Space. I: Teammate waits and how real Spaces mark their threads. |
| 2a.4 | Not Verified | O: Parent history received `Sample ready` at 02:36:08.193. Commentary followed at +5.151 s and a final question at +11.537 s. The builder saw that question on both timed reads. History does not log reads. I: Silent parent behavior and whether two checks suffice. |
| 2a.5 | Passed | O: Child history recorded a send to its parent. In parent history the exact `Sample ready` user text occurred twice. At 02:36:08.193 `meta.fromExecutorThreadID` matched the child and `fromToolUseID` was present. At 02:37:17.386 direct `client_append_user_msg` had only `sentAt` in `meta`. The parent called even the direct copy a child reply. Use the sending turn's metadata, not the wording or the thread's initial origin. |
| 2b.1 | Not Verified | O: Live `plugin.ui.snapshot` exposed a `ui.select` request ID absent from the pending message history. The trial gate rejected `executor_plugin_message` locally (403), so no selection went to Amp. A follow-up dismissed the dialog. The tool result was `cancelled` and both the follow-up and assistant text contained `Coral`, a real option. I: durable positive receipt and wrong-request or wrong-choice comparisons. |
| 2b.2 | Not Verified | O: 02:37:13 to 02:37:15, first child message attributed to the disposable Space. Its separate `space_chat` feed contained two agent posts, each with `messageId`, `author`, `content`, `createdAt`. Each had one text block. One contained a question mark. Neither had an explicit recipient field or matched `@user_` or `@[` in text. I: named, waiting and other-recipient cases. No posts added. |

## Independent review

O: The reviewer read four disposable histories through two zero-send allowlists. The trial refused five controls locally with 403: off-list list and history reads, an account-wide list, a user send and a plugin message. No send slot was written. `check:map` and `test-trial.ts` passed on the reviewed commit. No failed exit check, wrong send, data loss or privacy leak blocked closure.

Final usage: two archived workers and 12 sends charged conservatively, including one local refusal. Review added no workers, sends or posts. No M0 writes. Private locators stay outside Git.
