import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { privateOrbStart } from './amp/cli.ts';
import { threadSocket } from './amp/threadSocket.ts';
import { PATHS } from './config.ts';
import type { CoordinatorJournal } from './coordinator-journal.ts';
import type { CoordinatorOperations } from './coordinator-operations.ts';
import { cueSourceHash } from './cue-store.ts';
import { history, type cueTransport } from './cue-transport.ts';
import { privateWorker } from './sidebar.ts';

const threadID = /^T-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const blocked = () => Object.assign(new Error('Review the exact words and a private, idle destination again.'), { status: 409 });

async function destination(owner: string, thread: string) {
  const item = await privateWorker(thread, owner);
  if (!item?.finished || item.asking || item.state !== 'idle' || !item.model || item.startedBy || item.ownerId !== owner) throw blocked();
  const rows = await history(thread);
  const latest = rows.get(item.finished);
  if (latest?.role !== 'assistant' || latest.state?.type !== 'complete' || !Array.isArray(latest.content)) throw blocked();
  const source = { thread, message: item.finished, hash: cueSourceHash(JSON.stringify(latest.content)) };
  return { title: item.title, project: item.projectId, mode: item.model, source, previous: [...rows.keys()] };
}

type Review = { id: string; text: string; target: Awaited<ReturnType<typeof destination>> | null; expires: number };

/** Review grants live only in this helper, never in a model session or a persisted draft. */
export class CueWorker {
  private reviews = new Map<string, Review>();
  constructor(private owner: string, private journal: CoordinatorJournal, private operations: CoordinatorOperations,
    private transport: ReturnType<typeof cueTransport>, private check: () => void, private changed: () => void,
    private freshStore: () => Promise<boolean>, private pendingAsk: (thread: string) => boolean) {}

  view() {
    this.check();
    this.journal.expire();
    return this.journal.list().filter(o => /^cli-[a-f0-9-]+-(start|message)$/.test(o.id)).reverse().map(o => ({
      id: o.id, start: o.id.endsWith('-start'), thread: o.recipient, text: o.payload && JSON.parse(o.payload).text as string,
      state: o.state, created: o.created, message: o.messageId.startsWith('pending:') ? null : o.messageId,
      queued: !!o.queued, notSent: !!o.notSent, notice: o.notice === 'pending',
    }));
  }

  async review(input: unknown) {
    this.check();
    const b = input as Record<string, unknown>;
    if (!b || Object.keys(b).some(k => !['owner', 'thread', 'text'].includes(k)) || b.owner !== this.owner ||
        typeof b.text !== 'string' || !b.text.trim() || b.text.length > 16000 || /^-|\0/.test(b.text) ||
        Buffer.from(b.text).toString() !== b.text || (b.thread !== null && (typeof b.thread !== 'string' || !threadID.test(b.thread)))) throw blocked();
    if (b.thread && this.pendingAsk(b.thread)) throw blocked();
    const target = b.thread ? await destination(this.owner, b.thread) : null;
    this.check();
    const id = `cli-${randomUUID()}-${target ? 'message' : 'start'}`;
    this.reviews.set(id, { id, text: b.text, target, expires: Date.now() + 120_000 });
    setTimeout(() => this.reviews.delete(id), 120_000).unref();
    return { id, owner: this.owner, text: b.text, thread: b.thread, title: target?.title, latest: target?.source.message };
  }

  async confirm(input: unknown) {
    this.check();
    const b = input as Record<string, unknown>;
    if (!b || Object.keys(b).length !== 1 || typeof b.id !== 'string') throw blocked();
    const grant = this.reviews.get(b.id);
    this.reviews.delete(b.id);
    if (!grant || grant.expires <= Date.now()) throw blocked();
    const { id, target, text } = grant;
    const thread = target?.source.thread ?? null;
    if (!this.journal.boundaryAcknowledged) {
      if (!await this.freshStore()) throw blocked();
      this.operations.acknowledge(this.journal.generation);
    }
    if (target && thread) {
      const current = await destination(this.owner, thread);
      if (JSON.stringify(current) !== JSON.stringify(target) || !await this.transport.ready(thread,
        { state: 'open', pending: null, sources: [target.source] }, null, id)) throw blocked();
    }
    this.check();
    if (grant.expires <= Date.now() || (thread && this.pendingAsk(thread))) throw blocked();
    const source = target ? { thread: target.source.thread, message: target.source.message } : null;
    this.journal.reserve({ id, topic: id, recipient: thread, text, source }, Date.now(), undefined, true);
    if (!this.journal.claim(id)) { this.journal.cancel(id); throw blocked(); }
    this.changed();
    try {
      const cwd = fs.mkdtempSync(path.join(PATHS.state, 'worker-'));
      try {
        const out = (await privateOrbStart(text, cwd, thread ?? undefined, () => {
          this.check();
          if (thread && this.pendingAsk(thread)) throw blocked();
          if (thread) this.transport.checkAppend(threadSocket(thread), id);
        })).trim();
        this.check();
        if (!thread) {
          const created = out.replace(/^https:\/\/ampcode\.com\/threads\//, '');
          if (threadID.test(created)) this.journal.bindRecipient(id, created);
        } else {
          // Do not mine CLI chatter, agent output, or history for a plausible ID.
          // Versions without an explicit submission identity stay uncertain.
          const ack = JSON.parse(out);
          if (ack?.threadID === thread && typeof ack.messageID === 'string' && !target?.previous.includes(ack.messageID))
            this.journal.bindCliMessage(id, thread, ack.messageID);
        }
      } finally { fs.rmdirSync(cwd); }
    } catch { /* After claim even a missing CLI response is ambiguous. */ }
    this.check();
    this.journal.unconfirmed(id);
    if (this.journal.get(id)?.recipient) await this.operations.settle(id).catch(() => {});
    this.changed();
    return this.view();
  }
}
