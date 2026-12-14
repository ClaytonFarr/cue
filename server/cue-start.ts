import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { accountUserId, LOCAL_AUTH } from './account-auth.ts';
import { privateOrbStart, workerSubmission } from './amp/cli.ts';
import { amp } from './amp/internal.ts';
import { PATHS } from './config.ts';
import { sharingConflict } from './cue-family.ts';

type Start = { owner: string; thread: string; message: string; text: string };
// Only the continuation of a verified creation can use this evidence. A saved
// record, caller-provided thread ID or later discovery never grants authority.
const current = new AsyncLocalStorage<Start>();

export function explicitStart(owner: string, thread: string) {
  const start = current.getStore();
  return start?.owner === owner && start.thread === thread ? start : undefined;
}

export function matchesOpening(start: Start, row: any) {
  const meta = row?.meta;
  return row?.role === 'user' && (row.protocolMessageID ?? row.messageId) === start.message &&
    (row.messageId == null || row.messageId === start.message || Number.isSafeInteger(row.messageId)) &&
    (meta?.fromUserID == null || meta.fromUserID === start.owner) && meta?.fromExecutorThreadID == null &&
    meta?.fromToolUseID == null && meta?.fromSubagentToolUseID == null && !meta?.fromAutomation && meta?.automationType == null &&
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
  const ack = workerSubmission(await privateOrbStart(text, cwd));
  if (!ack || accountUserId() !== owner) throw Error('Creation uncertain');
  const { thread } = ack;
  save('destination', { owner, ...ack });
  const start = await verifiedOpening(owner, thread, text);
  if (ack.message && ack.message !== start.message) throw Error('Unverified opening');
  save('opening', start);
  return current.run(start, run, thread);
}

// Only a receipt read may inspect archived work. Both paths into current.run
// require an explicitly active destination, even if Amp returns archived rows.
export async function verifiedOpening(owner: string, thread: string, text: string, purpose: 'authorize' | 'receipt' = 'authorize') {
  const includeArchived = purpose === 'receipt';
  const { threads } = await amp.threads({ threadIDs: [thread], limit: 1, includeArchived });
  const [row] = threads;
  if (threads.length !== 1 || row.id !== thread || row.creatorUserID !== owner ||
      !(row.archived === false || (includeArchived && row.archived === true)) ||
      (row.visibility ?? row.meta?.visibility) !== 'private' || sharingConflict(row)) throw Error('Unverified destination');
  const { messages } = await amp.messagesPage(thread, 0, 1);
  const message = messages[0]?.protocolMessageID ?? messages[0]?.messageId;
  const start = Object.freeze({ owner, thread, message, text });
  if (messages.length !== 1 || typeof message !== 'string' || !/^M-[\w-]+$/.test(message) ||
      !matchesOpening(start, messages[0]) || accountUserId() !== owner) throw Error('Unverified opening');
  return start;
}

/** Explicit continuation before any attempt. The operator supplies the digest
 * retained separately from the reviewed creation records. It pins those bytes,
 * not current authority: recheck the account, destination and live opening. */
export async function continuePrivateWorker<T>(owner: string, operation: string, digest: string, run: (thread: string) => Promise<T>) {
  if (!LOCAL_AUTH || accountUserId() !== owner || !/^[\w-]{16,90}$/.test(operation) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid continuation');
  const dir = path.join(PATHS.state, `start-${operation}`);
  if (fs.existsSync(path.join(dir, 'attempt'))) throw Error('Already attempted');
  const files = ['intent', 'destination', 'opening'].map(name => fs.readFileSync(path.join(dir, name)));
  if (createHash('sha256').update(Buffer.concat(files)).digest('hex') !== digest) throw Error('Start changed');
  const [intent, destination, opening] = files.map(bytes => JSON.parse(bytes.toString('utf8')));
  const { thread, message, text } = opening;
  if (![intent, destination, opening].every(row => row.owner === owner) || thread !== destination.thread ||
      (destination.message !== undefined && destination.message !== message) ||
      typeof thread !== 'string' || !/^T-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(thread) ||
      typeof message !== 'string' || !/^M-[\w-]+$/.test(message) || typeof text !== 'string' || !text.trim() || text !== intent.text) throw Error('Inconsistent start');
  const start = await verifiedOpening(owner, thread, text);
  if (start.message !== message) throw Error('Opening changed');
  return current.run(start, run, thread);
}
