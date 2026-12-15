# Tier 3 - direct ChatGPT sign-in

Checks before trial, Dec 15, 2026. Base `cue-next` at `df41f99`. Sources: approved fresh build plan revision 2 (direct sign-in spike), [Tier 3 and change rules](fresh-build.md), [agent and fallback](intent-and-direction.md#target-architecture), lines 186 and 193 to 194. Four hours maximum. Synthetic data only. Start all checks Not Verified.

| Check | Required proof | Reject |
| --- | --- | --- |
| S1 Eligibility | Live public OpenAI guidance covers Cue's distribution, runtime, agent with tools, account requirements and supported client flow. Check both local product and orb trial before login. | Codex works for its own client, or a hosted service needs approval Cue lacks. A working token alone proves neither permission nor billing. |
| S2 Isolation | Live: two clean isolated client profiles. Before login neither can run a turn. After S1 only, human login in A through the documented flow. B must still fail. | Ambient auth, keys, copying another client's session, settings changes or a shared fallback. |
| S3 Agent | Live in A: use the supported plan route for a synthetic turn that calls a single inert lookup for item pine. Return a fresh random label only through the tool result. Require the same label in the reply. | Text alone, wrong argument, extra actions, other provider or an API bill. |
| S4 Disconnect | Live: disconnect trial A and retry with a different label. Require no model output or tool call in A or B. | Session reuse after disconnect or silent credential substitution. |

Stop before sign-in if eligibility is unresolved. Keep Puck unless all checks pass. Reopen only with evidence for the missing gate. No product changes.
