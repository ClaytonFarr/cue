# What the earlier rewrite experiments ruled out

Historical observations (O, December 12, 2026), not acceptance results. These were separate synthetic experiments. The original runners are not part of this checkout. `docs/rewrite-plan.md` records the integration decisions; `docs/rewrite-coverage.md` tracks what the normal app has demonstrated since.

| Experiment | What went wrong | Regression to keep |
|---|---|---|
| Destination checks | Despite 23 passing checks, only three of eight additional destination changes were blocked. Changes to mode, parent, tools, project or participation reached both simulated send and archive. A stricter inspection blocked all ten unsafe cases in a separate 12-case suite. | Recheck the destination before any effect. Local permission checks alone did not establish isolation for the special no-tools experiment. No live attempt was made. |
| Report before receipt | A report arriving first ended receipt checks early at both 5 and 20 seconds. After the fix each case read again once and confirmed delivery. A failed read still left delivery unknown. Each case had just one simulated send. | Check receipt evidence independently of worker progress. Never repeat the send to find out. |
| Restart timing | Restart initially delayed both receipt and report to about 30 seconds. Preserving deadlines restored the separate observations at about 5 and 12 seconds without replay. | Check when recovery runs as well as how many times the worker is entered. These are fixture timings, not service guarantees. |
| Scripted judgment | On 24 cases one scripted judge produced 11 false closures, four wrong quotes and one invalid result. A different control that accepted quotes indiscriminately produced 12 false closures. Neither tested a real model. | Check that the evidence answers the question, not just that the quoted text exists. |
| Speech interruption | After a simulated 902 ms pause, the loop produced one draft and one urgent question, with no send. | Preserve the draft across an interruption. This did not test a microphone or WebRTC, or establish a silence threshold for sending. |
