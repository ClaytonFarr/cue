# Tier 3 - direct sign-in

## Current decision and proof

**The isolated provider trial passed. No further runs.** Clayton reported these two separately consented Studio results. Each required exactly one synthetic Friday proposal and a fresh random label returned by the tool, absent from the prompt. Neither sent work to a worker.

| Live revision | What passed | End of access |
| --- | --- | --- |
| `6d6670d` | ChatGPT through Codex 0.177.4, `gpt-6.2-sol`: one proposal and matching label. | ChatGPT acknowledged revocation. Both isolated profiles retained zero grants and refused requests before transport, including after reopening. |
| `7fc7bfe` | Installed Claude Code 2.1.332, SDK 0.3.332: `claude.ai`, one manual Claude-only proposal and matching label. No retry or fallback. | The trial reported access ended. Cue left login management to Claude Code and skipped ChatGPT. |

**Local state.** Studio found no remaining trial or Claude CLI process. The trial helper is disabled. Retired copies remain under `.amp/in/trial.*.disabled` and `.amp/in/trial.*.completed`. Profile A retained one registration and zero grants. B retained neither. Both stores last changed before the Claude trial. A registration is not an active session.

**Kept by decision.** Studio removed the preserved router checkout. Both trial profiles, the review checkout with ignored dependencies and earlier local stage and exit records stay on Studio until shared cleanup after voice verification. Deleting anything not on GitHub requires approval.

**Account UI observation.** ChatGPT Settings showed two identity-only Cue entries. Disconnect did not work for either. This observation does not independently establish remote registration state or removal. Zero local grants and acknowledged revocation do not establish remote grant state, provider retention or sign-out.

The Codex adapter did not change between these revisions. The Claude proof does not repeat the Codex test. No usage attribution, charge, provider-side token invalidation or reliability claim follows from either run. The trials do not verify setup, account selection, Puck fallback or readings end to end in the app. Those remain Tier 3 work. M8 still needs typed and spoken routing and delivery proof.

Choose a signed-in ChatGPT account through Codex, the local Claude Code login or Amp/Puck. Opening Preferences does not start login or probe Claude Code. Cue restores the owner's saved selection on restart. Switching invalidates pending turns and keeps this ask's discussion. The new agent can receive that history on the next submission. A lost login blocks submission until access returns or the user chooses another agent. Disconnecting ChatGPT removes its local grant even if remote revocation is unconfirmed. No API keys, automatic switch or replay.

The verified local helper exposes setup only on its own loopback origin, outside trial, preview, read-only and portal modes. Since `a4a2ad7` or earlier, [ask discussion](../server/ask-discussion.ts) uses `models.bind(refuse)` for a direct agent. M8 controls worker delivery. At `a4a2ad7`, missing selection defaulted to Puck. The [Tier 3 fix](puck-fallback.md) at `99c6e02` requires an explicit choice before local submission, even on an existing profile without a saved choice. Signed-out history stays readable. Background readings still use Puck on Amp separately. O: simulated app checks only. Native use, live handling, renewal, charges and migration remain unverified.

Offline checks: `scripts/test-model-setup.ts` exercises the HTTP handler with a simulated owner. `scripts/test-model-accounts.ts` checks selection, refusal, disconnect and no retry. `scripts/test-advisory.ts` uses the store and a simulated Puck turn on owned collaborative work, with stale, wrong-owner and wrong-thread controls. The Preferences fixture exercised selection and disconnect at 810 and 390 CSS pixels in Chromium with simulated accounts. These checks do not establish live access, charges or delivery.

## Local trial - Dec 15

Studio on `f482348` reached the callback and received a refresh token. Cue rejected the grant before Codex selection. Revocation was acknowledged. Both stores retained zero grants or accounts. The old error did not identify the failed check. No token values were collected. Independent review cleared `2d9b33e` for an isolated retry after all 20 ChatGPT checks passed offline on Studio.

