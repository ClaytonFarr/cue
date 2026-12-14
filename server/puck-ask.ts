/** What a one-shot Puck reading needs: a new conversation, its latest finished reply, a send and an archive. */
export type PuckAskIO = {
  start: (title: string) => Promise<string>;
  last: (thread: string, submitted: string, prompt: string) => Promise<{ message: string; text: string } | undefined>;
  send: (thread: string, prompt: string) => Promise<string>;
  archive: (thread: string) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
};

/**
 * One prompt to Puck in a conversation of its own, returning its reply text (decided 2026-12-08: background Puck
 * conversations are one-shot). Each reading starts a new conversation, so Puck never re-reads earlier readings and a
 * late reply can never answer another prompt. The conversation is archived as soon as the reply is read, or when the
 * reading fails. The scoped conversation store retains failed archives for restart.
 */
export function puckAsker(io: PuckAskIO) {
  const wait = io.wait ?? (ms => new Promise<void>(res => setTimeout(res, ms)));
  return async (title: string, prompt: string) => {
    const thread = await io.start(title);
    try {
      const submitted = await io.send(thread, prompt);
      // Puck's finished reply is read from its message pages (O 2026-12-07: waiting for an idle agent_state never
      // resolved on a live run, although Puck had replied).
      for (const end = Date.now() + (io.timeoutMs ?? 300_000); ; ) {
        await wait(3000);
        const reply = await io.last(thread, submitted, prompt);
        if (reply) return reply.text;
        if (Date.now() > end) throw Object.assign(new Error('Puck did not answer in 5 minutes; nothing was saved'), { status: 504 });
      }
    } finally {
      try { await io.archive(thread); } catch { console.error('cue: reading cleanup pending'); }
    }
  };
}
