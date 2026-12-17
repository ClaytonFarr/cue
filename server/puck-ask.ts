import { setTimeout as delay } from 'node:timers/promises';

/** What a one-shot Puck reading needs: a new conversation, its latest finished reply, a send and an archive. */
export type PuckAskIO = {
  start: (title: string) => Promise<string>;
  last: (thread: string) => Promise<{ message: string; text: string } | undefined>;
  send: (thread: string, prompt: string, signal?: AbortSignal) => Promise<void>;
  archive: (thread: string) => Promise<void>;
  /**
   * Readings started and not yet archived, kept across helper restarts. A restart ends a reading before its archive
   * step, which left it in Amp's Puck list (O 2026-12-08); the next reading archives such leftovers first.
   */
  unarchived?: { read: () => string[]; write: (threads: string[]) => void };
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
};

/**
 * One prompt to Puck in a conversation of its own, returning its reply text (decided 2026-12-08: background Puck
 * conversations are one-shot). Each reading starts a new conversation, so Puck never re-reads earlier readings and a
 * late reply can never answer another prompt. The conversation is archived as soon as the reply is read, or when the
 * reading fails, so it leaves Amp's Puck list and Cue's; one a restart or a failed archive left behind is archived
 * before the next reading starts.
 */
export function puckAsker(io: PuckAskIO) {
  const running = new Set<string>();
  const failed = new Map<string, number>();
  // Losing the record of a reading is acceptable; losing the reading or its answer is not.
  const note = (add: string | null, remove: string | null) => {
    if (!io.unarchived) return;
    try {
      const ids = io.unarchived.read().filter(id => id !== remove);
      io.unarchived.write(add && !ids.includes(add) ? [...ids, add] : ids);
    } catch (e: any) { console.error(`cue: could not record background readings: ${e.message}`); }
  };
  // An archive that fails three times (the thread may be gone) is dropped from the record.
  const archive = (thread: string) => io.archive(thread).then(() => note(null, thread), e => {
    console.error(`cue: could not archive background reading ${thread}: ${e.message}`);
    const n = (failed.get(thread) ?? 0) + 1;
    failed.set(thread, n);
    if (n >= 3) note(null, thread);
  });
  return async (title: string, prompt: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    // Leftovers from an earlier run, or whose archive failed; one still running here is not a leftover.
    for (const old of io.unarchived?.read() ?? []) if (!running.has(old)) await archive(old);
    signal?.throwIfAborted();
    const thread = await io.start(title);
    running.add(thread);
    note(thread, null);
    try {
      signal?.throwIfAborted();
      await io.send(thread, prompt, signal);
      // Puck's finished reply is read from its message pages (O 2026-12-07: waiting for an idle agent_state never
      // resolved on a live run, although Puck had replied).
      let interval = 3000;
      for (const end = Date.now() + (io.timeoutMs ?? 300_000); ; ) {
        await (io.wait ? io.wait(interval) : delay(interval, undefined, { signal }));
        signal?.throwIfAborted();
        // A throttle applies to reads. Keep the original prompt and wait on this conversation only.
        const reply = await io.last(thread).catch(e => {
          if (e.ampCode !== 'rate-limit-exceeded' || Date.now() + 60_000 > end) throw e;
          console.info('cue reading: history throttled, waiting 60s');
          interval = 60_000;
        });
        signal?.throwIfAborted();
        if (reply) return reply.text;
        if (interval < 15_000) interval = Math.min(interval * 2, 15_000);
        if (Date.now() > end) throw Object.assign(new Error('Puck did not answer in 5 minutes; nothing was saved'), { status: 504 });
      }
    } finally {
      await archive(thread);
      running.delete(thread);
    }
  };
}
