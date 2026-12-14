# Independent review - December 14, 2026

**Use an isolated copy for evaluation. Keep the daily app and profile separate.** The default Mac trial lists work. The full helper can take two successive decisions offline. Neither result proves the full planned app on a real account. See [acceptance](rewrite-coverage.md) for the current product and Mac evidence.

## The private example does not block other work

The [rule review](rewrite-plan.md#rule-review---december-14) reconciles the decisions from architecture r106, build notes r14 and the revision 26 plan. The decision record “How the engine confirms an answer arrived” and the earlier implementation (`f2e4386`, `server/coordinator-service.ts:202-205`) identify a message by destination and ID. The earlier code checked the user role. It did not require a named author on every message. The later discovery and receipt filters (`dce00a1`, `ca424f7`) conflated separate questions:

- Is someone waiting? Show linked work without assigning it. A matching private flag can support a provisional decision without authorizing a model read.
- Did Cue's answer arrive? Check the previously claimed socket ID, destination, exact words and complete history. Reject conflicting evidence. An ID returned by the CLI after submission lacks the same independent proof.
- Who answered outside Cue? Require positive author evidence. Neither a receipt nor a worker report proves completion or authorizes another send.

O: Amp can omit the sender. I: the exact timestamp match across live feeds and the full signed-in decision loop still need proof. Do not replay the old send or require a new private thread to continue unrelated tests. A live write requires separate authority. Keep group sending off until the six child and Space checks and audience verification pass. Automatic routing and direct providers remain disabled pending qualification. Phone and always-on operation are deferred by design.

## What the offline probes caught

| Candidate | Observed with synthetic data | Current check |
| --- | --- | --- |
| `587a236`, `f5eb217` | Missing sender data hid the next decision. Standalone questions improved first. Linked work could still show an all-clear. | `test-cue-integrated.ts` checks provisional asks and inspection. See acceptance for the later Home and Open in Work visual checks. |
| `88166a1` | A changed answer under the same ID stayed unconfirmed but exposed a new decision and allowed a second send. A different author, relay or automation did not. | Conflicting echoes must keep the original decision open, the report separate and the worker log at one write after restart. |
| `4db5461` | A schedule or event without the automation flag could earn a receipt. Contradictory dialog events could close an ask. A queue sighting could disappear before the next check. | `test-cue-integrated.ts` rejects automated echoes. `test-cue-producer.ts` checks malformed snapshots, revised questions and valid closure. `test-cue-transport.ts` checks socket and CLI IDs across idle close and journal restart. |
| `88166a1` | A record-only upgrade approval could leave a mixed profile. | Run the real baseline writers and readers below. `test-cue-rollback.ts` separately exercises approved migrations, interruptions and refusal to restore over later effects. |

O: On `848f163` with the review fixtures, all 68 checks below passed. With no sender on either prompt or answer, both the plain echo and one with extra mode metadata gave two receipts for two distinct answers. The first report stayed linked after restart. The initial flag caused no model read. Inspection made only three simulated reads when signed in and none when signed out. The baseline check preserved every profile file byte for byte with neither approval or either approval alone. This tests refusal and reopening, not a downgrade after migration.

## Repeat in a fresh checkout

Use Bash and the repository's Node and pnpm versions. The profile check extracts three source files from the pinned Git commit into a disposable directory. If the clone is shallow and lacks that commit, fetch the full history first (`git fetch --unshallow origin main`). No saved account, live work, private bundle or screenshots are needed.

```sh
bash .agents/setup
pnpm exec tsx scripts/review-cue-profile.ts
pnpm exec tsx --test --test-concurrency=2 scripts/test-{cue-integrated,cue-transport,cue-rollback,coordinator-journal,cue-worker}.ts
```

To regenerate the two build products, use separate empty destinations. The builder deletes its output directory before writing.

```sh
mkdir -p .amp/in/orb-backup
out=$(mktemp -d "$PWD/.amp/in/orb-backup/rebuild-XXXXXX")
CUE_BUILD_OUT="$out/normal" pnpm build
CUE_BUILD_OUT="$out/inspection" pnpm build --read-only
```

For a visual recheck, use the disposable helper setup in `scripts/test-cue-integrated.ts` with `CUE_UI_DIR` set to the corresponding built `ui/` directory instead of the test placeholder. Use its `linked` fixture for Home and its signed-in inspection fixture for the read-only list. Keep the fake CLI, isolated environment and network interception in `scripts/fixtures/cue-amp.ts`. Compare Home at 1060 and 390 px: the linked wait must remain visible without a personal decision. Only the normal app offers Open in Work.

For subsequent reviews, retain the candidate revision, changed expectations, reproducible fixtures and observed limits in the repository. Keep profiles, raw logs, private references, generated builds and dependency trees out of Git.
