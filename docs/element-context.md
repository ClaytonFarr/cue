# Element context, version 1

Status 2026-11-28. How a picked element travels from the picker to the shaping agent. Agent-agnostic. Code: `shaper/core/element-context.ts` (type and text form), `shaper/ui/picker.ts` (picker).

## Fields

| Field | Required | Meaning |
| --- | --- | --- |
| `text` | yes | Visible text, whitespace collapsed, at most 200 characters (`…` when cut); may be empty, and the Text line is then left out. |
| `selector` | yes | CSS selector, at most 6 steps, starting at the nearest ancestor with an ID. Uses up to two of an element's own classes (not Svelte's `svelte-*` hashes) and `:nth-of-type` among same-tag siblings. |
| `structure` | yes | Parent and its first 12 children, the picked one in `[brackets]`; then the element's outer HTML, at most 300 characters. |
| `route` | yes | Path, query and hash inside the app, without the preview prefix (`/preview/<draft>`) or `embedded=1`. |
| `loc` | no | Source hint `{file, line, column}` from a framework adapter. Today: Svelte dev builds (`__svelte_meta.loc`, nearest ancestor that has it). A hint only; the agent must work without it. |

A request carries typed text items, any number of elements, and pasted screenshots. Screenshots go to the agent as files in the draft folder (`.shaper-tmp/shots/`, ignored by Git).

## Text form sent to the agent

```text
Picked elements (element context v1):
1. main > section.chat > header > h1
   Text: "Custom client test chat"
   Route: /?chat=T-…
   Source hint: components/ChatView.svelte:102:6
   Structure: header > [h1] span.state
   Element: <h1 class="svelte-1x2y3z">Custom client test chat</h1>
```

## Later

- Two-way status on the picked element (acknowledged, working, done, question), as Agentation and Tencil do.
- A native app fills the same base layer with a view tree and a screenshot.
- Version the format when a field changes meaning.
