# Rebuild the read-only trial

Start in a fresh checkout of `cue-integrated` at the commit under review. The trial builds committed `HEAD`, not local edits. No previous orb, Mac profile, account or `.amp/in` files are needed for these checks.

## A fresh orb can check the inspection helper

Use Node 24, pnpm 9.15.9 and the checked-in lockfile. Run from the repository root in a clean environment without build or profile overrides:

```sh
git rev-parse HEAD
bash .agents/setup
pnpm exec tsx --test --test-name-pattern='^inspection accepts' scripts/test-cue-integrated.ts
pnpm build --read-only
```

Require one passing test, not a skipped test. It runs the source helper with [intercepted Amp calls](../scripts/fixtures/cue-amp.ts). Without a saved login the work request returns 503. With a synthetic login it returns a linked waiting question. The test rejects extra routes, writes and a socket upgrade. The build separately regenerates `dist/server.mjs` and `dist/ui/`. Do not run the recovery command in `dist/` - it targets the daily profile.

## A Mac can check packaging without opening the app

Use macOS 26.2 or later with a user launchd session, Xcode Command Line Tools (SwiftPM, Git and signing tools), `sips`, `iconutil`, `rsync`, and the same Node and pnpm versions. Both executables must work on `PATH` with an empty home. Allow dependency downloads. Run:

```sh
sh scripts/test-mac-trial.sh
```

The [packaging check](../scripts/test-mac-trial.sh) runs `pnpm mac:trial` with no flags, a disposable home and an inert `amp` executable. It checks the signature, build pin, inspection entry points, matching app and helper configuration, one server definition and no loaded trial jobs. Wait for `PASS` and the commit. The printed app path is temporary. The test removes the build and profile on exit. It neither starts Cue nor proves native rendering.

## Keep launch results separate

O: At `5f96f5d`, two guarded Mac launches verified the saved owner with Amp. Both work lists were intercepted. WebKit showed one current waiting question, put a stale flag in other work and excluded another owner. Each quit removed the job, listener and ownership file. The daily copy stayed unchanged. [Acceptance evidence](rewrite-coverage.md) records other builds separately.

I: Live list accuracy remains unverified. Opening a normal trial reads account-wide metadata via [unpublished Amp calls](amp-routes.md). It is not a single-thread check. Do not open it on a test-only grant. A native repeat needs separate authorization, a disposable profile and a guard in place before launch. Intercept both `listThreads` and `listSidebarRecentThreads`, block other external calls except any explicitly approved identity read, and verify cleanup after each quit. Never use the live mode for this check.

For each handoff, compare the tested commit with the remote branch. Keep reusable checks, synthetic fixtures and sanitized results in Git. Record which inputs were live, what was intercepted, what failed and what remains open. Omit dependency trees, builds, signed apps, job files, profiles, logs and account data. Rebuild from the commit above instead of copying machine state.
