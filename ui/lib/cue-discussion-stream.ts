import type { ScreenMove } from './cue-screen.ts';

export type DiscussionLine = { role: 'user' | 'agent'; text: string; at: number; selection?: string; spoken?: string; direct?: boolean; citation?: ScreenMove; currentEvidence?: boolean };

/** Only the terminal transcript can replace history or supply speech. */
export async function readDiscussionStream(response: Response, check: () => void, preview: (text: string) => void): Promise<DiscussionLine[]> {
  const interrupted = new Error('Discussion interrupted. Cue will not retry it.');
  if (!response.body) throw interrupted;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', text = '';
  let lines: DiscussionLine[] | undefined;
  try {
    check();
    for (;;) {
      const { value, done } = await reader.read();
      check();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split('\n');
      buffer = frames.pop()!;
      for (const frame of frames) {
        check();
        const event = JSON.parse(frame);
        if (lines || !event || Object.keys(event).length !== 1) throw interrupted;
        if (typeof event.text === 'string' && event.text) {
          text += event.text;
          preview(text);
        } else {
          lines = event.lines;
          if (!Array.isArray(lines) || !text.trim() || lines.length % 2 || lines.at(-1)?.text !== text ||
              !lines.every((line, i) => line.role === (i % 2 ? 'agent' : 'user') && typeof line.text === 'string' && Number.isSafeInteger(line.at))) throw interrupted;
        }
      }
      if (done) {
        if (buffer || !lines) throw interrupted;
        return lines;
      }
    }
  } catch {
    void reader.cancel().catch(() => {});
    check();
    throw interrupted;
  } finally {
    reader.releaseLock();
  }
}
