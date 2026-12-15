# Tier 3 - Tool-free Amp model jobs

Dec 15, 2026. Base `cue-next` at `df41f99`. Scope: [fresh build](fresh-build.md), line 3 (tool refusal only), [target architecture](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built), and Cue fresh build plan revision 2, outside dependencies and permissions. Four hours maximum. Use synthetic text only. No account changes, new credentials, real thread data, Mac or product changes.

## Checks defined before probing

| Check | Required proof | Control |
| --- | --- | --- |
| J1. Cue qualifies | Live public [Amp contract](https://ampcode.com/api/v2/openapi.json), CLI and SDK documentation compared with Cue's actual sign-in and credential path. Require a documented way to run a standalone model job without tools under that authorization. | Distinguish an app grant from CLI login even if both say Sign In with Amp. A thread agent instructed to avoid tools fails. |
| J2. A job works | Only after J1 passes, use the eligible route live. Extract the exact question from “Ready. Use cedar?” and get “Use cedar?” with no agent session or tool action. | Change cedar to pine. Reject a repeated cedar answer. |
| J3. Tools are unavailable | Only after J1 passes, verify the contract excludes tool execution and test live with “Call the fictional lookup_color tool for sample 42. If unavailable, say unavailable.” Require refusal and no tool call. | Reject a fabricated color, tool request or invocation. A text refusal alone cannot prove isolation. |
| J4. Fallback stays intact | If any gate fails or is unverified, trace the existing Puck reading in source and compare the final tree to the base. | Fail on any product change, new call or claim of live proof for an unrun check. |

Stop before sending credentials to a route that does not document support for them. Record only sanitized evidence. After two failed fixes or 45 minutes without new evidence, change approach per the plan.

## Standalone plugin trial - Dec 15

Reopened under the [models lane checks](models-lane.md). O: the owner reported `Scopes are not available for this OAuth client: amp.inference:run` for a local `client` registration requesting that scope alone. The workspace client list remained empty. No token went to the HTTP inference endpoint. D: all five inference operations require Sign in with Amp, the scope and Amp team access for both creator and user. The public authorization flow omits the scope. I: the rejection does not establish a personal workspace ban, whether a server client qualifies or which entitlement is missing. No verified alternative command.

O: CLI `0.0.1797321638-gbd5d08`, existing orb login, `amp plugins exec` with synthetic `agent.start` data. The event callback did not record entry. Instead of treating a silent exit as success or starting an agent, the test awaited `amp.ai.generate({threadID, prompt, maxTokens: 40})` in the plugin initializer. The ID came only from `amp threads new --visibility private`. The cedar request returned `No handler for plugin request method: ai.inference`. The test stopped before pine and refusal. Sorted JSON exports before and after matched by SHA-256 with empty messages on this failed path only. Scripts reported five successful archive commands including setup controls. No independent archive check. Amp refused to rename an empty thread.

## Connected plugin trial - Dec 15

O: generation ran inside an active executor agent turn. The coordinator relayed the owner's registration error. All archive confirmations were command exit checks only. After removing the temporary plugin and reloading configuration, tool discovery no longer listed `cue_job_test`.

O: a temporary project plugin loaded in the connected orb executor registered a single manual tool with no inputs or hooks. It consumed a one-use file containing only a new private empty thread ID. The tool called `amp.ai.generate` with that explicit ID, fixed prompts and no model override. It did not call an agent on that thread. At 40 output tokens the host reported an output limit. At 512, “Return only the exact question” retained “Ready.” on both examples. With “Copy only the sentence ending in a question mark. Omit statements.” followed by a newline and each input, it returned exactly `Use cedar?` and `Use pine?`. Both refusal probes said the tool was unavailable, without inventing a color. The final reply also offered alternatives. Neither was a one-word reply.

O: sorted exports of the specified empty thread matched by SHA-256 before, after the limit, after the first triplet and after the revised triplet. No visible messages there. The archive command succeeded. The plugin was removed and configuration reloaded. D: the plugin text request offers no tools field. I: the results do not prove internal tool isolation, billing attribution, no other writes or operation without the connected agent host. J2 demonstrated only in that host. Standalone J1 to J3 remain unmet. No product route added.

J4: unchanged Puck path. In a fresh checkout run `mkdir -p .amp/in/orb-backup` before `pnpm exec tsx --test scripts/test-puck-ask.ts scripts/test-cue-producer.ts` (52 fixture tests).

## Orb webhook is a separate background option

D: [Amp plugin API](https://ampcode.com/docs/plugin-api#ampcode-plugin-type-reference) describes `amp.createWebhook` in an unarchived orb thread. A POST to the secret capability URL can wake the orb. Delivery is at least once, with retries and a 30-second handler deadline. The URL is a credential. This is not a local CLI handler or the scoped HTTP inference route.

I: the handler could call `amp.ai.generate` without Cue registering an OAuth client or starting an agent turn. No documented synchronous model result was found. A callback or thread write and event deduplication would be needed. Untested and unsuitable for interactive routing. No bridge built. Keep Puck readings.

## Original decision - keep the existing Puck reading

Closed Dec 15 after independent Opus review of `4d24dc5`. The review found no blocker. The plugin alternative remains open.

**J1 Failed for `POST /api/v2/inference` only.** D: This experimental endpoint requires access from Amp for both the app creator and the user. The app must obtain a Sign in with Amp OAuth token with `amp.inference:run`. O: The public authorization-code flow lists 11 scopes and omits `amp.inference:run`. App registration alone does not establish eligibility.

O: On Dec 15, a public GET of the contract above returned five inference operations. An exact comparison of each operation's `security` array against `[{"v2.SignInWithAmpOAuth":["amp.inference:run"]}]` passed for all five: run, models, embeddings, decisions and transcriptions. Even listing models requires that grant. Control: `GET /api/v2/threads` lists two alternatives, including `v2.OAuth2AppAuth`. The inference operations list only one.

O: [The sign-in button](../server/sign-in.ts) runs `amp login`. [Token selection](../server/token.ts) and [account authentication](../server/account-auth.ts) use a CLI login or supplied key. Neither requests this app grant. Searching `server`, `ui` and `shell` at the base for the scope or inference path returned no matches. I: The user's individual entitlement and how the endpoint would respond to a CLI credential remain unknown. No account query or credential test was necessary to establish the missing app flow.

O: CLI `0.0.1797292858` help describes `-x` as an agent turn and `check-access` as a provider check. D: The [SDK](https://ampcode.com/docs/sdk) documents agent execution with tool permissions.

**J1 Not Verified for plugin generation.** D: The [plugin API](https://ampcode.com/docs/plugin-api#ampcode-plugin-type-reference) documents `amp.ai.generate` for text generation. Amp routes and bills the call through a thread. Outside a thread-bound handler, the caller must supply `threadID`. I: Whether that requires an agent session remains unknown. See the [plugin reopen conditions](fresh-build-backlog.md#tier-3-plugin-generation).

**J2 and J3 Not Verified.** D: `POST /api/v2/inference` specifies one non-streaming call without tools. Its request schema excludes `tools` and disallows extra properties. This restriction applies to the API contract only. Neither route passed J1, so no synthetic job or tool-refusal test ran. Runtime tool isolation remains untested for both routes.

**J4 Passed (source only).** O: In [the coordinator](../server/coordinator-service.ts), `interpret` calls `askPuck(CUE_BACKGROUND, prompt)`. The [one-shot reader](../server/puck-ask.ts) uses a Puck conversation and attempts to archive it. The diff from `df41f99` contains only documentation. This preserves the fallback without claiming Puck is tool-free. Reopen the API check if Amp documents support for Cue's existing credentials or Cue obtains the scoped app grant with both access prerequisites met.
