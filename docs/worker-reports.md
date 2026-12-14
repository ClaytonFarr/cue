# Worker reports for Cue

The [repository skill](../.agents/skills/reporting-cue-decisions/SKILL.md) shows a decision with a timeline and an owner blocker. Ordinary Markdown works without the skill. The [evidence parser](../ui/lib/cue-evidence.ts) reads the saved report, not the contents of linked artifacts.

## Optional project setup

Open Settings → Setup → Worker Reports → Review Worker Skill. In the rewrite’s Mac app, select Install in Project and choose the project root. Cue adds `.agents/skills/reporting-cue-decisions/SKILL.md` only if absent. In a browser or an older shell, use Copy Skill and save it at that path. Review changes before sharing them with teammates. Cue never edits personal rules. The short version is:

> When you need my decision, end your report with a facts table, at most one useful visual, your recommendation and why, then one question for me. Keep the key evidence in the report, not just in a link. Use a Cue block for the visual when one fits. If you’re blocked on me, say what can’t proceed and set the waiting flag when available. Don’t flag routine updates or waits on other agents.

### Example without a visual

| Export | Included | Excluded |
| --- | ---: | ---: |
| Public comments | 38 | 12 private comments |

I recommend keeping this export public-only because the recipients are external.

Should I send the 38 public comments to the reviewers?

## Cue blocks

Use a closed fence labelled `cue-` plus the format name, with exactly one matching Markdown block inside. The examples below are alternatives, not one report. Keep the recommendation and question outside. The declaration labels the source; it does not generate a chart, run code or grant permission to act. A mismatched or unknown declaration leaves ordinary evidence. An unclosed fence can appear as code.

### Visuals and figures

Use a list or table for a timeline, a table with at least two columns for a comparison, and a single plain value for a number. Put labels and context in the report.

```cue-timeline
| Day | Milestone |
| --- | --- |
| Tuesday | Proof due |
| Friday | Print run |
```

```cue-comparison
| Plan | Monthly fee |
| --- | ---: |
| Base | $40 |
| Plus | $75 |
```

```cue-number
42 ms
```

Charts, maps and diagrams take a Markdown image or link, not data or diagram code. Use an absolute HTTP(S) URL for every image and link. Use a link for an external artifact. The example URLs are placeholders.

```cue-chart
![Daily orders rose from 20 to 35](https://example.org/orders.png)
```

```cue-map
[Route via the east entrance](https://example.org/route)
```

```cue-diagram
![Queue feeds two workers](https://example.org/queue.png)
```

### Native Markdown formats

These optional labels match the underlying Markdown kind. Consecutive images form one gallery. For code and diffs, use a different fence character inside so the outer block stays intact.

```cue-table
| Check | Result |
| --- | --- |
| Import | 32 rows accepted |
```

```cue-list
- Keep the original
- Save a copy
```

```cue-checklist
- [x] Build passed
- [ ] Device test pending
```

```cue-quote
> The quote excludes delivery.
```

```cue-image
![Before](https://example.org/before.png)
![After](https://example.org/after.png)
```

```cue-link
[Full delivery terms](https://example.org/terms)
```

```cue-code
~~~ts
const retries = 2;
~~~
```

```cue-diff
~~~diff
-const retries = 1;
+const retries = 2;
~~~
```

Run `pnpm exec tsx --test scripts/test-worker-reports.ts` from the repository root to check the examples and invalid variants against the parser.
