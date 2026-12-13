import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { accountUserId, LOCAL_AUTH } from './account-auth.ts';
import { privateOrbStart } from './amp/cli.ts';
import { amp } from './amp/internal.ts';
import { PATHS } from './config.ts';

type Start = { owner: string; thread: string; message: string; text: string };
// Only the continuation of a verified creation can use this evidence. A saved
// record, caller-provided thread ID or later discovery never grants authority.
const current = new AsyncLocalStorage<Start>();

export function sharingConflict(row: any) {
  return [row, row?.meta].some(m => m && ((m.visibility !== undefined && m.visibility !== 'private') ||
    m.multiplayerExpiresAt != null || (m.sharedUserIDs !== undefined && (!Array.isArray(m.sharedUserIDs) || m.sharedUserIDs.length))));
}

export function explicitStart(owner: string, thread: string) {
  const start = current.getStore();
  return start?.owner === owner && start.thread === thread ? start : undefined;
}

export function matchesOpening(start: Start, row: any) {
  const meta = row?.meta;
  return row?.role === 'user' && (row.protocolMessageID ?? row.messageId) === start.message &&
    (row.messageId == null || row.messageId === start.message || Number.isSafeInteger(row.messageId)) &&
    (meta?.fromUserID == null || meta.fromUserID === start.owner) && meta?.fromExecutorThreadID == null &&
    meta?.fromToolUseID == null && meta?.fromSubagentToolUseID == null && !meta?.fromAutomation &&
    !meta?.fromPuck && !meta?.generatedByPlugin && Array.isArray(row.content) && row.content.length === 1 &&
    row.content[0]?.type === 'text' && !row.content[0].hidden && row.content[0].text === start.text;
}

/** One explicit, projectless start. A failed or interrupted operation stays
 * claimed even when the CLI did not return its ID. Never recreate on recovery. */
export async function withPrivateWorker<T>(owner: string, operation: string, text: string, run: (thread: string) => Promise<T>) {
  if (!LOCAL_AUTH || accountUserId() !== owner || !/^[\w-]{16,90}$/.test(operation) || !text.trim()) throw Error('Invalid start');
  const dir = path.join(PATHS.state, `start-${operation}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const save = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value),
    { flag: 'wx', mode: 0o600, flush: true });
  save('intent', { owner, text });
  const cwd = path.join(dir, 'empty');
  fs.mkdirSync(cwd, { mode: 0o700 });
  const out = await privateOrbStart(text, cwd);
  const ids = new Set(out.match(/\bT-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi));
  const [thread] = ids;
  if (ids.size !== 1 || accountUserId() !== owner) throw Error('Creation uncertain');
  save('destination', { owner, thread });
  const { threads } = await amp.threads({ threadIDs: [thread], limit: 1 });
  const [row] = threads;
  if (threads.length !== 1 || row.id !== thread || row.creatorUserID !== owner || row.archived !== false ||
      (row.visibility ?? row.meta?.visibility) !== 'private' || sharingConflict(row)) throw Error('Unverified destination');
  const { messages } = await amp.messagesPage(thread, 0, 1);
  const message = messages[0]?.protocolMessageID ?? messages[0]?.messageId;
  const start = Object.freeze({ owner, thread, message, text });
  if (messages.length !== 1 || typeof message !== 'string' || !/^M-[\w-]+$/.test(message) ||
      !matchesOpening(start, messages[0]) || accountUserId() !== owner) throw Error('Unverified opening');
  save('opening', start);
  return current.run(start, run, thread);
}
