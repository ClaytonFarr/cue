/** What one Puck conversation needs: its saved state, a new conversation, its latest finished reply, and a send. */
export type PuckAskIO = {
  load: (name: string) => { thread: string; chars?: number } | null;
  save: (name: string, state: { thread: string; chars: number }) => void;
  usable: (thread: string) => Promise<boolean>;
  start: (title: string) => Promise<string>;
  last: (thread: string) => Promise<{ message: string; text: string } | undefined>;
  send: (thread: string, prompt: string) => Promise<void>;
  budget: number;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
};

/**
 * One prompt to Puck in a dedicated conversation per name, returning its reply text. Puck re-reads its conversation on
 * every turn, so a new one starts once the earlier prompts hold one reading budget. A reply is matched to its prompt
 * only by being the next one, so prompts to one conversation take turns (two plans at once could otherwise take each
 * other's split), and a prompt that fails or times out retires the conversation, so its late reply is never taken as
 * the answer to the next prompt.
 */
export function puckAsker(io: PuckAskIO) {
  const wait = io.wait ?? (ms => new Promise<void>(res => setTimeout(res, ms)));
  const queues = new Map<string, Promise<unknown>>();
  async function now(name: string, title: string, prompt: string) {
    let r = io.load(name);
    if (!r || (r.chars ?? 0) >= io.budget || !(await io.usable(r.thread))) r = { thread: await io.start(title), chars: 0 };
    const thread = r.thread;
    io.save(name, { thread, chars: (r.chars ?? 0) + prompt.length });
    try {
      const before = (await io.last(thread))?.message;
      await io.send(thread, prompt);
      // Puck's finished reply is read from its message pages (O 2026-12-07: waiting for an idle agent_state never
      // resolved on a live run, although Puck had replied).
      for (const end = Date.now() + (io.timeoutMs ?? 300_000); ; ) {
        await wait(3000);
        const reply = await io.last(thread);
        if (reply && reply.message !== before) return reply.text;
        if (Date.now() > end) throw Object.assign(new Error('Puck did not answer in 5 minutes; nothing was saved or sent'), { status: 504 });
      }
    } catch (e) {
      io.save(name, { thread, chars: io.budget });
      throw e;
    }
  }
  return (name: string, title: string, prompt: string) => {
    const run = (queues.get(name) ?? Promise.resolve()).then(() => now(name, title, prompt));
    queues.set(name, run.catch(() => {}));
    return run;
  };
}
