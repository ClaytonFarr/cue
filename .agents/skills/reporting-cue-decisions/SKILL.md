---
name: reporting-cue-decisions
description: Formats a worker report for Cue when the owner needs to choose, approve or unblock work. Use for decisions addressed to the owner, not routine updates or questions for another agent.
---

# Report one decision to the owner

End the report with these parts in order:

1. A Markdown facts table. Keep the key evidence, units, qualifications and unknowns in the report itself so the owner can decide without opening a link.
2. At most one visual, only if it adds something to the table. When a [Cue block](../../../docs/worker-reports.md#cue-blocks) fits, put one matching Markdown block inside its fence. Otherwise use ordinary Markdown. Keep captions and explanations outside the fence.
3. Your recommendation and the fact that supports it.
4. One direct question the owner can answer.

If you cannot proceed without the owner, say what is blocked and set the thread's waiting flag if available. Don't flag an optional choice or a wait on another agent.

## Example: booking a delivery

I’m blocked on your approval before I can book the courier.

| Service | Quote | Arrival |
| --- | ---: | --- |
| Standard | $30 | Friday |
| Express | $55 | Wednesday |

```cue-timeline
- Wednesday: Express arrives
- Thursday: installation team on site
- Friday: Standard arrives
```

I recommend Express because Standard arrives after installation.

Do you approve the $55 Express booking?
