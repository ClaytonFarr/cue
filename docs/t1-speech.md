# Tier 1 speech candidate

## Integration boundary

The combined candidate keeps setup and offline runtime checks. It excludes the selected-ask call described in the `746efbd` trial below. That path could disclose an ask to Puck without selecting it. Talk on an ask retains the previous refusal. Home Talk still uses Puck and Amp billing regardless of the selected ask agent. Dictation edits the draft without submitting it.

I: Existing installations without `.venv/voice-ready.json` need **Settings > Voice > Set Up Voice** once before calls or dictation. Setup syncs the environment, then checks cached models offline before trying downloads. The previous helper (`a4a2ad7`) and `main` ignore this file and can download models on first use again. Native setup, cache reuse, MLX, launchd, microphone permission and real calls still need separate verification.

## Historical speech trial - `746efbd`

Dec 16, 23:34 UTC. One active hour including checks. Fall back to setup alone if call compatibility stalls. The earlier speaker investigation is closed. No tuning, trials or sends.

Baseline `a4a2ad7`: runtime starts `uv run`, Chrome can fetch on cache loss, and Talk on an ask returns a placeholder. Target: zero implicit model downloads, failed setup recoverable, Home and selected-ask openings with the existing Puck bridge. Keep `main` (`f2e4386`) audio and turn handling unchanged. Check with fake installers, cache eviction and truncation, isolated bridge and dictation tests, UI fixtures and a source comparison. Native acceptance still needs a matched Mac run.

## Offline result - Dec 16, 23:46 UTC

O: Selected setup from `b0efd8e`, the local media manager and ask opening from `43f3f3a`, and setup diagnostics from `8cfdc12`. Kept the trial allowlist and isolation check, M7 focus rules and local-only ask list. No change to Amp calls. `main` and this candidate have identical audio routing, pipeline, echo, recognition, turn-taking, dictation, Puck backend and Python lock. The browser transport uses the bundled WavMediaManager to avoid downloading Daily at connection time. Talk calls Puck, not the asking worker. The selected ask comes first, once. Leaving the page during readiness checks cancels that start.

- O: `pnpm exec tsx --test --test-timeout=15000 scripts/test-{voice-call.ts,turn-taking.ts,browser-speech.mjs,dictation.mjs}` passed 63/63 with simulated dependencies. On the base, the new readiness and cache exports were missing and cached playback failed. The first port also missed a voice selected after reload (0 cache additions instead of 1). The regression check now passes. The installer test uses fake Python and uv, not MLX.
- O: With a missing isolated live checkout, real API handlers returned setup instructions on prewarm and warm, 503 on transcription and 409 on offer. Zero fetch calls. Cross-origin setup failed closed. Shell syntax and Python compilation passed. `pnpm check`, `pnpm build` and `pnpm check:map` passed (100 rows, 65 calls). CLI inventory drift remains. The Svelte autofixer flagged existing unkeyed lists and raw HTML outside the new logic.
- O: `bash scripts/cue-ui/run.sh m7` passed four simulated groups. In a separate Chromium fixture with Mac voice status and call start replaced, missing models opened Settings without recording. Setup, failure, Repair and Installed took two explicit setup requests and zero mic requests. Home opened Annual Pricing first. Selecting Launch Copy moved it from third to first without duplication. A delayed check resolved after leaving the ask and did not start a third call.
- I: No native install, real downloads, device access, matched audio, WebRTC session, interruption, live dictation, paired reply or spoken delivery proven here. The standard installer still deploys `origin/main`. Check only an isolated candidate checkout with its own environment before any acceptance. Do not use the daily install to test this. Speaker work remains parked.
