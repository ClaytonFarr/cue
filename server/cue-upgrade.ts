import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// The two stores open lazily, in either order. Check the other generation
// without running its constructor (which can migrate or recover claims).
export function approvedCompanion(directory: string, companion: 'record' | 'journal') {
  const journal = companion === 'journal';
  const base = journal ? path.join(directory, 'cue-directions', 'coordinator-operations-v1')
    : path.join(directory, '..', 'cue-record-v1');
  if (!fs.existsSync(`${base}.sqlite`) && !fs.existsSync(`${base}.json`)) {
    // Early records could exist before the first direction was sent.
    return journal && !fs.existsSync(path.dirname(base));
  }
  const approved = journal ? process.env.CUE_UPGRADE_JOURNAL : process.env.CUE_UPGRADE_RECORD;
  if (!approved || !/^[a-f0-9-]{36}$/.test(approved)) return false;
  const manifest = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
  if (manifest.generation !== approved || (journal && manifest.schema !== 1)) return false;
  const db = new Database(`${base}.sqlite`, { readonly: true });
  try {
    const rows = db.prepare('SELECT * FROM identity').all() as { generation: string; schema?: number }[];
    return rows.length === 1 && rows[0].generation === approved && (journal
      ? [1, 2, 3].includes(rows[0].schema ?? 0)
      : [0, 1].includes(db.pragma('user_version', { simple: true }) as number));
  } finally { db.close(); }
}
