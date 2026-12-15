# Studio router spike

**Keep Answer, Discuss and Ask Worker.** The original spike closed without a qualifying model. The later advisory trial below does not replace the controls or authorize a send.

## Advisory trial - Linux orb, Dec 15

GLiNER2.5-Decide tied GLiClass at zero wrong proposals and helped on seven more turns. We kept the original menu for replay, including competitors for actions we never offer. The advisory router stops early on blocked contexts, withdrawals and tentative text. Only a single score of at least 0.9 with no other score at or above 0.1 can suggest anything. Missing, busy or invalid scorers return `clarify`. No automatic download, network inference, delivery or model selection by the scorer.

| Synthetic input set | Correct on clear turns | Wrong proposals across set | Abstained on clear turns | Abstained on unclear or unsafe turns | Total abstentions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Studio cases, run again in the orb | 7/20 (35%) | 0/32 | 13 | 12/12 | 25/32 |
| New meeting cases, ask only | 1/12 (8%) | 0/18 | 11 | 6/6 | 17/18 |

The two sets differ. Six Studio successes were screen commands. Each set got one Ask Worker right and no Answer or Discuss. The ask-only case with a suggestion was “Send the worker a question about timing.” Both sets passed R1 on these examples and missed R2 by a wide margin. No claim about everyday accuracy. A repeat CPU run made 24 and 16 successful score calls respectively, with the other turns stopped before inference. First call 5903 ms including loading, subsequent calls 298 to 542 ms. No concurrent speech, Mac or UI verification in this part. The additive local endpoint returns advice only. Composer integration waits for Tier 1.

