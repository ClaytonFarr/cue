import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { PickedElement } from './element-context.ts';

export type { PickedElement };
export type ShaperRequest = { id: string; items: string[]; elements: PickedElement[]; images: { mediaType: string; data: string }[]; createdAt: string };

export type DraftState = 'open' | 'shipping' | 'shipped' | 'discarded';
export type PreviewState = 'stopped' | 'starting' | 'running' | 'failed';

export type Ship = {
  queuedAt: string;
  step: string;
  /** Set while the ship waits for Shaper's turn. */
  awaitingFix: 'conflict' | 'check' | 'ledger' | null;
  fixes: { conflict: number; check: number };
  ledgerDone?: boolean;
  pushRetries: number;
  log: string[];
  stopRequested?: boolean;
};

export type Draft = {
  id: string;
  name: string;
  base: string;
  branch: string;
  /** The draft's chat: its record in the workbench (shaper/core/chat-record.ts). */
  chatId: string | null;
  /** The engine that runs the draft's next turn. */
  engine?: 'claude' | 'codex';
  folder: string;
  port: number;
  preview: PreviewState;
  previewError: string | null;
  state: DraftState;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  /** Requests waiting for Shaper to be idle; one request per turn. */
  queue: ShaperRequest[];
  /** The request Shaper works on, until its snapshot. */
  turn: { requestId: string | null; summary: string; sentAt: string; interrupted: boolean; kind: 'request' | 'fix'; request?: ShaperRequest } | null;
  /** Message ID of the last snapshotted turn. */
  lastMessage: string | null;
  /** Every request sent, for the ledger. */
  history?: { requestId: string; summary: string; text: string; at: string }[];
  ship: Ship | null;
  pushPending: boolean;
  folderRemoved: boolean;
  folderError: string | null;
  error: string | null;
};

let dir = '';
let drafts: Draft[] | undefined;
const file = () => path.join(dir, 'drafts.json');

/** Where draft records and the loop log live. Set once at start. */
export function configure(stateDir: string) {
  dir = stateDir;
  drafts = undefined;
}

export const events = new EventEmitter();
events.setMaxListeners(100);

export function all(): Draft[] {
  if (!drafts) {
    try {
      drafts = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      drafts = [];
    }
  }
  return drafts!;
}

export function get(id: string) {
  return all().find((d) => d.id === id);
}

export function save() {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(all(), null, 2));
  fs.renameSync(tmp, file());
  events.emit('change');
}

export function update(d: Draft, patch: Partial<Draft>) {
  Object.assign(d, patch, { updatedAt: new Date().toISOString() });
  save();
  return d;
}

export function add(d: Draft) {
  all().push(d);
  save();
}

/** Loop timing log: request sent, turn end, first preview update (build plan, Preview). */
export function logLoop(entry: Record<string, unknown>) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'loop.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}
