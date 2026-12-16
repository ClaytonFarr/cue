// A control applies only to the displayed offer. Never strip trailing edits.
export function quoteControl(text: string) {
  const value = text.trim().replace(/[ \t]+/g, ' ');
  if (/^(?:(?:yes|yeah|ok|okay),? )?(?:please )?(?:send|forward) (?:it|that|this|(?:the |that |this )?(?:quote|message))(?: to the worker)?(?:,? please)?[.!]?$/i.test(value)) return 'confirm';
  if (/^(?:no|cancel|stop|never\s*mind|(?:do not|don['’]?t) send(?: it)?)[.!]?$/i.test(value)) return 'cancel';
}
