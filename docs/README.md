# Docs

These files are the source of truth for Cue's decisions and for what Amp exposes. Keep them current when decisions change. To install or run a copy, see the [README](../README.md).

- [Fresh build](fresh-build.md) - five passes, [open checks](fresh-build-backlog.md) and [Lane P findings](lane-p.md).
- Trial records - [workload and first use](m3.md), [attribution](m4.md), [dialog handoff](m5.md) and [Studio fixture reproduction](voice-input-design.md#studio-trial-fixture---dec-16-2026).
- Agent work - [routing decisions](advisory-routing.md), [sign-in trials](tier3-signin.md), [offline setup and readings](tier3-setup.md) and [model access findings](model-jobs.md).
- [Intent and direction](intent-and-direction.md) - what Cue is for and the decisions behind it: the Cue design (attention, direction and receipts, evidence, producing asks, continuity, themes, voice), how work maps to Amp, using it day to day, the Mac shell, the lifecycle (the app runs the helper only while it is open, updates), Shaper set aside, and the architecture.
- [Capability map](capability-map.md) - per capability: how Amp exposes it, whether Amp's app has it, whether the client has it, and what has been verified with proof. `pnpm check:map` keeps it honest.
- [Amp routes](amp-routes.md) - every call Cue makes to Amp, marked CLI (public) or unpublished (private), with the public route that could replace each; why Cue needs the unpublished ones; Cue's own catch-up and direction routes; the credential; Amp's public HTTP API; what should change in Cue; and the requests for Amp.
- [Amp CLI commands](amp-cli-commands.txt) - the `amp --help` command list that `pnpm check:map` compares against; regenerate it with `pnpm check:map --write-cli-commands`, don't edit it.
- [Build plan](build-plan.md) - the design reference for the first builds, kept as history; Intent and direction holds the current decisions. It covers decisions, the sidebar and rail, the parity check, install and update, the Shaper loop and agent design.
- [Changelog rules](changelog.md) - how the daily entry in [CHANGELOG.md](../CHANGELOG.md) is written, checked, published and sent to Clayton for review.
- [Design system](design-system.md) - the client's look: tokens, theming, type scale, spacing and shared components.
- [Voice design](voice-input-design.md) - how dictation, calls and Read Aloud work in the Mac app and in Chrome, the decisions, measurements and what has been checked.
- `images/` - the pictures in the top-level README.

## Archive

Reference kept for future thinking. These are not current decisions.

- [December 11 design edits](archive/cue-design-2026-12-11.md) - the five local documentation edits from the architecture review, preserved against their original base.
- [Personal coordinator brief](archive/personal-coordinator-brief.md) and [diagram](archive/personal-coordinator-diagram.png) - Clayton's original design brief for Cue, unchanged. It was written before any screen was tried; keep its Fixed, Observed and Guess marks when quoting it.
- [Shaper](archive/shaper.md), [element context](archive/element-context.md) and [prior art](archive/prior-art.md) - the in-app editing layer, set aside in `shaper/`, its element format, and what other products teach about it.

Earlier history, including the day-by-day decision log, is kept outside this repo.
