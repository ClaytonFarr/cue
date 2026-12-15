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
