import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';

export type Account = { client: string; subject: string };
export type Grant = Account & {
  email?: string;
  id: string; access: string; refresh: string; identity: string; scope: string; expires: number;
};

/** Registration order is stable. The connection ID changes on sign-in, not refresh. */
export class ChatGPTProfile {
  private readonly file: string;
  readonly host: string;

  constructor(directory: string) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, 'sessions.db');
    const dir = fs.lstatSync(directory);
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077)) throw Error('Private directory required');
    fs.closeSync(fs.openSync(this.file, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600));
    const stat = fs.statSync(this.file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== dir.uid || (stat.mode & 0o077)) throw Error('Private file required');
    const db = new Database(this.file);
    try {
      if (!db.pragma('user_version', { simple: true })) {
        const legacy = path.join(directory, 'registrations.json');
        const initial = fs.existsSync(legacy) ? JSON.parse(fs.readFileSync(legacy, 'utf8')) : { host: `urn:uuid:${randomUUID()}`, accounts: [] };
        db.transaction(() => {
          if (db.pragma('user_version', { simple: true })) return;
          db.exec(`CREATE TABLE host (id TEXT NOT NULL);
            CREATE TABLE accounts (client TEXT PRIMARY KEY, subject TEXT NOT NULL, grant_json TEXT);
            PRAGMA user_version=1`);
          db.prepare('INSERT INTO host VALUES (?)').run(initial.host);
          for (const a of initial.accounts) db.prepare('INSERT INTO accounts(client, subject) VALUES (?,?)').run(a.client, a.subject);
        }).immediate();
      }
      this.host = db.prepare('SELECT id FROM host').pluck().get() as string;
    } finally { db.close(); }
  }

  get accounts() {
    const db = new Database(this.file, { readonly: true });
    try { return db.prepare('SELECT client, subject FROM accounts ORDER BY rowid').all() as Account[]; }
    finally { db.close(); }
  }

  read(client: string) {
    const db = new Database(this.file, { readonly: true });
    try { return readGrant(db, client); } finally { db.close(); }
  }

  /** Hold a process-safe write reservation across rotation. Never block the event loop waiting for another refresh. */
  async update(client: string, change: (current?: Grant) => Promise<Grant | null>) {
    const db = new Database(this.file, { timeout: 0 });
    try {
      db.pragma('secure_delete=ON');
      for (let i = 0; ; i++) {
        try { db.exec('BEGIN IMMEDIATE'); break; }
        catch (e) {
          if (!(e instanceof Database.SqliteError) || e.code !== 'SQLITE_BUSY' || i >= 1400) throw e;
          await delay(50);
        }
      }
      const grant = await change(readGrant(db, client));
      if (grant) {
        db.prepare('INSERT OR IGNORE INTO accounts(client,subject) VALUES (?,?)').run(client, grant.subject);
        if (!db.prepare('UPDATE accounts SET grant_json=? WHERE client=? AND subject=?').run(JSON.stringify(grant), client, grant.subject).changes) {
          throw Error('ChatGPT account mismatch');
        }
      } else db.prepare('UPDATE accounts SET grant_json=NULL WHERE client=?').run(client);
      db.exec('COMMIT');
      return grant;
    } finally { db.close(); }
  }
}

function readGrant(db: Database.Database, client: string): Grant | undefined {
  const row = db.prepare('SELECT subject, grant_json FROM accounts WHERE client=?').get(client) as { subject: string; grant_json: string } | undefined;
  if (!row?.grant_json) return;
  const grant = JSON.parse(row.grant_json) as Grant;
  if (grant.client !== client || grant.subject !== row.subject || !grant.scope.split(' ').includes('chatgpt.tokens.use.direct')) throw Error('Invalid ChatGPT session');
  return grant;
}
