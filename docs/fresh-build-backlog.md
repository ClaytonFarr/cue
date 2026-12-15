# Fresh build backlog

See also the [five Lane P findings](lane-p-backlog.md) and [three fallback decisions](lane-p.md).

Open, nonblocking findings from [M0 independent review](m0-baseline.md) on `32dfda9` (O, Dec 15, 2026):

- **Guard coverage.** `scripts/test-trial.ts` still passed when the reviewer separately removed the socket send check (cap and permitted message types), default denial of unknown Amp calls, page route allowlist or runner-chat refusal. Exercise each through its caller. The tested off-list destination guard still blocked sends.
- **Refusal UI.** A 403 inside an ask route shows “Sign In to Continue” even when the owner session remains valid. Distinguish policy refusal from lost authentication.
- **Origin.** The Space worker appeared as Personal without a “started from” line. Verify the starter and last answer time survive scoped reads alongside the waiting flag.
- **Settlement.** The answered ask still said work was stopped until the person answered, even after Received and the worker's reply. Check settlement separately from delivery.
