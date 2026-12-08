import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Stable, local helper identity. A corrupt identity must not select a fresh recovery namespace. */
export function coordinatorIdentity(directory: string): string {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'coordinator-identity-v1.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ id: crypto.randomUUID() }), { flag: 'wx', mode: 0o600 });
  } catch (e: any) { if (e.code !== 'EEXIST') throw e; }
  const { id } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Coordinator helper identity is unreadable');
  return id;
}
