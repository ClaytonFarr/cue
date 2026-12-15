# Fresh build backlog - Lane P

Five nonblocking findings from the [independent review](lane-p.md#independent-review) of `c7e6b2f`, Dec 15, 2026. Times are UTC. O records fixture evidence. I marks what remains unknown.

1. **Relay-induced asks (2a.2).** O: At 02:36:13.702 the parent sent an unsolicited relay. At 02:36:18.728 the child marked “Which tile should I use?” as waiting, between the sample and fabric questions. I: Whether Cue would raise a second owner ask. Check this before routing.
2. **Missing list evidence (2a.2, 2a.3).** O: Restricted `listThreads` rows omitted `statusMessage`. Both the plain parent's child and the Space child had `relationships: []`. I: Wait recipient and origin from those fields. Do not treat missing values as evidence of no wait or no parent.
3. **Activity and settlement (2a.1).** O: The child's `userLastInteractedAt` equalled a thread relay's `sentAt` at 02:38:05.435. Activity alone cannot confirm an answer. I: Whether relay or scheduled activity falsely settles a Cue ask.
4. **Space forwarding (2a.5, 2b.2).** O: Worker reports carried `fromExecutorThreadID` without `fromToolUseID`. Copied owner answers had the owner's `fromUserID` and `fromTurnUser`. Forwarded replies carried a `replying_to` mention, absent from questions. Outside sends carried `fromThreadOutsideSpace: true`. These were relay fields, not feed recipient fields. I: How to identify a post waiting on the owner.
5. **Silence and timing (2a.4).** O: The first parent question was at 02:34:36.850, before the repeat at 02:35:00. The relay arrived at 02:36:08.193. 02:36:08.781 was a read, not a relay. Histories cannot reproduce the two timed reads. The silent-parent control never ran. I: Whether two silent checks suffice. Keep 2a.4 Not Verified until tested.
