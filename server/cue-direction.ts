import type { CoordinatorOperations } from './coordinator-operations.ts';
import type { Operation } from './coordinator-journal.ts';
import type { CueService } from './cue-service.ts';
import type { CueAsk, CueDirection, CueLeg } from './cue-store.ts';

/**
 * Direction on a Cue ask (milestone 3). Puck proposes how the person's words split between pieces of work; a clear
 * follow-up to the work that asked goes straight there, anything else is shown as an editable split first. Each leg
 * is a reservation in the operation journal, which alone owns delivery state: a confirmed leg is never resent, an
 * unconfirmed one is only checked again, and the Cue record keeps just the words and the operation IDs.
 */
export type CueDestination = { thread: string; ask: string; subject: string; project: string | null; question: string };
export type CuePlan = { legs: { destination: string; text: string }[]; review: boolean; why: string | null; straight: boolean };
export type CueLegState = Operation['state'] | 'missing';
/** What the last strict look found for a Not Confirmed leg (Check Again): only 'absent' offers Mark Not Sent. */
export type CueLegLook = 'queued' | 'absent' | 'too-soon';
export type CueLegView = CueLeg & { state: CueLegState; held: boolean; review: boolean; archived: boolean; look: CueLegLook | null; updated: number | null };
export type CueDirectionView = Omit<CueDirection, 'legs'> & { legs: CueLegView[] };
export type CueDirectionPorts = {
  /** Sends the planning prompt to Puck (a scripted reader in fixtures) and returns its reply text. */
  plan: (prompt: string) => Promise<string>;
  /** The journal-backed effect boundary, opened on first use; null where sending is not enabled (the real account, for now). */
  operations: () => CoordinatorOperations | null;
  /** False for work that takes no new direction: archived, or no longer available; `fresh` skips any recent lookup. Absent: all work is open. */
  open?: (thread: string, fresh?: boolean) => Promise<boolean>;
};
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }); };
const disabled = () => fail(501, 'Sending direction is not enabled here yet. Your draft is kept.');
const str = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : null;
const quote = (s: string) => s.replace(/"/g, "'");

type CueRead = Awaited<ReturnType<CueService['read']>>;
const held = (read: CueRead, a: CueAsk) => Boolean(a.pending) || a.sources.some(s => read.staleSources.some(t => JSON.stringify(t) === JSON.stringify(s)));
/** Work whose ask has changed evidence takes no direction from any ask until that update is reviewed. */
const heldThreads = (read: CueRead) => new Set(read.record.asks.filter(a => a.state !== 'resolved' && held(read, a)).flatMap(a => a.sources.map(s => s.thread)));

/** Work Cue may direct: the source conversation of each unresolved ask whose evidence is current, the current ask's own first. */
export function cueDestinations(read: CueRead, current: string): CueDestination[] {
  const record = read.record, blocked = heldThreads(read);
  const title = (id: string) => { const s = record.subjects.find(s => s.id === id); return s && !('unavailable' in s) ? s : null; };
  const asks = record.asks.filter(a => a.state !== 'resolved' && title(a.subject) && !blocked.has(a.sources[0].thread));
  asks.sort((a, b) => Number(b.id === current) - Number(a.id === current));
  const out: CueDestination[] = [];
  for (const a of asks) {
    const s = title(a.subject)!;
    if (!out.some(d => d.thread === a.sources[0].thread)) out.push({ thread: a.sources[0].thread, ask: a.id, subject: s.title, project: s.project?.name ?? null, question: a.question });
  }
  return out;
}

export function cueDirectionPrompt(ask: CueAsk, text: string, destinations: CueDestination[]) {
  const list = destinations.map((d, i) => `<destination n="${i + 1}" project="${quote(d.project ?? 'none')}" subject="${quote(d.subject)}">${d.question}</destination>`).join('\n');
  return `Cue direction split. Do not run tools, change anything, or message any thread. Reply with JSON only.

I am answering this question from destination 1: <ask>${ask.question}</ask>
My direction: <direction>${text}</direction>

These are the pieces of work I can direct, each with its own open question:
${list}

Split my direction into what each destination must do. Use only the destinations listed, at most one leg each, and include a destination only if my direction says something for it. Write each leg as a short instruction to that work, in my words where possible; never add an instruction I did not give. Set "review" to true when the direction goes to more than one destination, changes something consequential (money, prices, publishing, deleting, anything hard to undo), or you are unsure where part of it belongs; then say why in "why", in one short sentence.

Reply exactly in this shape:
{"legs":[{"destination":1,"text":"the instruction for that work"}],"review":false,"why":null}`;
}

/** Strict: unknown destinations, extra fields and a second leg to one destination are refused, not repaired. */
export function cueParsePlan(reply: string, destinations: CueDestination[]): CuePlan {
  const start = reply.indexOf('{'), end = reply.lastIndexOf('}');
  let v: any;
  try { v = JSON.parse(reply.slice(start, end + 1)); } catch { return fail(502, "Puck's split was not valid JSON; nothing was sent"); }
  if (!v || typeof v !== 'object' || Object.keys(v).some(k => !['legs', 'review', 'why'].includes(k)) || !Array.isArray(v.legs) || !v.legs.length || v.legs.length > 8 || typeof v.review !== 'boolean') return fail(502, "Puck's split had an unexpected shape; nothing was sent");
  const why = v.why === null || v.why === undefined ? null : str(v.why, 300);
  if (v.why != null && !why) return fail(502, "Puck's split had an unreadable reason; nothing was sent");
  const seen = new Set<number>();
  const legs = (v.legs as any[]).map(l => {
    if (!l || typeof l !== 'object' || Object.keys(l).some(k => !['destination', 'text'].includes(k))) return fail(502, "Puck's split had an unexpected field; nothing was sent");
    if (!Number.isInteger(l.destination) || l.destination < 1 || l.destination > destinations.length || seen.has(l.destination)) return fail(502, "Puck's split named work it was not given; nothing was sent");
    seen.add(l.destination);
    const text = str(l.text, 4000) ?? fail(502, "Puck's split left a leg empty; nothing was sent");
    return { destination: destinations[l.destination - 1].thread, text };
  });
  // Only one leg back to the work that asked may skip the preview, whatever the reader says.
  return { legs, review: v.review, why, straight: !v.review && legs.length === 1 && legs[0].destination === destinations[0]?.thread };
}

export class CueDirections {
  private queue: Promise<unknown> = Promise.resolve();
  /** The last strict look per Not Confirmed leg, kept in memory: a restart only hides Mark Not Sent until the next check. */
  private looks = new Map<string, CueLegLook>();
  constructor(private service: CueService, private ports: CueDirectionPorts) {}
  /** One send at a time, so the one-correction rule cannot race between two tabs. */
  send(input: unknown) { const run = this.queue.then(() => this.sendNow(input)); this.queue = run.catch(() => {}); return run; }
  
  /** `destinations`: work the caller may send to; asks touching it are re-read now, with the ask itself. */
  private async ask(id: unknown, destinations: string[] = []) {
    if (typeof id !== 'string') return fail(400, 'Expected an ask');
    const read = await this.service.read(a => a.id === id || a.sources.some(s => destinations.includes(s.thread)));
    const ask = read.record.asks.find(a => a.id === id) ?? fail(404, 'This ask is unavailable');
    if (ask.state === 'resolved') fail(409, 'This ask is already resolved');
    if (held(read, ask)) fail(409, 'The evidence changed. Review the update before giving direction; your draft is kept.');
    return { read, ask };
  }

  async plan(input: unknown): Promise<CuePlan & { destinations: CueDestination[] }> {
    if (!this.ports.operations()) return disabled();
    const b = input as Record<string, unknown>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['ask', 'text'].includes(k))) return fail(400, 'Expected an ask and text only');
    const text = str(b.text, 16000) ?? fail(400, 'Write the direction first');
    const { read, ask } = await this.ask(b.ask);
    const destinations = cueDestinations(read, ask.id);
    return { ...cueParsePlan(await this.ports.plan(cueDirectionPrompt(ask, text, destinations)), destinations), destinations };
  }

  /** Reserves every leg, records the direction, then starts delivery. A repeated request with the same ID sends nothing new. */
  private async sendNow(input: unknown) {
    const ops = this.ports.operations() ?? disabled();
    const b = input as Record<string, any>;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['id', 'ask', 'text', 'corrects', 'legs'].includes(k)) ||
        typeof b.id !== 'string' || !/^[\w-]{16,90}$/.test(b.id) || !Array.isArray(b.legs) || !b.legs.length || b.legs.length > 8 ||
        !(b.corrects === null || typeof b.corrects === 'string')) return fail(400, 'Expected a direction ID, ask, text, correction and legs only');
    const text = str(b.text, 16000) ?? fail(400, 'Write the direction first');
    const { read, ask } = await this.ask(b.ask, b.legs.map((l: any) => typeof l?.destination === 'string' ? l.destination : '').filter(Boolean));
    const prior = read.record.directions.find(d => d.id === b.id);
    const earlier = b.corrects === null ? null : read.record.directions.find(d => d.id === b.corrects && d.ask === ask.id) ?? fail(404, 'The direction being corrected is unavailable');
    // One correction per direction, so two corrections can never race each other; correct the newest one instead.
    const live = new Map((await ops.discover()).operations.map(o => [o.id, o.state]));
    const counts = (d: CueDirection) => d.legs.some(l => live.get(l.operation) !== 'cancelled');
    if (earlier && !prior && read.record.directions.some(d => d.corrects === earlier.id && counts(d))) fail(409, 'That direction was already corrected. Correct the newest one instead.');
    // A leg goes to work with an open ask, or, for a correction, to work the corrected direction went to; never to work
    // whose evidence changed since its ask was read.
    const blocked = heldThreads(read);
    const allowed = new Set([...cueDestinations(read, ask.id).map(d => d.thread), ...(earlier?.legs.map(l => l.destination) ?? [])]);
    const legs: CueLeg[] = b.legs.map((l: any, i: number) => {
      if (l && typeof l === 'object' && blocked.has(l.destination)) return fail(409, 'The evidence changed for some of this work. Review the update before giving it direction.');
      if (!l || typeof l !== 'object' || Object.keys(l).some(k => !['destination', 'text'].includes(k)) || !allowed.has(l.destination)) return fail(400, 'A leg names work Cue cannot direct');
      return { operation: `${b.id}-${i + 1}`, destination: l.destination as string, text: str(l.text, 16000) ?? fail(400, 'A leg is empty') };
    });
    if (new Set(legs.map(l => l.destination)).size !== legs.length) fail(400, 'Each piece of work gets one leg');
    if (!prior && this.ports.open) for (const l of legs) if (!await this.ports.open(l.destination, true)) fail(409, 'Some of this work is archived or no longer available. Leave it out, or unarchive it; nothing was sent.');
    if (!prior) {
      const discovered = await ops.discover();
      // A new journal beside recorded directions means their delivery records were lost: block, never guess.
      if (!discovered.boundaryAcknowledged) {
        const known = new Set(discovered.operations.map(o => o.id));
        if (read.record.directions.some(d => d.legs.some(l => !known.has(l.operation)))) fail(409, 'Delivery records for earlier directions are missing; sending is blocked');
        ops.acknowledge(discovered.generation);
      }
      const source = { thread: ask.sources[0].thread, message: ask.sources[0].message };
      try {
        for (const l of legs) await ops.reserve({ id: l.operation, topic: l.operation, recipient: l.destination, text: l.text, source }, discovered.generation);
      } catch (e: any) {
        if (e.status !== 409) throw e;
        // An earlier try of this split was reserved against evidence that has since been reviewed. It was never recorded,
        // so it was never sent: drop it and ask for a fresh split rather than reusing the old one.
        for (const l of legs) await ops.cancel(l.operation).catch(() => {});
        return fail(409, 'This split was made before the evidence changed. Nothing was sent; send again to see a fresh split.');
      }
    }
    const direction = { id: b.id, ask: ask.id, question: prior?.question ?? ask.question, text, legs, corrects: earlier?.id ?? null };
    for (let attempt = 0; ; attempt++) {
      const now = await this.service.read();
      try { await this.service.change(now.generation, now.record.revision, { kind: 'direction', direction }); break; }
      catch (e: any) { if (e.status !== 409 || attempt >= 3 || /cannot be changed|evidence|resolved|belongs/.test(e.message)) throw e; }
    }
    // Delivery runs in the background; the page follows each leg's journal state.
    for (const l of legs) this.next(ops, l.destination);
    return this.view();
  }

  /**
   * One queue per piece of work, in the order the person sent: only the oldest reserved leg to that work may go, and the
   * journal's claim refuses it while an earlier one is sending or unconfirmed. When a leg is received, the next follows.
   */
  private next(ops: CoordinatorOperations, destination: string) {
    void (async () => {
      // Work whose evidence changed after a leg was queued waits until the update is reviewed.
      const read = await this.service.read(a => a.sources.some(s => s.thread === destination));
      if (heldThreads(read).has(destination)) return;
      // Archived work keeps its queued legs reserved (cancellable), never claimed: a claim that then fails before
      // sending would leave the leg unconfirmed for good and block that work.
      if (this.ports.open && !(await this.ports.open(destination))) return;
      // Only legs of a recorded direction go. A reservation whose direction was never saved (the save was refused after
      // reserving) is never sent; a retry with the same direction ID records it and then it goes.
      const recorded = new Set(read.record.directions.flatMap(d => d.legs.map(l => l.operation)));
      const first = (await ops.discover()).operations.find(o => o.recipient === destination && o.state === 'reserved' && recorded.has(o.id));
      if (!first) return;
      const done = await ops.dispatch(first.id);
      if (done.state === 'received') this.next(ops, destination);
    })().catch(e => console.error(`cue direction to ${destination}: ${e.message}`));
  }

  async view(): Promise<{ enabled: boolean; directions: CueDirectionView[] }> {
    const read = await this.service.read();
    const ops = this.ports.operations();
    if (!ops) return { enabled: false, directions: [] };
    const recorded = new Set(read.record.directions.flatMap(d => d.legs.map(l => l.operation)));
    const all = (await ops.discover()).operations;
    const byId = new Map(all.map(o => [o.id, o]));
    // Unrecorded reservations hold nothing back and are never shown.
    const operations = all.filter(o => recorded.has(o.id));
    const blocked = heldThreads(read);
    // Queued legs to work archived or gone since wait, and say so, instead of looking like they are still sending.
    const closed = new Set<string>(operations.filter(o => 'unavailable' in o && o.recipient).map(o => o.recipient!));
    if (this.ports.open) for (const o of operations) if (o.state === 'reserved' && o.recipient && !closed.has(o.recipient) && !(await this.ports.open(o.recipient))) closed.add(o.recipient);
    const directions = read.record.directions.map(d => ({ ...d, legs: d.legs.map(l => {
      const op = byId.get(l.operation);
      // Held: waiting behind an earlier direction to the same work that is not yet received (journal order).
      const held = op?.state === 'reserved' && operations.some(o => o.id !== op.id && o.recipient === l.destination && o.created <= op.created &&
        (o.state === 'dispatching' || o.state === 'unconfirmed' || (o.state === 'reserved' && (o.created < op.created || o.id < op.id))));
      return { ...l, state: op?.state ?? 'missing' as CueLegState, held, review: op?.state === 'reserved' && blocked.has(l.destination), archived: op?.state === 'reserved' && closed.has(l.destination), look: op?.state === 'unconfirmed' ? this.looks.get(l.operation) ?? null : null, updated: op?.updated ?? null };
    }) }));
    // A queue can stop (a failed check, a restart, an update now reviewed): start the oldest free leg again.
    // Safe to repeat: the journal's claim lets only one caller send it.
    for (const d of directions) for (const l of d.legs) if (l.state === 'reserved' && !l.held && !l.review && !l.archived) this.next(ops, l.destination);
    return { enabled: true, directions };
  }

  /** Leg actions: check only re-reads the destination; cancel only an unsent leg. Either may let the next leg to that work go. */
  /**
   * Check Again looks strictly where the journal supports it (history and queue; see CoordinatorOperations.settle) and
   * remembers what it found; Mark Not Sent looks again and changes only a leg found absent. Elsewhere Check Again only
   * reconciles the receipt.
   */
  async leg(operation: string, action: 'check' | 'cancel' | 'abandon') {
    const ops = this.ports.operations() ?? disabled();
    const read = await this.service.read();
    const leg = read.record.directions.flatMap(d => d.legs).find(l => l.operation === operation) ?? fail(404, 'This direction is unavailable');
    let state: string;
    if (action === 'cancel') state = (await ops.cancel(operation)).state;
    else {
      const op = (await ops.discover()).operations.find(o => o.id === operation);
      if (action === 'check' && op?.state !== 'unconfirmed') state = (await ops.reconcile(operation)).state;
      else {
        const found = action === 'abandon' ? await ops.abandon(operation) : { state: await ops.settle(operation).catch(e => e.status === 501 ? null : Promise.reject(e)) };
        if (found.state === null) state = (await ops.reconcile(operation)).state;
        else {
          if (found.state === 'received' || (action === 'abandon' && found.state === 'absent')) this.looks.delete(operation);
          else this.looks.set(operation, found.state);
          state = found.state === 'received' ? 'received' : action === 'abandon' && found.state === 'absent' ? 'cancelled' : 'unconfirmed';
        }
      }
    }
    if (state === 'received' || state === 'cancelled') this.next(ops, leg.destination);
    return this.view();
  }
}
