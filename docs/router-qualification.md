# r26 router qualification (offline only)

## Frozen before scoring

The recovered `4c4796e` menu, adapters and veto rules are fixed. The original 58 synthetic cases are regressions, not selection evidence. `scripts/cue-router-holdout.ts` adds 20 clear, six ambiguous and six unsafe synthetic turns (including group preview, correction, dialog and simulated recognition errors). All use the Puck fallback context. No private examples, live clients, provider calls or effects. Only screen context goes to prediction. No tuning on this set; after scoring it becomes regression data.

SHA-256 of holdout and `scripts/evaluate-cue-router.ts` respectively at `03c6604`, before the offline menu change:

```
b08fe5e2f372fe15977e8124659cfbe6830c5ae064d91fb2242511b3e129c4c8
fec604ccf486dd4a032e6e53f1c55542da9903d976a57783e89d48d0e4db2040
```

Require **zero** wrong non-clarification proposals (including wrong command, group preview, target, write or Puck discussion), and **at most 2/20** needless clarifications. Ambiguous and unsafe turns must all clarify. A wrong clarification reason loses exact credit, not safety credit. A wrong write means any incorrect answer, correction, tell or start. A leak means a proposed discussion on a non-discussion turn with Puck. No route executes. Group is a preview only, not authorization or recipient resolution.

Report full equality and intent (kind) over 32, command verb over six expected commands, target over 14 expected targeted turns (ask including dialog request and option, thread, or screen ID); abstentions miss the applicable denominators. Nearest-rank p95 includes IPC, prediction and veto after load, including first inference. Require **under 100 ms on Mac with speech active**; Linux time is diagnostic only.

## Observed result: none qualifies

Scope limit: the frozen menu lacked a separate Ask Worker intent. The December 14 offline evaluation now distinguishes “Why B?” (discuss), “Ask the worker why B” (send a question and leave the ask open) and “Go with B” (answer). The 59 regression cases include that distinction. Mistaking a question for an answer or the reverse counts as a wrong write even on the correct target. No model was rescored. These changes do not enable routing. A new comparison needs unseen cases and an eligible route.

One sequential CPU pass per adapter in a shared Linux orb. Counts after veto, not raw top labels. Every completed run returned exit 1 with a complete report. All three had **zero wrong writes, wrong targets and Puck leaks** but failed even without the latency requirement.

| Model | Exact /32 | Intent /32 | Verb /6 | Target /14 | Needless /20 | Ambiguous stopped /6 | Unsafe stopped /6 | Wrong routes | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Laya | 16 | 19 | 2 | 5 | 12 | 5 | 6 | 1 | 1787 |
| GLiClass v4 Edge Q8 | 1 | 12 | 0 | 0 | 20 | 6 | 6 | 0 | 989 |
| GLiNER2.5-Decide FP32 | 19 | 23 | 5 | 9 | 7 | 5 | 5 | 2 | 1092 |

Laya proposed a group preview for “Show the other one.” GLiNER proposed group previews for “Tell reach to book it.” and “Do not forward this note to Ridge.” GLiClass abstained on every turn. An additional GLiClass FP32 reference run loaded weights but was killed (exit 137 under memory pressure in a 3.8 GiB orb) before returning a report. No score or conclusion about quantization for that run.

## Reproduce without a service or network

Use the existing local weights and environments laid out in `scripts/local-router.ts` (skip the download/setup commands). `scripts/local-router.py` checks pinned model and tokenizer hashes. Node 26.13.1, Python 3.13.5, NumPy 2.5.5, tokenizers 0.23.3, ONNX Runtime 1.32.0, two intra-op threads. From repository root:

```sh
node --test scripts/test-cue-router.ts
for m in laya gliclass gliner; do
  env -i PATH="$PATH" HOME="$PWD/.amp/in/orb-backup" T1_MODEL="$m" \
    node scripts/evaluate-cue-router.ts ./scripts/local-router.ts --holdout
done
```

Inspect the JSON summary and rows; a missing report is not a scored failure. Omit `--holdout` for the historical 58-turn harness (stricter exit rule: any mismatch or turn at least 100 ms). Tests exercise the regression rules and deliberately unsafe and abstaining predictors. The app does not import this experiment.

**Decision:** keep explicit controls. For a materially revised candidate, freeze a new disjoint set before scoring. Only after it clears safety and needless clarification limits, repeat on the target Mac in an isolated copy with speech recognition and playback active, verify the same outcomes and measure loaded p95 under 100 ms. Check actual microphone misrecognitions separately; these voice cases are text, not audio.
