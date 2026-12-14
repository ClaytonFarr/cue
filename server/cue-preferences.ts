import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { ModelJob } from './model-jobs.ts';

type Role = ModelJob | 'agent';
type Catalog = Record<Role, readonly string[]>;
// First qualified entry is the recommendation. An Amp connection is not qualification.
const qualified: Catalog = { ask: [], answer: [], evidence: [], priority: [], speech: [], agent: [] };
export const defaultInstructions = `In voice, name the project or thread first. Announce topic changes. Cover one item at a time in one or two sentences, then offer detail. Point to the screen for lists, tables, code and links.
In text, use short paragraphs. Link each thread you mention and avoid repeating the page.
Use the report's words for facts. Identify your inferences. If intent is unclear, ask before treating a turn as an answer.`;

// Missing on older profiles. Null follows Amp's Puck rather than copying today's selection.
type Saved = { revision: number; instructions: string | null; character?: string | null; choices: Partial<Record<Role, string>> };
export function cuePreferences(directory: string, catalog = qualified) {
  const file = join(directory, 'agent-settings.json');
  const generation = createHash('sha256').update(directory).digest('hex');
  const saved = (): Saved => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { revision: 0, instructions: null, choices: {} };
  function read() {
    const record = saved();
    const models = (Object.keys(catalog) as Role[]).map(role => {
      const options = catalog[role], choice = record.choices[role] ?? null;
      return { role, options, choice, selected: choice === null ? options[0] ?? null : options.includes(choice) ? choice : null };
    });
    return { generation, revision: record.revision, instructions: record.instructions ?? defaultInstructions, defaults: defaultInstructions,
      character: record.character ?? null, models };
  }
  function update(input: unknown) {
    const record = saved();
    const invalid = () => { throw Object.assign(Error('Invalid Cue preference'), { status: 400 }); };
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
    const patch = input as Record<string, unknown>;
    if (patch.generation !== generation || patch.revision !== record.revision) throw Object.assign(Error('Settings changed. Reopen Settings to review them.'), { status: 409 });
    if (('instructions' in patch || 'character' in patch) && Object.keys(patch).length === 3) {
      const key = 'instructions' in patch ? 'instructions' : 'character';
      const value = patch[key];
      if (value !== null && (typeof value !== 'string' || !value.trim() || value.length > 4000)) return invalid();
      record[key] = key === 'instructions' && value === defaultInstructions ? null : value;
    } else if ('role' in patch && 'model' in patch && Object.keys(patch).length === 4) {
      if (typeof patch.role !== 'string' || !Object.hasOwn(catalog, patch.role)) return invalid();
      const role = patch.role as Role;
      if (patch.model === null) delete record.choices[role];
      else if (typeof patch.model === 'string' && catalog[role].includes(patch.model)) record.choices[role] = patch.model;
      else return invalid();
    } else return invalid();
    record.revision++;
    writeFileSync(file + '.tmp', JSON.stringify(record), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return read();
  }
  return { read, update };
}
export type CuePreferences = ReturnType<ReturnType<typeof cuePreferences>['read']>;