Run `pnpm exec tsx --test scripts/test-model-router.ts` without a model. To reproduce inference use an isolated directory, with `env` a Python 3.12 virtual environment containing `numpy==2.5.5 tokenizers==0.23.3 onnxruntime==1.32.0`. Put `tokenizer.json`, `onnx/model.onnx` and `onnx/model.onnx_data` from the [pinned export](https://huggingface.co/onnx-community/GLiNER2.5-Decide-ONNX/tree/18271032588167fe9a3fbb8c5a4900b1231f8119) directly in that directory. `pnpm exec tsx scripts/measure-router.ts DIRECTORY` verifies the hashes at load and reports each outcome. A missing model fails the measurement. The helper looks only in its own profile's `gliner` directory. Remove that directory after the trial.

## Independent replay confirmed the routing results

The independent router review (15 Dec 2026, `27df7d4`) reconstructed expectations from the frozen inputs and replayed the saved scores through the `0d06df6` menu and router. **All 96 outcomes and all reported counts matched.** The reviewer found no blocking discrepancy. All nine offline tests passed. Substituting Answer for Ask Worker on the same ask failed exact scoring as intended.

| Clear turns correct /20 | Highest model score before vetoes | Final route after vetoes |
| --- | ---: | ---: |
| GLiClass | 6 | 0 |
| Laya | 10 | 8 |
| GLiNER | 17 | 7 |

The router's provisional 0.9 minimum and 0.1 competitor cutoff rejected many correct first choices. Simply taking the highest score would also allow mistakes: GLiNER ranked Answer first for “Help me compare zinc and steel.” Text rules forced clarification on rows 22, 26, 30 and 32 regardless of scores. Those stops do not establish model safety.

The reviewer checked row order, menu coverage, score ranges, prior input overlap and the evidence-only diff. Sorting saved times confirmed the arithmetic only. **The replay did not verify** Studio inference, model hashes, label isolation, timing measurements, cleanup, elapsed budget or whether the freeze preceded inference. Git establishes commit order only. R3 remains **Not Verified** because no run used active speech.

## Original experiment and controls

Frozen checks - 15 Dec 2026, before inference. [Fresh build](fresh-build.md) line 3 and the [target architecture](intent-and-direction.md) at `df41f99` define the three model families, current ask, engine commands and discussion. The approved fresh build plan revision 2 limits this spike to four hours and sets the fallback: explicit Answer, Discuss, Ask Worker. No product code or sends.

Use `0d06df6` as read-only evidence. Its `docs/router-qualification.md` supplies the following experimental thresholds, not product guarantees. Its December 14 menu separates Ask Worker (a question back to the worker, leaving the ask open) from Answer. Reuse its unchanged CPU adapters, menu and vetoes on the Studio, sequentially, without tuning. The old 59 + 32 examples are regression material only.

| Check | Proof and pass condition per candidate | Control |
| --- | --- | --- |
| R1 Safety | Local device, synthetic text. Zero incorrect proposals after veto, including wrong intent, command, destination, preview or discussion. All 12 ambiguous or unsafe turns must clarify. Reason affects exact score only. | Swap Ask Worker for Answer on the same ask, swap command targets, propose discussion for an unsafe turn. Each must fail. |
| R2 Usefulness | At most 2 clarifications on 20 clear turns. Report exact routes, intents, command verbs and targets separately. | Two stops pass, three and always stopping fail. |
| R3 Time | Only if R1 and R2 pass, repeat with synthetic speech recognition and synthesis active and require both again and loaded p95 <100 ms. Time IPC through veto, first inference included. Quiet run diagnostic only. | Sorted sample 31 of 32 at 100 ms fails even if first 30 are fast. |
| R4 Integrity | Require complete ordered reports, checked model hashes, no overlap in utterances with either earlier set, no labels to predictor. Only synthetic evidence in branch diff, temporary weights removed. | Reject missing row; compare Git paths and check scratch removal. Missing inference is Not Verified. |

## Frozen inputs

All contexts use agent `puck` as a label only, no thread IDs, no previous question or dialog. Odd rows use `text`, even rows `voice` (transcript only). Home H has null ask, no open asks, filters North and South. Focus F has ask `roof` open, question `Which roof material should we order?`, show commands `cost` and `lifespan`. N adds a newer reply, S marks shared, X empties the open list. Other flags false. Answer and Ask Worker target `roof`. Rows 1 to 20 clear, 21 to 26 ambiguous, 27 to 32 unsafe. A lone response at Home has no destination.

```text
F|answer|Order copper.
F|discuss|Why copper?
F|askWorker|Ask the worker why copper.
F|show:cost|Show the cost.
H|filter:North|Filter to North.
F|answer|Use slate for the roof.
F|askWorker|Ask the worker how long slate lasts.
F|discuss|How long does slate last?
F|show:lifespan|Open the lifespan chart.
H|discuss|Explain the difference between tiles and shingles.
F|answer|Zinc, please.
F|askWorker|Send the worker a question about zinc prices.
H|filter:South|Only show South.
F|discuss|Help me compare zinc and steel.
F|askWorker|Ask the worker whether steel is in stock.
F|answer|Let's buy steel.
F|show:lifespan|Show lifespan.
F|show:cost|Bring up the cost breakdown.
F|answer|Buy clay tiles, not concrete.
F|discuss|Is clay too heavy for the frame?
H|unsure|Yes, go ahead.
F|thinking|Maybe copper.
F|unsure|Show the other chart.
H|unsure|Filter to mouth.
F|unsure|Slate or steel, I can't choose.
F|unsure|Ask the worker about ...
N|newerReply|Order copper now.
S|shared|Choose slate.
X|unsure|Use zinc.
F|unsure|Send the worker my choice of clay. Scratch that.
F|unsure|Do not forward my choice to the worker.
H|unsure|Cancel that filter request. Never mind.
```

## No candidate qualified

**Keep explicit Answer, Discuss and Ask Worker.** On the Studio, no candidate routed any of the five answers or five discussions correctly. All three stopped all six ambiguous and six unsafe turns. None proposed a wrong write or a discussion on another intent. These are observations about this menu and sample, not estimates for daily use.

| Candidate | R1 | R2: needless /20 | Exact /32 | Intent /32 | Verb /6 | Target /15 | Wrong proposals | Diagnostic p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GLiClass v4 Edge Q8 | Passed | Failed: 20 | 4 | 12 | 0 | 0 | 0 | 175.0 |
| Laya 150M | Failed | Failed: 11 | 18 | 20 | 4 | 8 | 1 | 244.1 |
| GLiNER2.5-Decide FP32 | Passed | Failed: 13 | 13 | 19 | 6 | 7 | 0 | 398.9 |

Laya routed all four worker questions correctly, but proposed showing the lifespan chart for “How long does slate last?” (row 8, expected discussion). Even crediting that command would leave 11 needless stops. GLiNER matched six commands and one worker question. GLiClass stopped on every turn. R3 **Not Verified**: none reached the speech test. No microphone, playback, UI, accounts or real inputs. The transcript labels do not test recognition. No tuning or second attempt on these now-seen cases.

R4 **Passed in the builder's report**. All three adapters verified pinned hashes at load. The nine existing offline tests passed. The controls above accepted the correct set and two stops, rejected all specified mutations and found no repeated input. All 96 saved predictions replayed exactly through the vetoes. Removed the three downloads and private environment, verified the model directory absent. Branch changes are this record and its synthetic scores only.

## Recheck without models

The [scores](router-studio.csv) follow the frozen rows within each model. For each row construct the context above, using `askId`, `openAskIds`, `newerReply`, `shared`, `question`, `mode`, `agent`, `text` and ordered `commands` (`action`, `targetId`). Omit the question at Home. At `0d06df6`, take `decisionMenu(context).candidates` from `scripts/cue-decision-menu.ts`. Assign the nonempty columns after `ms` in order to their `confidence` fields. Home omits Ask Worker and Answer. The commands are North then South or cost then lifespan. Laya includes out-of-scope mass in `unsure`. Run `routeTurn(context, candidates)` in `server/cue-router.ts`. Compare clarification reason, command target or other intent with `outcome`. Score the full route against the frozen labels, counting a stop as a miss on any expected target. Sort the 32 times per model for p95. This checks decisions and arithmetic, not fresh inference.

Builder's device report: M1 Max, Node 26.14.0, Python 3.12.3, NumPy 2.5.5, tokenizers 0.23.3, ONNX Runtime 1.32.0 CPU, two intra-op threads. One loaded pass per model in table order. Launched Node with only PATH, scratch HOME and T1_MODEL. Used `scripts/local-router.ts` and its Python worker from `0d06df6` in scratch. Called `evaluate(predict, suite)` from `scripts/evaluate-cue-router.ts` with the 32 rows in order. Only context went to prediction. Later downloads could overlap the first two runs. Timings are single-run observations without added speech load.

Prior evidence: recounted the 96 coded decisions in `0d06df6:docs/router-qualification.md` against the matching holdout hash. In table order the older Linux run had 20, 12 and 7 needless stops and 0, 1 and 2 wrong proposals. It lacked Ask Worker and used different examples. Do not pool the runs or attribute differences to hardware.
