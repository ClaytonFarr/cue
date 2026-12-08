# Docs

These files are the source of truth for Cue's decisions and for what Amp exposes. Keep them current when decisions change. To install or run a copy, see the [README](../README.md).

- [Intent and direction](intent-and-direction.md) - what Cue is for and the decisions behind it: the Cue design (attention, direction and receipts, evidence, producing asks, continuity, themes, voice), how work maps to Amp, using it day to day, the Mac shell, the lifecycle (the app runs the helper only while it is open, updates), Shaper set aside, and the architecture.
- [Design brief and diagram](design/personal-coordinator/README.md) - the original personal-coordinator brief and diagram, kept unchanged.
- [ai-personal-coordinator at 57761c4](https://github.com/ClaytonFarr/ai-personal-coordinator/tree/57761c43f52c3151ba422e63e2eb8a080d72185b) - Cue's design source: the prototype (`prototype/index.html`), `docs/decisions.md` and `docs/readout-writing.md`.
- [Capability map](capability-map.md) - per capability: how Amp exposes it, whether Amp's app has it, whether the client has it, and what has been verified with proof. `pnpm check:map` keeps it honest.
- [Amp routes](amp-routes.md) - how Cue calls Amp: every call it makes, marked SDK, API, CLI or unpublished; the credential, Cue's own catch-up and direction routes, unpublished-call risks and request shapes.
- [Amp CLI commands](amp-cli-commands.txt) - the `amp --help` command list that `pnpm check:map` compares against; regenerate it with `pnpm check:map --write-cli-commands`, don't edit it.
- [Build plan](build-plan.md) - the design reference for the first builds: decisions, the sidebar and rail, the parity check, install and update, the Shaper loop and agent design.
- [Design system](design-system.md) - the client's look: tokens, theming, type scale, spacing and shared components.
- [Voice input design](voice-input-design.md) - the current voice contract: Dictate, Call and Send across composers, shared models and verification limits.
- [Shaper](shaper.md), [element context](element-context.md) and [prior art](prior-art.md) - the in-app editing layer, set aside in `shaper/`, and what other products teach about it.

Earlier history, including the day-by-day decision log, the checkpoint and recovery branches, `preservation/` and `docs/history/`, is in a private archive.
