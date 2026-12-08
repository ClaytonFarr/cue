/**
 * The four seams of the Shaper core (docs/build-plan.md, "Two products, one repo").
 * The core loop talks only to these interfaces. Each has one implementation today, in shaper/adapters/.
 */
import type { EngineId } from './chat-record.ts';
import type { Draft } from './store.ts';

export type { EngineId };

/**
 * Agent seam: our agent working in a folder (docs/build-plan.md, "Agent design").
 * Implementation: core/agent.ts, which keeps the chat record and runs each turn on an Engine.
 */
export interface AgentProvider {
  readonly id: string;
  /** What the agent may do in the folder, in words, for the UI and docs. */
  readonly permissions: string;
  /** Give the agent access to a folder before a session starts in it. */
  attachFolder(folder: string): Promise<void>;
  detachFolder(folder: string): Promise<void>;
  /** Start a session in the folder: our rules (instructions) and the first prompt. Returns the session ID. */
  startSession(o: { folder: string; instructions: string; prompt: string; engine?: EngineId }): Promise<string>;
  /** Send the next prompt to a session. */
  prompt(sessionId: string, text: string): Promise<void>;
  /** Interrupt the running turn. */
  cancel(sessionId: string): Promise<void>;
  /** Follow a session's updates; calls onChange on each state change. Returns a stop function. */
  watch(sessionId: string, onChange: () => void): () => void;
  /** Working, idle, or null when not known yet. */
  state(sessionId: string): 'working' | 'idle' | null;
  /**
   * The latest turn that started at or after `since` (ms) and has ended: the agent is idle.
   * `answered` is false when the agent never replied (for example, interrupted early). Null while working.
   */
  turnEnd(sessionId: string, since: number): { messageId: string; answered: boolean } | null;
  /** The session is over (draft shipped or discarded): take it out of the person's lists. */
  close(sessionId: string, reason: 'shipped' | 'discarded'): Promise<void>;
}

/** What an engine reports while it runs a turn. The agent writes each event to the chat record. */
export type EngineEvent =
  | { type: 'model'; model: string }
  | { type: 'text'; id: string; text: string }
  | { type: 'reasoning'; id: string; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; error: boolean };

/**
 * Engine: the loop that runs our agent for one turn (Claude Agent SDK, Codex app server; later our own).
 * The agent owns the instructions, the gates and the record; the engine runs the model and the tools.
 */
export interface Engine {
  readonly id: EngineId;
  readonly label: string;
  /** Whether the engine can run here (installed and signed in), and how it pays. */
  status(): Promise<{ ok: boolean; detail: string }>;
  /**
   * Run one turn in the folder. `resume` is this engine's own session from the previous turn, or null for a
   * fresh session. Resolves with the engine's session ID when the turn ends; rejects on failure. Abort = interrupt.
   */
  runTurn(o: {
    folder: string;
    instructions: string;
    text: string;
    resume: string | null;
    protectedDirs: string[];
    signal: AbortSignal;
    emit: (e: EngineEvent) => void;
  }): Promise<{ session: string }>;
}

export type MergeResult = { ok: true; upToDate: boolean } | { ok: false; files: string[]; out: string };

/**
 * Draft store seam: where a draft's code lives, and how it is snapshot, merged and shipped.
 * Today: Git worktrees beside the live checkout, merge-never-rebase.
 */
export interface DraftStore {
  /** Refresh the view of the shared base (git fetch). */
  refresh(): Promise<void>;
  branchExists(branch: string): Promise<boolean>;
  /** Make the draft's folder from the latest base, or reattach its existing branch. Safe to repeat. */
  create(d: Draft): Promise<void>;
  /** Uncommitted changes, as a comparable string ('' when clean). */
  changes(folder: string): Promise<string>;
  /** Commit every change, even when nothing changed. Reports leftover conflict markers. */
  snapshot(d: Draft, message: string, trailers: Record<string, string>): Promise<{ conflict: boolean }>;
  push(d: Draft): Promise<boolean>;
  /** Merge the latest base into the draft. */
  mergeBase(d: Draft): Promise<MergeResult>;
  /** True while a merge is half done. */
  merging(folder: string): Promise<boolean>;
  /** The draft's files differ from the base. */
  differs(d: Draft): Promise<boolean>;
  conflictMarkers(d: Draft): Promise<string[]>;
  aheadBehind(d: Draft): Promise<{ ahead: number; behind: number }>;
  /** Ship: merge the draft into the base with a merge commit and publish it. True, or the reason it was rejected. */
  mergeIntoBase(d: Draft, title: string): Promise<true | string>;
  /** Remove the folder; never loses work (refuses a dirty folder). Null, or the reason it stayed. */
  remove(d: Draft): Promise<string | null>;
  /** The draft's snapshots, newest first. */
  snapshots(d: Draft): Promise<Snapshot[]>;
}

export type Snapshot = {
  sha: string;
  subject: string;
  at: string;
  message: string | null;
  interrupted: boolean;
  conflict: boolean;
  merge: boolean;
  files: string[];
};

/** Preview seam: a runnable copy of a draft. Today: the draft's own dev server under launchd, behind /preview/<id>/. */
export interface PreviewTarget {
  /** Install what the draft needs to run (dependencies). */
  prepare(folder: string): Promise<void>;
  start(d: Draft): Promise<{ ok: true; ms: number } | { ok: false; error: string }>;
  stop(d: Draft): Promise<void>;
  /** Running and answering. */
  alive(d: Draft): Promise<boolean>;
  /** Where the live app's frame loads it. */
  path(d: Draft): string;
}

/** Host seam: checks before ship, and deploy after. Today: a local build of main, reloaded in place. */
export interface Host {
  /** Install, typecheck, build. */
  checks(folder: string): Promise<{ ok: boolean; out: string }>;
  /** Deploy the base after a ship. */
  deploy(): Promise<unknown>;
}
