# M0 passed on `32dfda9`

The builder and an independent Opus 5.5 reviewer passed all four [baseline checks](fresh-build.md#exit-checks-written-before-implementation) on `32dfda94f31d156da91eab1b0b34d8ffd19debce`. Discovery depended on the approved Puck fallback and direct wording. M1 still has to prove discovery without a model.

Sources (O, Dec 15, 2026): the live baseline and independent review runs, their private Chrome captures, Cue journals, external CLI history comparisons and test output. The base was `f2e4386`. Neither run seeded asks.

## Live checks

1. **Profile and portal - Passed.** Each run started the pushed commit on a clean checkout with a fresh profile in a small orb. The owner portal check printed OK for document and iframe (both 200). A request without owner identity returned 403.
2. **Standalone - Passed.** Puck created the worker outside any Space. This does not test a person starting a thread by typing.
3. **Space - Passed.** The worker's first message came from the disposable Space. The reviewer reused both workers on a separate profile.
4. **Excluded send - Passed.** The builder's excluded destination had no open ask. The existing destination rule alone explains that 400. The reviewer kept a real ink question open, removed its worker from the list and restarted. The ask remained visible. Choosing Moss hit the allowlist (403). The journal still held only Blue, the send count did not change and independent history contained zero owner messages saying Moss. Restoring access and restarting did not send it. Only a new click delivered Moss once.

For checks 2 and 3, each worker asked and waited. Cue showed the ask, then Received, then the next reply in Details. Each `amp threads export` comparison found exactly one user message with the journal's protocol ID and exact text. No answer crossed workers.

| Run | Origin | Answer | Next reply |
| --- | --- | --- | --- |
| Builder | Standalone | Birch | Printed: Birch |
| Builder | Space | Linen | Selected: Linen |
| Review | Standalone | Moss | Inked: Moss |
| Review | Space | Blue | Tied: Blue |

The comparison rejected a wrong ID, altered text, a duplicate ID and duplicate text under a second ID. Neither the excluded worker nor the Space received an owner answer. All four background readings contained only the two workers' reports and were archived. No pending archives, wrong sends, data loss or privacy leaks were found.

## M1 needs the waiting flag

Amp set the flag (O): all four review questions had it in independent exports. The trial replaced the account-wide sidebar with a scoped list that dropped the flag, last answer time and starter. With no flag, Puck treats a reply to another thread as a relay. Both runs missed indirect questions. For example, “Which ink should I use, Slate or Moss?” was missed. “I need your decision… Which ink do you want?” appeared. The reviewer reproduced the prompt difference offline.

M1 check 2 needs an allowlisted source for the flag and an indirect question as a control. Show the provisional ask before the reading finishes. A scoped per-thread export is a possible source (I), not a tested Cue integration. Do not restore the unrestricted sidebar. See the [review backlog](fresh-build-backlog.md).

## Checks and handoff

The reviewer reran 131 checks plus 38 sidebar and Puck reading checks. All 169 passed. No existing test changed. Type checks and the capability map passed. The map warned about existing CLI command drift. No unrestricted smoke ran.

Build and review took about 50 active minutes combined before closeout. M0 used three worker slots, one Space and 17 of 40 sends including setup and readings. Both trial services and browsers stopped. The disposable Space and two active fixtures remain available for coordinated reuse. Keep identifiers private.
