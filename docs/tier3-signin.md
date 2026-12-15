# Tier 3 - direct ChatGPT sign-in

Checks before trial, Dec 15, 2026. Base `cue-next` at `df41f99`. Sources: approved fresh build plan revision 2 (direct sign-in spike), [Tier 3 and change rules](fresh-build.md), [agent and fallback](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built), lines 186 and 193 to 194. Four hours maximum. Synthetic data only. Checks committed first at `7d4cbd8`.

| Check | Required proof | Reject |
| --- | --- | --- |
| S1 Eligibility | Live public OpenAI guidance covers Cue's distribution, runtime, agent with tools, account requirements and supported client flow. Check both local product and orb trial before login. | Codex works for its own client, or a hosted service needs approval Cue lacks. A working token alone proves neither permission nor billing. |
| S2 Isolation | Live: two clean isolated client profiles. Before login neither can run a turn. After S1 only, human login in A through the documented flow. B must still fail. | Ambient auth, keys, copying another client's session, settings changes or a shared fallback. |
| S3 Agent | Live in A: use the supported plan route for a synthetic turn that calls a single inert lookup for item pine. Return a fresh random label only through the tool result. Require the same label in the reply. | Text alone, wrong argument, extra actions, other provider or an API bill. |
| S4 Disconnect | Live: disconnect trial A and retry with a different label. Require no model output or tool call in A or B. | Session reuse after disconnect or silent credential substitution. |

Stop before sign-in if eligibility is unresolved. Keep Puck unless all checks pass. Reopen only with evidence for the missing gate. No product changes.

## Evidence for independent review - Dec 15 UTC

**S1 - Not Verified for this orb.** The local design has a documented route. O: GitHub reports `ClaytonFarr/cue` public, [license](../LICENSE) MIT, [installation](../README.md) runs on the user's computer. D: OpenAI's [overview](https://developers.openai.com/siwc/token-sharing-open-source) and [quickstart](https://developers.openai.com/siwc/quickstart) cover free local open-source apps and eligible Plus and Pro users. I: Cue fits that category if offered free with the required disclosures, consent and controls. No account entitlement inferred. No DevKit code used: its [license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/LICENSE) restricts commercial use.

- D: [Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) effective Nov 4, sections 1, 2 and 3.1 require Cue's own identity, protected local persistence under user control, and a local runtime or a remote one only that user controls. Only the connected user's activity or expressly authorized automation qualifies. Another user's activity cannot trigger usage. Test a user-initiated discussion, never a worker event.
- D: [Registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) uses a stable host ID, dynamic registration as Cue, PKCE and a browser loopback callback. Validate state, signed identity, nonce and the issued account/workspace client ID. Require granted `chatgpt.tokens.use.direct` before inference. Identity alone and another app's Codex session do not qualify. Even [Codex app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) can use Cue's own grant. A model list does not prove access.
- D: [Preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) allow namespaced function tools with streamed, non-stored Responses requests. Cue can supply history and execute the lookup itself. Hosted MCP is unsupported. Plan usage can consume available credits.
- D: [Amp orbs](https://ampcode.com/docs/orbs) are cloud sandboxes. OpenAI's [self-hosted VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) describes local OAuth and protected credential transfer. It does not establish exclusive control here or override section 1's ban on persistent token storage in managed environments. I: a private portal does not prove exclusive runtime control. Memory-only handling would address persistence alone. No basis to approve this orb, or to classify every remote runtime as prohibited.

**S2 - Not Verified.** O: two independent unsigned processes returned HTTP 401, `invalid_request_error`, missing authentication, no model output. This checks the service boundary only. No authenticated A existed to test B against. Repeat twice in a clean shell:

```sh
env -i PATH="$PATH" curl -q -sS --max-time 15 -w '\n%{http_code}\n' \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5.4","store":false,"stream":true,"input":[{"role":"user","content":"Say pine"}]}' \
  https://api.openai.com/v1/responses
```

O: `GET https://auth.openai.com/.well-known/openid-configuration` returned issuer `https://auth.openai.com` and PKCE method `S256`. Discovery does not test registration.

**S3 and S4 - Not Verified.** No sign-in, registration, credential transfer, settings change or authenticated turn. A login alone would not resolve S1. Keep Puck as at `df41f99`. A future trial could use a separately authorized local runtime, or a remote one with proven sole control and compliant credential handling. Only then would human consent unlock the plan grant, isolation, tool round trip and disconnect checks. No failed fixes or stalled approach before the eligibility stop.