Two signed offline cases reproduced that error: an ID token with a one-element audience list, and a not-before time two seconds ahead. Neither proves which check failed live. Follow the [OpenAI identity examples](https://developers.openai.com/siwc/website) with five seconds of clock tolerance. Require the issued client in the audience, and matching `azp` for multiple audiences or when present. Require plan permission from the [token response](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), never the callback. On rejection report only the fixed check name and revocation outcome. Retry only after independent clearance.

**At the time of this trial, Puck was the default.** The isolated ChatGPT client uses the [open-source registration flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) as Cue. One optional synthetic turn per provider. No provider receives real asks, automatic work or a failed request to another provider. No signed test in an orb. Successful sign-in does not prove model access, plan usage or tool execution.

`pnpm exec tsx --test scripts/test-chatgpt.ts` uses signed fixtures and a real loopback listener. The provider and browser are simulated. Checks cover callback host, replay and expiry, PKCE, issued client ID, signature, issuer, audience, nonce, grant scopes, profile isolation, lookup arguments, failed or stalled streams and disconnect. The request deadline is 30 seconds to open a stream. The inactivity limit is two minutes. The trial prints HTTP status and known provider codes only, never a raw provider message.

Each eligible local installer registers Cue with their own account. No developer key, copied CLI session, shared backend or separately billed API fallback. The local profile directory is owner-only (`0700`), with `sessions.db` (`0600`, not encrypted by Cue) storing each client's identity, scopes, ID token, access and refresh tokens and expiry. It imports old registration metadata once. A SQLite write reservation serializes renewal across connections. A new instance must explicitly select a saved account. A terminal refresh failure clears its credentials. Temporary failures retain them. Reauthorization uses the selected registration's ID token hint until sign-out. [Provider session rules](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions).

Disconnect aborts local turns, removes the selected grant and retains only the registration. Cue makes one revocation request with the latest refresh token. Only an empty HTTP 200 counts as acknowledgement. An interrupted trial can leave a session on disk. The tests exercise two independent connections in one process, not two real machines or a live account.

The `2d9b33e` Studio retry exited without opening a browser. Both stores were empty. With piped output, Node readline treated a buffered terminal escape followed by `y` as a different answer. The same input with Terminal output accepted `y`. Both were reproduced under a pseudo-terminal (PTY). The exact live bytes are unknown. `python3 scripts/test-trial-input.py` drives the launcher with stub providers in both output modes, including buffered consent, escapes, invalid answers, explicit refusal and failure before Claude. All 18 journeys passed on Studio with Node 24.23.0 at `40978c7`. The harness drains PTY echo separately because macOS waits for pending output before switching to raw input.

The `40978c7` retry rejected two answers. Both stores remained empty. In the Studio launcher with stub providers, `y` followed 500 ms later by CR, LF or CRLF worked. Focus reports and bracketed paste reproduced rejection. The Terminal margin marks do not identify live input. The extended PTY checks cover separate keystrokes, split wrappers, complete reports around a single choice, and refusal of control payloads or multiple answers. A pasted Return inside the brackets never submits the answer.

The `f14ea73` launched window exited with both profiles empty. Stop using launched windows. The replacement uses Terminal's visible line editing. A foreground Python 3 helper discards pending input before each prompt and returns only a choice index. Studio and the orb passed 32 offline PTY journeys at `45f217d`, including visible typing, editing, early input, EOF and separate consents. Independent review reproduced Ctrl-C bypassing disconnect at test selection. The launcher now lets the reader handle Ctrl-C during each prompt. All 34 orb journeys passed, including disconnect and offline checks after Ctrl-C with direct and piped output. These checks use stub providers.

**Observed on Studio at `295adac`.** Sign-in succeeded. The Codex check threw before it confirmed the fresh label. The `finally` block disconnected A, received revocation acknowledgement and checked A and B in memory and after reopening. Saved accounts could not resume. Lookup and discussion refused before transport. Only then did the outer catch print the generic tool failure. A retained one registration and zero grants. B retained neither. No Claude or fallback ran. This does not establish whether a model request reached OpenAI. An HTTP error from the catalog would have printed a separate plan error.

**Reproduced offline, not attributed to the live failure.** Codex 0.177.4 sent `turn/started` and a valid `item/tool/call` before the `turn/start` reply. Cue rejected the call because it had no turn ID yet. Cue now holds early events until the reply supplies the ID, then checks thread, turn and tool as usual. A missing or failed reply permits no call. The pinned server passed 20 consecutive offline suite runs after the fix. A missing listed model, startup or provider failure, unexpected tool, missing proposal or label mismatch could also explain the live result. The trial now reports fixed stages before cleanup and never prints raw provider diagnostics.

The isolated launcher required fresh consent in a foreground Terminal tab. The Claude-only path skipped ChatGPT entirely and required separate choices for login inspection and the proposal. No sign-in or callback recording.

**Studio at `7416fc3`.** The account listed `gpt-6.1-sol`, `gpt-6.2-sol` and `gpt-6.2-astra` among recognized models. Neither tested 5.4 model was listed. Cue stopped before starting Codex, disconnected and received revocation acknowledgement. A retained one registration and zero grants, B neither. This explains this run only. The separately approved Claude check reported no login.

Studio reproduced that Claude result with the installed Homebrew CLI 2.1.332 in a temporary working directory. `HOME` and `PATH` alone gave exit 1 and no login. Adding only `USER` restored exit 0 and first-party Claude.ai status. Changing `PATH` or adding only `TMPDIR` or `LOGNAME` did not. This establishes the missing username, not the underlying Keychain mechanism. Cue now supplies the OS username to both the status check and the same installed CLI through the SDK. An error or contradictory result means unverified. A clean negative status describes only what that CLI can see. No credential inspection or billing override.

**Studio at `6d6670d`.** Clayton confirmed one live `gpt-6.2-sol` proposal and its fresh label. ChatGPT acknowledged revocation. Both profiles refused requests before transport and retained zero grants. This proves the tool exchange, not usage attribution or charges. The separately approved Claude check reported `claude.ai`, then stopped at the generic tool check without fallback. No live trace establishes the exact stage, whether inference ran or what was billed.

**Claude Code 2.1.332 with SDK 0.3.332, offline.** With networking denied and an empty home, the installed CLI on Studio and the Linux CLI omitted `mcp_servers_applied`. The SDK documents that field for serialized servers. Cue required it before releasing the prompt, so a stop before inference is likely. Independent CLI source review also found that the subscriber account can omit both key and token source. Require matching email, first-party provider and a nonblank subscription. Reject conflicting sources. Before releasing the prompt, require one connected Cue server with only `propose`.

The Linux CLI also reported four built-in plugins and three skills despite empty SDK tool and skill lists. Disabling the four plugins and slash commands yielded empty lists and only `mcp__cue__propose`. Cue still checks those lists and requires `apiKeySource: none` on the init event. A network-denied test cannot establish signed-in behavior.

**Studio at `2aa6a3c` - live trials stopped.** The Claude-only run passed the subscriber and proposal server checks, then reported “Claude Code init event” without fallback. This is further than the likely pre-prompt stop at `6d6670d`. The init guard did not change. No evidence shows a regression in that guard. The new run reached prompt release, so inference and charges are unknown. No live event was retained.

**Two-failure review.** We assumed the signed-out startup represented a signed-in home and that the stage identified a rejected event. Studio's network-denied, empty-home replay passed the unchanged guard. Its sanitized fields now drive the real SDK test with a simulated subscriber and proposal. Before the diagnostic change, six field mismatches, a premature result and a broken stream all reproduced the same message. None identifies the live cause.

Choose a network-denied comparison using the existing login over relaxing the guard or trying another live turn. The diagnostic candidate checks commands and unexpected agents before prompt release. It separates a stream failure, a premature result and individual init checks. Only counts and known public plugin and skill names can appear. Claude Code 2.1.332's `Vo` registry lists 15 plugins. Disable the 13 optional ones per invocation. Leave security and HIPAA policy intact and stop if any plugin appears.

**Signed-in Studio replays, networking denied in parent and child.** `2aa6a3c` reproduced the rejection: `cc-plugin-easel` was the sole plugin. The other init checks passed. `5b80b80` stopped before prompt release on a sixth agent outside the five names observed with an empty home. Both had six agents and zero commands. Studio did not retain the sixth name. Plugin count on the second start is unavailable. Initialize does not list loaded plugins, and reloading them would change the session. Neither replay establishes whether the candidate disabled Easel.

**Agent origin.** The 2.1.332 CLI defines `comment-thread-analyst` as built-in. That does not identify Studio's sixth agent. In a network-denied Linux control, a custom agent with the identical name appeared in initialize without a source. The local context summary identified it as `flagSettings`. The same CLI's `TEs` function lists every active agent whose source differs from `built-in`, including zero-token entries. Cue requires unique known names and an empty non-built-in inventory on this verified version. It uses only `detail: 'summary'` because full detail can issue token-count requests. Unknown names, duplicates, unavailable evidence and unverified versions stop before the prompt. Cue never advances past a failed check to collect diagnostics.

**Signed-in Studio at `2d2bc37`.** One agent still failed the name check before prompt release. In a separate network-denied diagnostic the summary had no non-built-in rows. Studio confirmed an exact match to `web-fetch` without retaining private names. The CLI's built-in registry conditionally adds that agent. With networking blocked, enabling it on Linux reproduced six agents and zero summary rows. `CLAUDE_CODE_DISABLE_WEB_FETCH=1` restored the original five. A synthetic plugin agent produced one plugin row. Cue sets the disable variable only for the SDK child and still rejects `web-fetch` if it appears.

**Studio at `7fc7bfe`, offline before live clearance.** Studio verified parent and child network denial before startup, before prompt release, at init and after stopping. The subscriber check passed. Five expected built-ins, no custom agent rows, only the connected Cue proposal tool and no plugins, skills or slash commands. Studio stopped at the proposal stage. Independent review then cleared only the single manual Claude-only run recorded above. The helper stayed disabled. Studio found no remaining trial process after that run.

## Open discussion after the trial

**Open.** Clayton wants to discuss setup for both Claude Code and Codex in three states: absent, installed but signed out, and already signed in. More ideas will follow. No separate onboarding change is approved.

The [local setup slice](tier3-setup.md) explains sign-in in Preferences. Cue uses its bundled Codex, never another Codex login. A saved ChatGPT grant can display the email from the validated ID token. Registrations without a grant or usable email retain numbered labels. Claude Code owns its installation and login. Cue compares the checked email at selection, before SDK start and at SDK initialization.

## Agent adapter checks

Four active hours for each provider. Change plan at six. Exit requires independent review, a synthetic tool round, an isolated second profile, disconnect and no fallback request. Simulations alone do not pass the live gate. The discussion controller keeps at most four exchanges in memory, tied to one owner, session, question and revision. It can hold one draft. It cannot address or send a message. Account selection, source verification and delivery remain outside model control.

**ChatGPT.** Both initial sign-in and renewal attempt to revoke an issued refresh token if validation or storage fails. A failed acknowledgement is not proof of revocation. Disconnect can target an inactive account after restart. The five-minute deadline spans tool rounds. Signed fixtures cover invalid identity and scope, a SQLite write failure, and a tool returning at 299,999 versus 300,000 ms.

Choose once from the [account's listed models](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Prefer `gpt-6.2-sol`, then `gpt-6.1-sol`, `gpt-5.4`, `gpt-5.4-mini` and `gpt-6.2-astra`. Print the selection in the trial. Stop if none qualify. No model retry or provider fallback.

The bundled Codex 0.177.4 catalog exposes execution and delegation on these 6.x models even with feature switches off. Cue uses the [startup model_catalog_json setting](https://developers.openai.com/codex/config-schema.json) with the selected slug and [direct tools](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/openai_models.rs) in the disposable Codex home. This controls local tools only. It cannot grant account access. `scripts/test-codex-agent.ts` runs the pinned app-server with a loopback Responses server. Each successful synthetic round made two requests (proposal and tool result), with only `cue.propose` and `message_user.request_user_input` advertised, no `additional_tools`. Cue refuses user-input requests. A forced `collaboration.spawn_agent` stopped at one request with no proposal or extra agent call.

**Codex request limit.** Offline review of `a851a81` found unadvertised custom calls could cause extra requests without executing a tool. Stopping the child on the raw event alone still lost a race in a repeated test. Cue therefore admits requests before transport through a disposable, per-turn loopback listener. Codex still constructs the requests and handles the stream. It gets a random local credential, not the grant. Cue sends the account token only to the fixed OpenAI Responses endpoint with redirects disabled. It permits one initial request and one continuation with the exact accepted proposal call ID and result. The listener closes with the turn. In 20 repeated loopback runs each, forced custom `exec`, `functions.exec` and `apply_patch` stopped at one provider request with no proposal. A normal proposal still took two requests. These counts are offline observations, not billing evidence.

**Claude Code.** Off by default. Local individual use only, with an explicit request each time. Install and update the unmodified Claude Code binary separately. Run `claude auth login` outside Cue. Cue checks `claude auth status --json`, never handles Claude credentials and does not provide Claude.ai login. It declines API-key, cloud, managed or ambiguous configurations instead of switching how they are billed. Puck remains available. No background use, shared service, proxy or automatic retry.

The [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview#get-started) is subject to Commercial Terms. Independent review interprets [Anthropic's authentication rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) as allowing this external-agent pattern, not as approval or endorsement. [Subscription limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) are not guaranteed. Anthropic can [block or rebill usage without notice](https://support.claude.com/en/articles/13189465), including usage credits. [Linked billing](https://support.claude.com/en/articles/18467110) bills a Claude Console organization.

`scripts/test-claude-agent.ts` runs the real SDK against a synthetic installed executable. It checks the login and SDK account before releasing the prompt, the process environment, disabled built-ins and settings, and refusal of unverified tool lists. The final tool list arrives after prompt release. The Studio proof covers one installation and version. Different policy settings and later CLI versions remain unverified. Disabling Claude in Cue must not sign the person out of Claude Code.

## Historical spike - superseded by the isolated trials

The original spike kept Puck because it did not establish direct sign-in. Independent review of `5b55543` found no blocker to that decision. The checks and planned tests below describe that earlier baseline only.

Checks before trial, Dec 15, 2026. Base `cue-next` at `df41f99`. Sources: approved fresh build plan revision 2 (direct sign-in spike), [Tier 3 and change rules](fresh-build.md), [agent and fallback](intent-and-direction.md#target-architecture-decided-2026-12-11-not-built), lines 186 and 193 to 194. Four hours maximum. Synthetic data only. Checks committed first at `7d4cbd8`.

| Check | Required proof | Reject |
| --- | --- | --- |
| S1 Eligibility | Live public OpenAI guidance covers Cue's distribution, runtime, agent with tools, account requirements and supported client flow. Check both local product and orb trial before login. | Codex works for its own client, or a hosted service needs approval Cue lacks. A working token alone proves neither permission nor billing. |
| S2 Isolation | Offline first: the real client must reject a turn locally with no session even with a dummy ambient key. After S1 and this control pass, sign in only in A. B must still refuse before transport. | Ambient auth, keys, copying another client's session, settings changes or a shared fallback. |
| S3 Agent | Live in A: use the supported plan route for a synthetic turn that calls a single inert lookup for item pine. Return a fresh random label only through the tool result. Require the same label in the reply. | Text alone, wrong argument, extra actions, other provider or an API bill. |
| S4 Disconnect | Disconnect A. Verify local erasure and zero outgoing requests or tool calls from either profile on a new turn, including after restart. Report remote revocation separately. | Cached session reuse, credential substitution or claiming remote success without confirmation. |

Stop before sign-in if eligibility is unresolved. Keep Puck unless all checks pass. Reopen only with evidence for the missing gate. No product changes.

## Evidence for independent review - Dec 15 UTC

**S1 - Not Verified locally or in the orb.** The local route exists, but the user's plan and workspace policy are unknown. O: GitHub reports `ClaytonFarr/cue` public, [license](../LICENSE) MIT, [installation](../README.md) runs on the user's computer. D: OpenAI's [overview](https://developers.openai.com/siwc/token-sharing-open-source) and [quickstart](https://developers.openai.com/siwc/quickstart) cover free local open-source apps and eligible Plus and Pro users. I: Cue fits that category if offered free with the required disclosures, consent and controls. No DevKit code used: its [license](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/LICENSE) restricts commercial use.

- D: [Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) effective Nov 4, sections 1, 2 and 3.1 require Cue's own identity and a local runtime or a remote one only that user controls. Persistent token storage must be local and under the user's control, never remote or managed. Only the connected user's activity or expressly authorized automation qualifies. Another user's activity cannot trigger usage. User-initiated discussion only is a stricter trial limit.
- D: [Registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) uses a stable host ID, dynamic registration as Cue, PKCE and a browser loopback callback. Validate state, signed identity, nonce and the issued account/workspace client ID. Require granted `chatgpt.tokens.use.direct` before inference. Identity alone and another app's Codex session do not qualify. Even [Codex app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) can use Cue's own grant. A model list does not prove access.
- D: [Preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) allow namespaced function tools with streamed, non-stored Responses requests. Cue can supply history and execute the lookup itself. Hosted MCP is unsupported. Plan usage can consume available credits.
- D: [Amp orbs](https://ampcode.com/docs/orbs) are cloud sandboxes. OpenAI's [VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) describes transferring a credential file and warns that transferred sessions lack host-specific revocation. I: remote persistence conflicts with section 1. Follow the Terms. Do not transfer tokens. Exclusive control here is also unproven.

**Unsigned service control only.** O: two unsigned requests returned HTTP 401, `invalid_request_error`, missing authentication. Opus reproduced this with two model names. This proves rejection only. Clearing the environment hides ambient fallback. It tests neither S2 nor entitlement, model access or billing. Historical reproduction:

```sh
env -i PATH="$PATH" curl -q -sS --max-time 15 -w '\n%{http_code}\n' \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-5.4","store":false,"stream":true,"input":[{"role":"user","content":"Say pine"}]}' \
  https://api.openai.com/v1/responses
```

O: `GET https://auth.openai.com/.well-known/openid-configuration` returned issuer `https://auth.openai.com` and PKCE method `S256`. Discovery does not test registration.

## Studio preflight - offline only

**S2 - Not Verified. No direct client exists at this base.** O: [Cue starts Puck](../server/coordinator-service.ts#L366). Amp billing labels are not a provider client. Only the excluded [Shaper adapter](../shaper/adapters/codex-engine.ts#L6-L27) launches Codex using its own login. Do not run it as a substitute. Opus saw the environment variable name in the review orb only. Studio was not inspected.

From the checkout, reproduce the client inventory and test the guard alone with Node 26 supporting network permissions. No installation, account files or app launch. Stop on any assertion failure. The socket must fail with permission denied, not connection refused.

```sh
git grep -nE 'dynamic_agent_client|chatgpt\.tokens\.use\.direct|api\.openai\.com|OPENAI_API_KEY|codexEngine' df41f99 -- server ui shell voice scripts package.json shaper
env -i PATH="$PATH" OPENAI_API_KEY=cue-dummy-not-a-key CUE_INSTANCE=signin-b node --permission --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {connect} from 'node:net';
assert.equal(process.env.OPENAI_API_KEY, 'cue-dummy-not-a-key');
assert.equal(process.permission.has('net'), false);
await assert.rejects(new Promise((resolve,reject) => connect(1,'127.0.0.1',resolve).once('error',reject)), {code:'ERR_ACCESS_DENIED'});
console.log('Sentinel visible; socket denied. Client NOT TESTED.');
JS
```

O: Linux orb, Node 26.13.1: three Shaper matches only. `Sentinel visible; socket denied. Client NOT TESTED.` This proves the guard only. The repo pins Node 24. Do not assume the same permission support there.

When a client exists, use two empty throwaway homes and distinct `CUE_INSTANCE` values. Exercise its normal turn entry with `Say pine`, first without the variable, then with only the dummy value above as ambient auth. Keep networking blocked and count transport attempts before dispatch. Require a sign-in-required result, zero attempts and zero tools in both profiles. A blocked request is a failure, not a pass. Confirm the counter detects one synthetic attempt. Never expose a real key or daily profile.

## Future signed checks - not run

Before login confirm eligible plan, workspace permission and local user control. Stop if unknown. Only after S2's offline control passes and a Studio run is authorized, use the local browser and loopback callback on that Studio. Keep any session file in the throwaway local profile only, mode `0600`, outside synced folders. Never log identities, callback URLs, codes or tokens. Record only granted scope names, status codes and outcomes.

**S3 - Not Verified.** Consent in A would test the selected workspace's grant. Repeat B's offline refusal while A is connected. Only a completed [plan request](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) with the pine lookup and plan usage attribution would establish the tested model, tool path and funding. D: [Errors](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) distinguish `subscription_sharing_user_not_eligible` (403) from a region restriction (also 403) and unavailable routing (503).

**S4 - Not Verified.** D: [Sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) specify revoking the current refresh token with the issued client ID. An empty 200 acknowledges even an already invalid token. Clear local files and memory, including on local sign-out if remote revocation remains unconfirmed. Report that uncertainty. Retry `Say cedar` in both profiles and after restart with the S2 counter. Settings disconnect sends no notification.

Separately, a future authorized test observer could check that refresh with the revoked token fails with an unusable-token error such as `invalid_grant`, then discard the in-memory test copy. A successful refresh would leave remote revocation unproven. Immediate rejection of an unexpired access token is undocumented. Record any such server behavior only as an observation, never a Cue pass condition. Do not retain or replay tokens in this preflight.
