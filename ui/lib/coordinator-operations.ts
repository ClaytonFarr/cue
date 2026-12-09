import type { Operation, Reservation } from '../../server/coordinator-journal.ts';
import { api } from './api.ts';
import { accessError, accessScope, accessVersion, onAccessRefused } from './access.ts';
import { pretending } from './demo-states.ts';

export type OperationDiscovery = {generation:string; boundaryAcknowledged:boolean; dispatchEnabled:false; operations:Operation[]};
type Intent = Omit<Reservation, 'id'> & {revision:string};
type Identity = {key:string; scope:string; generation:string; id:string; hash:string};
type DraftIdentity = {key:string; scope:string; generation:string; topic:string; revision:string; hash:string | null};
const unavailable = () => new Error('Durable operation identity is unavailable; sending remains blocked');
async function digest(payload: unknown) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
  return Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
}

const done = (r: IDBRequest | IDBTransaction) => new Promise<void>((resolve, reject) => {
  if (r instanceof IDBTransaction) { r.oncomplete = () => resolve(); r.onerror = r.onabort = () => reject(r.error); }
  else { r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); }
});
/**
 * Before the rename to Cue the records lived in amc-coordinator-operation-identities-v1. They move once, so an intent
 * keeps its ID; a record already in the new store stays. The old store goes only after the copy completes.
 */
async function carryOver(db: IDBDatabase) {
  const OLD = 'amc-coordinator-operation-identities-v1';
  if (!(await indexedDB.databases?.())?.some(d => d.name === OLD)) return;
  const open = indexedDB.open(OLD);
  await done(open);
  const old = open.result;
  try {
    if (old.objectStoreNames.contains('intents')) {
      const all = old.transaction('intents', 'readonly').objectStore('intents').getAll();
      await done(all);
      const tx = db.transaction('intents', 'readwrite');
      for (const row of all.result) tx.objectStore('intents').add(row).onerror = (e) => { e.preventDefault(); e.stopPropagation(); };
      await done(tx);
    }
  } finally { old.close(); }
  indexedDB.deleteDatabase(OLD);
}

