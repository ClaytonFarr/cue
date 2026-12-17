import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import Database from 'better-sqlite3';

const valid = (id: unknown): id is string => typeof id === 'string' && /^T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
export function denied(): never {
  throw Object.assign(new Error('Outside the Cue trial allowlist'), { status: 403 });
}

export function seal(record: unknown) {
  const { CUE_ACCOUNT_ACCESS_TOKEN: key, CUE_TRIAL_BUILD: build, CUE_PORTAL_OWNER_ID: owner } = process.env;
  if (!key || !owner || !build || !/^[a-f0-9]{40}$/.test(build)) denied();
  return createHmac('sha256', key).update(JSON.stringify(['cue-engine', build, owner, record])).digest('hex');
}

/** Require the actual tool result paired to the Space's creation call, never a mention in prose or a list. */
export function spaceChild(call: any, result: any): string {
  if (call?.type !== 'tool_use' || !call.id || call.name !== 'create_thread' || result?.type !== 'tool_result' ||
      result.toolUseID !== call.id || result.run?.status !== 'done') denied();
  const id = result.run.result?.threadID ?? result.run.result?.threadId;
  if (!valid(id)) denied();
  return id;
}

/** Only the isolated launcher records successful creates. A copied ID or Space membership has no authority. */
export class Trial {
  readonly workers: Set<string>;
  readonly spaces = new Map<string, string>();
  readonly starts = new Map<string, string>();
  private readonly readings = new Set<string>();
  readonly readOnly: boolean;
  private readonly db: Database.Database;
  private readonly signature: string;

  constructor(private dir: string) {
    const { record, signature } = JSON.parse(fs.readFileSync(path.join(dir, 'trial.json'), 'utf8'));
    if (!record || signature !== seal(record) || typeof record.readOnly !== 'boolean' || !Array.isArray(record.created)) denied();
    this.signature = signature;
    this.readOnly = record.readOnly;
    this.workers = new Set();
    for (const item of record.created) {
      if (!valid(item.id) || this.workers.has(item.id) || this.spaces.has(item.id)) denied();
      if (item.kind === 'createSpace' && item.response?.threadID === item.id && typeof item.title === 'string') {
        this.spaces.set(item.id, item.title);
        continue;
      }
      if (item.kind === 'spaceStart') {
        if (!this.spaces.has(item.space) || item.id !== spaceChild(item.call, item.response)) denied();
        this.starts.set(item.id, item.space);
      } else if (item.kind !== 'createWorker' || item.space !== undefined || typeof item.response !== 'string' || item.response.trim() !== `https://ampcode.com/threads/${item.id}`) denied();
      this.workers.add(item.id);
    }
    this.db = new Database(path.join(dir, 'guard.db'));
    this.db.exec('CREATE TABLE IF NOT EXISTS gate (id INTEGER PRIMARY KEY, next INTEGER, paused INTEGER); INSERT OR IGNORE INTO gate VALUES (1,0,0)');
    if (!this.readOnly) for (const entry of fs.readdirSync(dir)) {
      if (!entry.startsWith('discussion-')) continue;
      const id = entry.slice('discussion-'.length);
      if (fs.readFileSync(path.join(dir, entry), 'utf8') === seal(['discussion', signature, id])) this.reading(id);
    }
  }

  // A lost creation response requires investigation, not a second creation on restart.
  beginCreation(action: string) {
    if (this.readOnly) denied();
    this.db.exec('CREATE TABLE IF NOT EXISTS creating (id INTEGER PRIMARY KEY, action TEXT)');
    if (!this.db.prepare('INSERT OR IGNORE INTO creating VALUES (1, ?)').run(action).changes) denied();
  }

  endCreation(action: string) {
    this.db.prepare('DELETE FROM creating WHERE id=1 AND action=?').run(action);
  }

  // A shared burst of 120 writes, draining at two per second. Persist the pause before throwing.
  write() {
    if (this.readOnly) denied();
    const now = Date.now();
    const row = this.db.prepare(`UPDATE gate SET next=max(next,?)+500, paused=paused OR next>=? WHERE id=1 RETURNING paused`).get(now, now + 60000) as { paused: number };
    if (row.paused) throw Object.assign(new Error('Cue trial paused after a write spike'), { status: 429 });
  }

  discussion(id: string) {
    if (!this.readings.has(id)) denied();
    fs.writeFileSync(path.join(this.dir, `discussion-${id}`), seal(['discussion', this.signature, id]), { flag: 'wx', mode: 0o600 });
  }

  reading(id: string) {
    if (this.readOnly || !valid(id) || this.workers.has(id) || this.spaces.has(id)) denied();
    this.readings.add(id);
  }

  read(id: string) {
    if (process.argv[2] === '--start' && this.spaces.has(id) && !this.readOnly) return;
    if (!this.workers.has(id) && !this.readings.has(id)) denied();
  }

  cli(args: string[]) {
    if (args.join(' ') === 'projects list --json' || args[0] === 'threads' && args[1] === 'search') return '[]';
    if (args.length === 3 && args[0] === 'threads' && args[1] === 'export' && this.workers.has(args[2])) return;
    if (args.length !== 3 || args[0] !== 'threads' || args[1] !== 'archive' || !this.readings.has(args[2])) denied();
    this.write();
  }

  socket(id: string, method: string) {
    this.read(id);
    if (method === 'client_resume' || method === 'client_reauthorize') return;
    if (this.spaces.has(id) ? method !== 'client_post_space_chat_message' : method !== 'client_append_user_msg') denied();
    this.write();
  }
}

const dir = process.env.CUE_TRIAL_DIR;
export const observing = process.argv.includes('--observe');
if (observing && (dir !== undefined || process.env.CUE_ACCOUNT_AUTH !== '1' || !process.env.CUE_HOME)) denied();
if (process.argv.includes('--trial') && !dir) denied();
if (dir && ['--init', '--create'].includes(process.argv[2]) && !fs.existsSync(path.join(dir, 'trial.json'))) {
  const record = { created: [], readOnly: false };
  fs.writeFileSync(path.join(dir, 'trial.json'), JSON.stringify({ record, signature: seal(record) }), { mode: 0o600, flag: 'wx' });
}
export const trial = dir === undefined ? null : new Trial(dir);
export const readOnly = observing || trial?.readOnly === true;
