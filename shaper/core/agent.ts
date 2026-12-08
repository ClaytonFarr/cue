import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chatRecord, trimOutput, type ChatMeta, type EngineId, type EntryBody, type RecordEntry } from './chat-record.ts';
import type { AgentProvider, Engine } from './seams.ts';

/**
 * Our agent (docs/build-plan.md, "Agent design"): our instructions and gates, our chat record, and a
 * vendor engine per turn. A session is a chat ID; its record is the source of truth. The engine can change
 * between turns: the new engine starts a fresh session of its own and resumes from the record.
 */

const now = () => new Date().toISOString();
const RECENT_TURNS = 6;

/** What a new engine reads to resume a draft: the requests so far and the recent turns, from our record. */
function resumeContext(entries: RecordEntry[], from: EngineId) {
  const turns: RecordEntry[][] = [];
  for (const e of entries) {
    if (e.type === 'turn_start') turns.push([]);
    turns.at(-1)?.push(e);
  }
  const older = turns.slice(0, -RECENT_TURNS).flatMap((t) => t.filter((e) => e.type === 'user')) as Extract<RecordEntry, { type: 'user' }>[];
  const recent = turns.slice(-RECENT_TURNS).map((t) =>
    t
      .map((e) =>
        e.type === 'user'
          ? `Request:\n${e.text}`
          : e.type === 'text'
            ? `Agent:\n${e.text}`
            : e.type === 'tool_call'
              ? `Tool ${e.name}: ${JSON.stringify(e.input).slice(0, 300)}`
              : e.type === 'turn_end' && e.status !== 'completed'
                ? `(turn ${e.status})`
                : '',
      )
      .filter(Boolean)
      .join('\n'),
  );
  return `This draft's chat continues from another engine (${from}). Its record so far:

${older.length ? `Earlier requests:\n${older.map((e, i) => `${i + 1}. ${e.text.split('\n')[0].slice(0, 200)}`).join('\n')}\n\n` : ''}Recent turns:
${recent.join('\n\n---\n\n')}

The draft's code is the source of truth: run \`git log --oneline main..HEAD\` and \`git diff main...HEAD\` to see what changed so far.

The new request follows.

`;
}

export type ShaperAgent = AgentProvider & {
  engines(): Promise<{ id: EngineId; label: string; ok: boolean; detail: string }[]>;
  setEngine(id: string, engine: EngineId): void;
  record(id: string): { meta: ChatMeta | null; entries: RecordEntry[] };
};

export function shaperAgent(o: { recordDir: string; engines: Engine[]; defaultEngine: EngineId; protectedDirs: string[] }): ShaperAgent {
  const rec = chatRecord(o.recordDir);
  const engines = new Map(o.engines.map((e) => [e.id, e]));
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  /** Running turns, by chat. */
  const running = new Map<string, { turn: string; abort: AbortController }>();
  /** Turns that ended since this process started: chat -> last turn. */
  const ended = new Map<string, { turn: string; at: number; answered: boolean }>();

  const engineOf = (id: EngineId) => engines.get(id) ?? (() => { throw new Error(`Unknown engine ${id}`); })();

  function startTurn(chat: string, text: string) {
    const meta = rec.meta(chat);
    if (!meta) throw new Error(`No such chat ${chat}`);
    if (running.has(chat)) throw new Error('The agent is already working');
    const engine = engineOf(meta.engine);
    const turn = `t-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const abort = new AbortController();
    running.set(chat, { turn, abort });
    const switched = meta.engineSession && meta.engineSession.engine !== engine.id ? meta.engineSession.engine : null;
    const prior = switched ? rec.entries(chat) : [];
    const resume = meta.engineSession?.engine === engine.id ? meta.engineSession.id : null;
    const put = (e: EntryBody) => {
      rec.append(chat, { at: now(), turn, ...e });
      bus.emit(chat);
    };
    put({ type: 'turn_start', engine: engine.id, resumedFrom: switched });
    put({ type: 'user', text });
    let answered = false;
    // A fresh engine session gets the record as context; the engine keeps our instructions in its own prompt.
    const prompt = !resume && prior.length ? resumeContext(prior, switched!) + text : text;
    void engine
      .runTurn({
        folder: meta.folder,
        instructions: meta.instructions,
        text: prompt,
        resume,
        protectedDirs: o.protectedDirs,
        signal: abort.signal,
        emit: (e) => {
          if (e.type === 'text' && e.text.trim()) answered = true;
          put(e.type === 'tool_result' ? { ...e, output: trimOutput(e.output) } : e);
        },
      })
      .then(
        ({ session }) => {
          const m = rec.meta(chat)!;
          rec.saveMeta({ ...m, engineSession: { engine: engine.id, id: session } });
          put({ type: 'turn_end', status: abort.signal.aborted ? 'interrupted' : 'completed', error: null });
        },
        (err) => put({ type: 'turn_end', status: abort.signal.aborted ? 'interrupted' : 'failed', error: String(err?.message ?? err).slice(0, 2000) }),
      )
      .finally(() => {
        running.delete(chat);
        ended.set(chat, { turn, at: Date.now(), answered });
        bus.emit(chat);
      });
  }

  return {
    id: 'shaper',
    get permissions() {
      return `Our agent, run by a vendor engine on the Mac. It reads and writes files and runs commands in its draft folder, as the Mac user. Gates: no writes outside the draft folder; no git rebase, reset, push, amend or branch switch.`;
    },
    attachFolder: async () => {},
    detachFolder: async () => {},

    async startSession({ folder, instructions, prompt, engine }: { folder: string; instructions: string; prompt: string; engine?: EngineId }) {
      const id = `c-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex')}`;
      rec.saveMeta({ id, folder, instructions, engine: engine ?? o.defaultEngine, engineSession: null, createdAt: now(), closed: null });
      startTurn(id, prompt);
      return id;
    },
    async prompt(id, text) {
      startTurn(id, text);
    },
    async cancel(id) {
      running.get(id)?.abort.abort();
    },
    watch(id, onChange) {
      bus.on(id, onChange);
      setTimeout(onChange, 0);
      return () => bus.off(id, onChange);
    },
    state(id) {
      if (running.has(id)) return 'working';
      return rec.meta(id) ? 'idle' : null;
    },
    turnEnd(id, since) {
      if (running.has(id)) return null;
      const t = ended.get(id);
      if (t && t.at >= since) return { messageId: t.turn, answered: t.answered };
      // After a restart: the turn that was running when the process stopped is over.
      const last = [...rec.entries(id)].reverse().find((e) => e.type === 'turn_start');
      if (!last || Date.parse(last.at) < since) return null;
      return { messageId: last.turn, answered: rec.entries(id).some((e) => e.turn === last.turn && e.type === 'text') };
    },
    async close(id, reason) {
      const m = rec.meta(id);
      if (m) rec.saveMeta({ ...m, closed: reason });
    },

    async engines() {
      return Promise.all(o.engines.map(async (e) => ({ id: e.id, label: e.label, ...(await e.status().catch((x) => ({ ok: false, detail: String(x.message ?? x) }))) })));
    },
    setEngine(id, engine) {
      engineOf(engine);
      if (running.has(id)) throw Object.assign(new Error('Switch engines when the agent is idle (at a turn boundary)'), { status: 409 });
      const m = rec.meta(id);
      if (!m) throw new Error(`No such chat ${id}`);
      rec.saveMeta({ ...m, engine });
      bus.emit(id);
    },
    record(id) {
      return { meta: rec.meta(id), entries: rec.entries(id) };
    },
  };
}
