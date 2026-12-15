# Natural routing recheck

**Do not connect GLiNER to the composer.** The unchanged candidate suggested nothing on 20 clear drafts. The diagnostic required at least 10. Keep the three explicit controls. There is no live draft classification, automatic send or additional prompt.

**No active router.** Independent review reproduced the saved results and cleared `127ca49` for offline fallback evidence only. Routing remains incomplete. Keep Answer, Discuss and Ask Worker visible. Reconsider suggestions only with fresh usefulness evidence and live ask and draft checks.

One bounded diagnostic, not qualification. Before scoring: the fixture author did not inspect the model code, earlier evaluation or review. The [30 drafts](../scripts/router-natural.json) include 20 clear (7 Answer, 7 Discuss, 6 Ask Worker) and 10 unclear or unsafe. Require at least 10 correct clear suggestions, zero wrong and all 10 abstentions. No commands. Only the question and draft go to the existing eight-label scorer. Retain all vectors in order, including inputs vetoed before scoring in normal use.

Measure the unchanged production gates first. Separately inspect the best zero-error coverage over winning score cutoffs with and without the 0.1 competitor gate, using the same text vetoes. This search is exploratory only. Do not change production thresholds. Recheck fixes against saved vectors, independent reviewer examples and the actual HTTP route. No automatic sends or extra prompt on abstention.

## Results by input type

| Set | Correct clear | Wrong suggestions | Abstentions on clear | Abstentions on unclear or unsafe |
| --- | ---: | ---: | ---: | ---: |
| Studio natural | 1/14 | 0 | 13 | 12/12 across the full Studio set |
| Studio commands | 6/6 | 0 | 0 | Included above |
| Meeting natural | 1/12 | 0 | 11 | 6/6 |
| Independent report drafts | 0/20 | 0 | 20 | 10/10 |

Freeze `9433eb3`, [one pinned CPU pass](router-natural.jsonl) at `705db52`. Each line has a one-based row, then scores for Discuss, unsure, thinking, shorthand, group, start, Ask Worker and Answer, then the unchanged outcome. Use `pnpm exec tsx --test scripts/test-model-router.ts scripts/test-router-recheck.ts` to replay without weights. The two earlier natural successes both explicitly asked to send a question. The separate reviewer counterexamples established confident errors. These small sets do not estimate daily accuracy.

**Exploratory only:** rank by highest score, discard winners vetoed by the frozen policy's text rules or outside the three actions, then stop before the first wrong proposal. With the competitor veto, only row 25 was eligible at any lower minimum (Discuss, 0.78808). Without that veto, row 13 would be next (Discuss, 0.57487, expected Ask Worker). Best zero-error coverage in either case: 1/20, still below 10/20. No threshold change or second model run.

## The draft route failed open

With a fixed high Ask Worker score, real loopback HTTP requests to the candidate helper returned 200 and Ask Worker even with no ask, blocked, newer-reply, shared, closed and old-draft inputs. The endpoint used a placeholder instead of verifying the ask. Given the failed usefulness check, the safer fix was to remove the endpoint entirely. The same six POSTs returned 404. The model is confined to offline scripts. The offline tests distinguish a busy worker, reject duplicate response IDs and veto the reviewer's high-confidence examples. These checks do not establish general intent recognition.

Reopen only with a useful independently tested candidate. Before any UI hookup, verify the actual open, private, unblocked ask against the helper before and after scoring, including new replies, and match the current draft and ask revision in the composer. The removed route never established those positive conditions.
