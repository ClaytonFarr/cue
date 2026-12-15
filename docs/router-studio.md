# Studio router spike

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
