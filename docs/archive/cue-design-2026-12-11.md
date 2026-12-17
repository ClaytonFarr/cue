# Cue design edits from December 11, 2026

This historical record preserves the five local design edits from the architecture review. It does not change current guidance or establish that the proposed behavior shipped.

The [original changes](cue-design-2026-12-11.patch) cover `amp-routes.md`, `capability-map.md`, `design-system.md`, `intent-and-direction.md`, and `voice-input-design.md`. To reconstruct the edited documents, start from `e6c6ab2` in a disposable checkout and run `git apply --unidiff-zero /absolute/path/to/cue-design-2026-12-11.patch`. Do not apply it to current guidance.

Signed-in spike (not run): use an existing Amp login and synthetic reports to measure success and latency for `ai.generate`, `ai.choice`, and a tools-off `agent.run`.
