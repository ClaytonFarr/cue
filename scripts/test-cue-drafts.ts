import assert from 'node:assert/strict';
import test from 'node:test';
import { readDraft, saveDraft } from '../ui/lib/cue-drafts.ts';

function windowStore(data: Map<string, string>, scope = 'owner') {
  const namespace = `${scope}/`;
  return {
    get: (key: string) => data.get(namespace + key) ?? null,
    scopedKeys: (prefix: string) => [...data.keys()].filter(key => key.startsWith(namespace + prefix)).map(key => key.slice(namespace.length)),
    set(key: string, value: string | null) {
      assert.ok(key.startsWith('compose:'));
      if (value === null) data.delete(namespace + key);
      else data.set(namespace + key, value);
    },
  };
}

const value = (text: string, evidence = 'v1', previous: string[] = []) => ({ text, evidence, previous });

test('two editors fork the same revision, keep typing, restart and clear independently', () => {
  const data = new Map<string, string>();
  const a = windowStore(data), b = windowStore(data);
  saveDraft(a, 'ask', undefined, value('base'));
  let left = readDraft(a, 'ask', 'v1'), right = readDraft(b, 'ask', 'v1');
  left = saveDraft(a, 'ask', left, value('L'));
  right = saveDraft(b, 'ask', right, value('R'));
  left = saveDraft(a, 'ask', left, value('Left'));
  right = saveDraft(b, 'ask', right, value('Right'));
  const restarted = readDraft(windowStore(data), 'ask', 'v1');
  assert.deepEqual([restarted.text, ...restarted.previous].sort(), ['Left', 'Right']);
  assert.equal(data.size, 2);
  saveDraft(a, 'ask', left, value(''));
  assert.equal(readDraft(windowStore(data), 'ask', 'v1').text, 'Right');
  saveDraft(b, 'ask', right, value(''));
  assert.equal(readDraft(windowStore(data), 'ask', 'v1').text, '');
});

test('different evidence requires review, scoped legacy values migrate, and discard survives restart', () => {
  const data = new Map<string, string>();
  const a = windowStore(data);
  a.set('compose:cue:bound:ask', JSON.stringify(value('bound', 'v1', ['older'])));
  const old = readDraft(a, 'ask', 'v1'), current = readDraft(a, 'ask', 'v2');
  assert.equal(old.text, 'bound');
  assert.equal(current.text, '');
  assert.deepEqual(current.previous, ['bound', 'older']);
  saveDraft(a, 'ask', current, value('current', 'v2', current.previous));
  saveDraft(a, 'ask', old, value('late', 'v1', old.previous));
  const restored = readDraft(windowStore(data), 'ask', 'v2');
  assert.equal(restored.text, 'current');
  assert.deepEqual(restored.previous.sort(), ['bound', 'late', 'older']);
  saveDraft(a, 'ask', restored, value('', 'v2'));
  assert.deepEqual(readDraft(windowStore(data), 'ask', 'v2').previous, []);
  a.set('compose:cue:bound:home', 'broken');
  a.set('compose:cue:home', 'unbound');
  assert.deepEqual(readDraft(a, 'home', 'v1').previous, ['unbound']);
});

test('home, related ask IDs and other accounts stay separate; failed saves retain durable text', () => {
  const data = new Map<string, string>();
  const a = windowStore(data), b = windowStore(data, 'other');
  const before = saveDraft(a, 'ask', undefined, value('private'));
  saveDraft(b, 'ask', undefined, value('other'));
  saveDraft(a, 'home', undefined, value('home'));
  saveDraft(a, 'ask:1', undefined, value('related'));
  const full = { ...a, set(key: string, raw: string | null) { if (!raw) a.set(key, raw); } };
  const pending = saveDraft(full, 'ask', before, value('in memory'));
  assert.equal(pending.text, 'in memory');
  assert.equal(pending.unsaved, true);
  const restored = readDraft(a, 'ask', 'v1');
  assert.equal(restored.text, 'private');
  assert.deepEqual(restored.previous, []);
  assert.equal(readDraft(b, 'ask', 'v1').text, 'other');
  assert.equal(readDraft(b, 'home', 'v1').text, '');
});
