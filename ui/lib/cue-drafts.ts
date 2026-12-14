import type { store } from './api.ts';

type Storage = Pick<typeof store, 'get' | 'set' | 'scopedKeys'>;
type Value = { evidence: string; text: string; previous: string[]; review?: boolean };
export type Draft = Value & { revisions: string[]; unsaved?: boolean };

const prefix = (id: string) => `compose:cue:revision:${JSON.stringify(id)}:`;

function parse(raw: string | null): Value | null {
  if (!raw) return null;
  try {
    const { evidence, text, previous = [], review } = JSON.parse(raw);
    if (typeof evidence === 'string' && typeof text === 'string' && Array.isArray(previous) &&
        previous.every(item => typeof item === 'string')) return { evidence, text, previous, review: review === true };
  } catch { /* One unreadable record must not hide the others. */ }
  return null;
}

export function readDraft(storage: Storage, id: string, evidence: string): Draft {
  const revisions: string[] = [];
  const values: Value[] = [];
  for (const key of storage.scopedKeys(prefix(id)).sort().reverse()) {
    const value = parse(storage.get(key));
    if (!value) continue;
    revisions.push(key);
    values.push(value);
  }
  if (!values.length) {
    values.push(parse(storage.get(`compose:cue:bound:${id}`)) ??
      { evidence: '', text: storage.get(`compose:cue:${id}`) ?? '', previous: [] });
  }
  // Only a matching revision can populate the composer. Everything else requires explicit review.
  const selected = values.find(value => value.evidence === evidence && value.text);
  const text = selected?.text ?? '';
  const previous = new Set(values.flatMap(value => [value.text, ...value.previous]));
  previous.delete('');
  previous.delete(text);
  return { evidence, text, previous: [...previous], revisions, review: selected?.review };
}

/** Replace only immutable revisions this editor loaded, never a concurrent window's new edit. */
export function saveDraft(storage: Storage, id: string, before: Draft | undefined, value: Value): Draft {
  const key = `${prefix(id)}${Date.now()}:${crypto.randomUUID()}`;
  const raw = JSON.stringify(value);
  storage.set(key, raw);
  const revisions = before?.revisions ?? [];
  if (storage.get(key) !== raw) return { ...value, revisions, unsaved: true };
  for (const old of revisions) storage.set(old, null);
  return { ...value, revisions: [key] };
}
