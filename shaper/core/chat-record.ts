import fs from 'node:fs';
import path from 'node:path';

/**
 * The chat record (docs/build-plan.md, "Agent design"): part of the workbench record, in our own format,
 * written as the agent works. One JSON Lines file per chat, plus a small meta file. Engines' own session
 * files are kept but not relied on: any engine can resume a draft from this record.
 */

export type EngineId = 'claude' | 'codex';

export type EntryBody =
  | { type: 'turn_start'; engine: EngineId; resumedFrom: EngineId | null }
  | { type: 'model'; model: string }
  | { type: 'user'; text: string }
  | { type: 'text'; id: string; text: string }
  | { type: 'reasoning'; id: string; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; error: boolean }
  | { type: 'turn_end'; status: 'completed' | 'interrupted' | 'failed'; error: string | null };

export type RecordEntry = { at: string; turn: string } & EntryBody;

export type ChatMeta = {
  id: string;
  folder: string;
  /** Our rules for the agent, given to every engine as its instructions. */
  instructions: string;
  /** The engine that runs the next turn. */
  engine: EngineId;
  /** The engine's own session from the latest turn, reused while the same engine runs the next one. */
  engineSession: { engine: EngineId; id: string } | null;
  createdAt: string;
  closed: string | null;
};

/** Large tool output is trimmed: the record keeps the start and the end. */
const MAX_OUTPUT = 20_000;
export function trimOutput(s: string) {
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT / 2)}\n… [${s.length - MAX_OUTPUT} characters trimmed] …\n${s.slice(-MAX_OUTPUT / 2)}` : s;
}

export function chatRecord(dir: string) {
  const file = (id: string, ext: string) => path.join(dir, `${id}.${ext}`);
  return {
    dir,
    file: (id: string) => file(id, 'jsonl'),
    meta(id: string): ChatMeta | null {
      try {
        return JSON.parse(fs.readFileSync(file(id, 'json'), 'utf8'));
      } catch {
        return null;
      }
    },
    saveMeta(m: ChatMeta) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file(m.id, 'json.tmp'), JSON.stringify(m, null, 2));
      fs.renameSync(file(m.id, 'json.tmp'), file(m.id, 'json'));
    },
    append(id: string, e: RecordEntry) {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file(id, 'jsonl'), JSON.stringify(e) + '\n');
    },
    entries(id: string): RecordEntry[] {
      try {
        return fs
          .readFileSync(file(id, 'jsonl'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}
export type ChatRecord = ReturnType<typeof chatRecord>;
