import fs from 'node:fs';
import path from 'node:path';

const valid = (id: unknown): id is string => typeof id === 'string' && /^T-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
export function denied(): never {
  throw Object.assign(new Error('Outside the Cue trial allowlist'), { status: 403 });
}

/** Operator supplies only disposable worker IDs. No browser route can change the list or reset the counter. */
export class Trial {
  readonly workers: Set<string>;
  private readonly readings = new Set<string>();
  private readonly log: string;
  readonly limit: number;

  constructor(private dir: string) {
    const { workers, limit } = JSON.parse(fs.readFileSync(path.join(dir, 'trial.json'), 'utf8'));
    if (!Array.isArray(workers) || !workers.length || workers.length > 12 || !workers.every(valid) ||
        !Number.isInteger(limit) || limit < 0 || limit > 40) denied();
    this.workers = new Set(workers);
    this.limit = limit;
    this.log = path.join(dir, 'sends');
    if (limit) for (const entry of fs.readdirSync(dir)) {
      if (!entry.startsWith('discussion-')) continue;
      const id = entry.slice('discussion-'.length);
      if (fs.readFileSync(path.join(dir, entry), 'utf8') === JSON.stringify(workers)) this.reading(id);
    }
  }

  discussion(id: string) {
    if (!this.readings.has(id)) denied();
    fs.writeFileSync(path.join(this.dir, `discussion-${id}`), JSON.stringify([...this.workers]), { flag: 'wx', mode: 0o600 });
  }

  reading(id: string) {
    if (!this.limit || !valid(id) || this.workers.has(id)) denied();
    this.readings.add(id);
  }

  read(id: string) {
    if (!this.workers.has(id) && !this.readings.has(id)) denied();
  }

  cli(args: string[]) {
    if (args.join(' ') === 'projects list --json' || args[0] === 'threads' && args[1] === 'search') return '[]';
    if (args.length === 3 && args[0] === 'threads' && args[1] === 'export' && this.workers.has(args[2])) return;
    if (args.length !== 3 || args[0] !== 'threads' || args[1] !== 'archive' || !this.readings.has(args[2])) denied();
  }

  socket(id: string, method: string) {
    this.read(id);
    if (method === 'client_resume' || method === 'client_reauthorize') return;
    if (method !== 'client_append_user_msg') denied();
    // One byte per attempt, including uncertain sends. Exclusive slots survive restarts and overlapping helpers.
    for (let i = 0; i < this.limit; i++) {
      try { fs.writeFileSync(`${this.log}-${i}`, this.readings.has(id) ? 'R' : 'W', { flag: 'wx', mode: 0o600 }); return; }
      catch (e: any) { if (e.code !== 'EEXIST') throw e; }
    }
    denied();
  }
}

const dir = process.env.CUE_TRIAL_DIR;
export const observing = process.argv.includes('--observe');
if (observing && (dir !== undefined || process.env.CUE_ACCOUNT_AUTH !== '1' || !process.env.CUE_HOME)) denied();
if (process.argv.includes('--trial') && !dir) denied();
export const trial = dir === undefined ? null : new Trial(dir);
export const readOnly = observing || trial?.limit === 0;