/** Not a send API. Two tabs share an immutable intent ID through an IndexedDB write transaction. */
export class CoordinatorOperationIdentity {
  private scope = accessScope();
  private version = accessVersion();
  private db: IDBDatabase | null = null;
  private discovery: OperationDiscovery | null = null;
  private stopped = false;
  private unsubscribe: () => void;
  constructor() { this.unsubscribe = onAccessRefused(() => this.close(true)); }
  private check(generation?: string) {
    // A demo state (developer only) keeps no send records: nothing it prepares can be sent.
    if (this.stopped || !this.scope || accessError() || pretending() || accessVersion() !== this.version || accessScope() !== this.scope ||
        (generation !== undefined && this.discovery?.generation !== generation)) throw unavailable();
  }
  async open() {
    this.check(); this.discovery = null;
    const discovery = await api<OperationDiscovery>('coordinator/operations');
    this.check();
    if (discovery.dispatchEnabled !== false || typeof discovery.generation !== 'string' || !Array.isArray(discovery.operations)) throw unavailable();
    if (!this.db) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('cue-coordinator-operation-identities-v1', 1);
        let blocked = false;
        request.onupgradeneeded = () => { const store = request.result.createObjectStore('intents', {keyPath:'key'}); store.createIndex('scope', 'scope'); };
        request.onerror = () => reject(unavailable());
        request.onblocked = () => { blocked = true; reject(unavailable()); };
        request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
      });
      try { await carryOver(db); this.check(); } catch (e) { db.close(); throw e instanceof Error && e.message === unavailable().message ? e : unavailable(); }
      this.db = db;
      db.onversionchange = () => this.close();
    }
    this.discovery = discovery;
    return discovery;
  }
  /** Exact local revision association only; never infer the current operation from matching text/recipient. */
  async current(slot: string): Promise<string | null> {
    this.check();
    if (!this.db || !this.discovery) throw unavailable();
    const generation = this.discovery.generation;
    const id = await new Promise<string | null>((resolve, reject) => {
      const tx = this.db!.transaction('intents', 'readonly');
      const store = tx.objectStore('intents');
      let id: string | null = null;
      const request = store.get(JSON.stringify(['draft', this.scope, slot]));
      request.onsuccess = () => {
        const draft = request.result as DraftIdentity | undefined;
        if (!draft || draft.generation !== generation) return;
        const identity = store.get(JSON.stringify([this.scope, draft.topic, draft.revision]));
        identity.onsuccess = () => { if (identity.result?.generation === generation) id = identity.result.id; };
      };
      tx.oncomplete = () => resolve(id);
      tx.onerror = tx.onabort = () => reject(unavailable());
    });
    this.check(generation);
    return id;
  }
  /** Explicit local preparation, not dispatch. Persist the topic/revision before attempting reservation. */
  async prepare(slot: string, input: Omit<Reservation, 'id' | 'topic'>): Promise<Operation> {
    const discovery = await this.open();
    if (!input || Object.keys(input).some(k => !['recipient','text','source'].includes(k)) ||
        (slot !== 'fresh' && slot !== input.recipient) || (slot === 'fresh' && input.recipient !== null) ||
        typeof input.text !== 'string' || !input.text.trim() || new TextEncoder().encode(input.text).length > 131072 ||
        (input.source !== null && (!input.source || Object.keys(input.source).some(k => !['thread','message'].includes(k))))) throw unavailable();
    const payload = {recipient:input.recipient, text:input.text, source:input.source ? {thread:input.source.thread, message:input.source.message} : null};
    const hash = await digest(payload);
    this.check(discovery.generation);
    const key = JSON.stringify(['draft', this.scope, slot]);
    const markerKey = JSON.stringify(['composer', this.scope]);
    const draft = await new Promise<DraftIdentity>((resolve, reject) => {
      const tx = this.db!.transaction('intents', 'readwrite');
      const store = tx.objectStore('intents');
      let draft: DraftIdentity | undefined;
      const marker = store.get(markerKey);
      marker.onsuccess = () => {
        try { this.check(discovery.generation); } catch { tx.abort(); return; }
        // Lost or never-integrated local metadata cannot silently replace a discovered operation.
        if (!marker.result && discovery.operations.length) {
          store.add({key:markerKey, scope:this.scope!, generation:discovery.generation, blocked:true});
          return;
        }
        if (marker.result && (marker.result.blocked || marker.result.generation !== discovery.generation)) { tx.abort(); return; }
        if (!marker.result) store.add({key:markerKey, scope:this.scope!, generation:discovery.generation});
        const request = store.get(key);
        request.onsuccess = () => {
          if (!request.result && discovery.operations.some(op => op.recipient === input.recipient)) { tx.abort(); return; }
          const next: DraftIdentity = request.result ?? {key, scope:this.scope!, generation:discovery.generation, topic:crypto.randomUUID(), revision:crypto.randomUUID(), hash};
          if (next.generation !== discovery.generation || (next.hash !== null && next.hash !== hash)) { tx.abort(); return; }
          next.hash = hash;
          store.put(next);
          draft = next;
        };
      };
      tx.oncomplete = () => draft ? resolve(draft) : reject(new Error('Local operation identity was lost. Recovery remains read-only; no replacement was made.'));
      tx.onerror = tx.onabort = () => reject(new Error('Prepared revision differs or local continuity is unavailable. Inspect recovery; no replacement was made.'));
    });
    this.check(discovery.generation);
    return this.reserve({...payload, topic:draft.topic, revision:draft.revision});
  }
  /** A deliberate revision retains the topic. Only a known cancelled/received predecessor permits it. */
  async revise(slot: string) {
    const discovery = await this.open();
    const key = JSON.stringify(['draft', this.scope, slot]);
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction('intents', 'readwrite');
      const store = tx.objectStore('intents');
      const request = store.get(key);
      request.onsuccess = () => {
        const draft = request.result as DraftIdentity | undefined;
        if (!draft || draft.generation !== discovery.generation) { tx.abort(); return; }
        const identity = store.get(JSON.stringify([this.scope, draft.topic, draft.revision]));
        identity.onsuccess = () => {
          try { this.check(discovery.generation); } catch { tx.abort(); return; }
          const previous = discovery.operations.find(op => op.id === identity.result?.id);
          if (!previous || !['cancelled','received'].includes(previous.state)) { tx.abort(); return; }
          store.put({...draft, revision:crypto.randomUUID(), hash:null});
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error('Recover the previous revision first. Uncertain or missing operations cannot become a new revision.'));
    });
    this.check(discovery.generation);
  }
  async reserve(intent: Intent): Promise<Operation> {
    this.check();
    if (!this.db || !this.discovery || !intent || Object.keys(intent).some(k => !['topic','recipient','text','source','revision'].includes(k)) ||
        (intent.source !== null && (!intent.source || Object.keys(intent.source).some(k => !['thread','message'].includes(k)))) ||
        typeof intent.revision !== 'string' || !/^[\w-]{16,100}$/.test(intent.revision)) throw unavailable();
    const {topic, recipient, text, source, revision} = intent;
    const generation = this.discovery.generation;
    const payload = {topic, recipient, text, source:source ? {thread:source.thread, message:source.message} : null};
    const hash = await digest(payload);
    this.check(generation);
    const key = JSON.stringify([this.scope, topic, revision]);
    const identity = await new Promise<Identity>((resolve, reject) => {
      const tx = this.db!.transaction('intents', 'readwrite');
      const store = tx.objectStore('intents');
      let identity: Identity;
      const request = store.get(key);
      request.onsuccess = () => {
        try { this.check(generation); } catch { tx.abort(); return; }
        identity = request.result ?? {key, scope:this.scope!, generation, id:crypto.randomUUID(), hash};
        if (identity.hash !== hash || identity.generation !== generation) { tx.abort(); return; }
        if (!request.result) store.add(identity);
      };
      tx.oncomplete = () => resolve(identity);
      tx.onerror = tx.onabort = () => reject(unavailable());
    });
    this.check(generation);
    const op = await api<Operation>('coordinator/operations', {generation, reservation:{id:identity.id, ...payload}});
    this.check(generation);
    if (op.id !== identity.id || op.hash !== hash || op.topic !== topic || (recipient !== null && op.recipient !== recipient)) throw unavailable();
    return op;
  }
  close(purge = false) {
    this.stopped = true; this.discovery = null;
    this.unsubscribe?.();
    const db = this.db; this.db = null;
    if (!db) return;
    if (purge && this.scope) {
      const tx = db.transaction('intents', 'readwrite');
      const cursor = tx.objectStore('intents').index('scope').openCursor(IDBKeyRange.only(this.scope));
      cursor.onsuccess = () => { const row = cursor.result; if (row) { row.delete(); row.continue(); } };
      tx.oncomplete = tx.onabort = tx.onerror = () => db.close();
    } else db.close();
  }
}
