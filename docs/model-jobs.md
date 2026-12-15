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

Reopened under the [models lane checks](models-lane.md). O: the workspace client list was empty. The CLI required human confirmation for local client registration. Requested only `amp.inference:run` through the coordinator. No token was sent to inference. D: the live OpenAPI operation still requires the delegated scope and access for both parties. Registration and the inference test remain pending.

O: CLI `0.0.1797321638-gbd5d08`, existing orb login, `amp plugins exec` with synthetic `agent.start` data. The event callback did not record entry. Instead of treating a silent exit as success or starting an agent, the test awaited `amp.ai.generate({threadID, prompt, maxTokens: 40})` in the plugin initializer. The ID came only from `amp threads new --visibility private`. The cedar request returned `No handler for plugin request method: ai.inference`. The test stopped before pine and refusal. Sorted JSON exports before and after were identical by SHA-256 and both had empty message arrays. This does not measure billing. Five empty trial threads archived, including setup controls. Amp refused to rename an empty thread. No agent turns or sends.

J1 failed for this CLI execution path only. J2 and J3 unverified. D: the plugin text request offers no tools field. I: neither isolation nor the behavior of a thread-hosted plugin follows from this error. J4: unchanged Puck path, 52 producer and one-shot reader tests passed with fixtures. Recheck after registration or when the standalone host supports inference.

## Original decision - keep the existing Puck reading

Closed Dec 15 after independent Opus review of `4d24dc5`. The review found no blocker. The plugin alternative remains open.

**J1 Failed for `POST /api/v2/inference` only.** D: This experimental endpoint requires access from Amp for both the app creator and the user. The app must obtain a Sign in with Amp OAuth token with `amp.inference:run`. O: The public authorization-code flow lists 11 scopes and omits `amp.inference:run`. App registration alone does not establish eligibility.

O: On Dec 15, a public GET of the contract above returned five inference operations. An exact comparison of each operation's `security` array against `[{"v2.SignInWithAmpOAuth":["amp.inference:run"]}]` passed for all five: run, models, embeddings, decisions and transcriptions. Even listing models requires that grant. Control: `GET /api/v2/threads` lists two alternatives, including `v2.OAuth2AppAuth`. The inference operations list only one.

O: [The sign-in button](../server/sign-in.ts) runs `amp login`. [Token selection](../server/token.ts) and [account authentication](../server/account-auth.ts) use a CLI login or supplied key. Neither requests this app grant. Searching `server`, `ui` and `shell` at the base for the scope or inference path returned no matches. I: The user's individual entitlement and how the endpoint would respond to a CLI credential remain unknown. No account query or credential test was necessary to establish the missing app flow.

O: CLI `0.0.1797292858` help describes `-x` as an agent turn and `check-access` as a provider check. D: The [SDK](https://ampcode.com/docs/sdk) documents agent execution with tool permissions.

**J1 Not Verified for plugin generation.** D: The [plugin API](https://ampcode.com/docs/plugin-api#ampcode-plugin-type-reference) documents `amp.ai.generate` for text generation. Amp routes and bills the call through a thread. Outside a thread-bound handler, the caller must supply `threadID`. I: Whether that requires an agent session remains unknown. See the [plugin reopen conditions](fresh-build-backlog.md#tier-3-plugin-generation).

**J2 and J3 Not Verified.** D: `POST /api/v2/inference` specifies one non-streaming call without tools. Its request schema excludes `tools` and disallows extra properties. This restriction applies to the API contract only. Neither route passed J1, so no synthetic job or tool-refusal test ran. Runtime tool isolation remains untested for both routes.

**J4 Passed (source only).** O: In [the coordinator](../server/coordinator-service.ts), `interpret` calls `askPuck(CUE_BACKGROUND, prompt)`. The [one-shot reader](../server/puck-ask.ts) uses a Puck conversation and attempts to archive it. The diff from `df41f99` contains only documentation. This preserves the fallback without claiming Puck is tool-free. Reopen the API check if Amp documents support for Cue's existing credentials or Cue obtains the scoped app grant with both access prerequisites met.
