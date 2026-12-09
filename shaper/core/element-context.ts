/**
 * Element context, version 1: how a picked element travels from the picker to the agent.
 * Documented in docs/archive/element-context.md. Agent-agnostic; source location is an optional hint.
 */
export const ELEMENT_CONTEXT_VERSION = 1;

export type PickedElement = {
  /** Visible text, whitespace collapsed, at most 200 characters. */
  text: string;
  /** CSS selector from the nearest element with an ID, at most 6 steps. */
  selector: string;
  /** Parent and siblings (the picked one in brackets), then the element's outer HTML (at most 300 characters). */
  structure: string;
  /** Path, query and hash inside the app, without the preview prefix. */
  route: string;
  /** Optional source hint from a framework adapter (today: Svelte dev builds). */
  loc?: { file: string; line: number; column: number } | null;
};

/** The element block of a request, as the agent reads it. */
export function elementsText(elements: PickedElement[]) {
  return (
    `Picked elements (element context v${ELEMENT_CONTEXT_VERSION}):\n` +
    elements
      .map((e, i) =>
        [
          `${i + 1}. ${e.selector}`,
          e.text && `   Text: "${e.text}"`,
          `   Route: ${e.route}`,
          e.loc && `   Source hint: ${e.loc.file}:${e.loc.line}:${e.loc.column}`,
          `   Structure: ${e.structure}`,
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n')
  );
}
