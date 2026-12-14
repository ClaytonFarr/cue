#!/usr/bin/env bash
# From a fresh checkout after bash .agents/setup. No account or model required.
set -euo pipefail
mkdir -p .amp/in/orb-backup
pnpm build
pnpm check
pnpm check:map
pnpm check:cue-theme
pnpm exec tsx --test --test-concurrency=2 scripts/test-{cue*,coordinator*,chatgpt*,puck-ask,sidebar,account-auth,preview,sample-data,voice-call,worker-reports,thread-queue,turn-taking,speech-install,mouth,setup-microphone}.ts scripts/test-{native-lifecycle,thread-state}.mjs
