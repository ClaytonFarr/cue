import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { evidenceBlocks } from '../ui/lib/cue-evidence.ts';

const skill = readFileSync(new URL('../.agents/skills/reporting-cue-decisions/SKILL.md', import.meta.url), 'utf8');
const docs = readFileSync(new URL('../docs/worker-reports.md', import.meta.url), 'utf8');
const examples = [...docs.matchAll(/^```cue-([\w-]+)\n([\s\S]*?)\n```$/gm)];

test('decision examples keep the facts, optional visual, recommendation and question in order', () => {
  const booking = evidenceBlocks(skill.split('## Example: booking a delivery\n')[1], 'booking');
  assert.deepEqual(booking.map(b => b.kind), ['text', 'table', 'list', 'text', 'text']);
  assert.match(booking[0].text, /blocked on your approval/);
  assert.equal(booking[1].kind, 'table');
  assert.deepEqual(booking[1].rows[1], ['Express', '$55', 'Wednesday']);
  assert.equal(booking[2].worker, true);
  assert.equal(booking[2].format, 'timeline');

  const plain = evidenceBlocks(docs.split('### Example without a visual\n')[1].split('## Cue blocks')[0], 'export');
  assert.deepEqual(plain.map(b => b.kind), ['table', 'text', 'text']);
  assert.match(plain[0].text, /12 private comments/);
  for (const report of [booking, plain]) {
    assert.match(report.at(-2)!.text, /^I recommend .* because /);
    assert.match(report.at(-1)!.text, /^[^?]+\?$/);
  }
});

test('every documented Cue fence declares one matching block and preserves the source', () => {
  const formats = new Map(Object.entries({
    timeline: 'table', comparison: 'table', number: 'text', chart: 'image', map: 'link', diagram: 'image',
  }));
  const native = ['table', 'list', 'checklist', 'quote', 'image', 'link', 'code', 'diff'];
  assert.deepEqual(examples.map(([, name]) => name).sort(), [...formats.keys(), ...native].sort());
  for (const [source, name, body] of examples) {
    const blocks = evidenceBlocks(source, name);
    assert.equal(blocks.length, 1, name);
    const [block] = blocks;
    assert.equal(block.worker, true, name);
    assert.equal(block.format, formats.has(name) ? name : undefined, name);
    assert.equal(block.kind, formats.get(name) ?? name, name);
    assert.equal(block.text, body, name);
    assert.equal(source.slice(block.start, block.start + block.text.length), body, name);
  }
});

test('invalid declarations leave ordinary evidence and unsafe media get no usable URL', () => {
  for (const [source, name, body] of examples) {
    const variants = [
      source.replace(`cue-${name}`, 'cue-unknown'),
      source.replace(body, `${body}\n\nExtra paragraph.`),
      source.replace(body, 'Not the promised format.'),
      source.slice(0, -3),
    ];
    if (body.includes('https://')) {
      const unsafe = source.replace('https://', 'file:///');
      variants.push(unsafe);
      const [block] = evidenceBlocks(unsafe, name);
      assert.ok(block.kind === 'image' || block.kind === 'link');
      assert.equal((block.kind === 'image' ? block.images : block.links)[0].href, '');
    }
    for (const variant of variants) {
      const blocks = evidenceBlocks(variant, name);
      assert.ok(blocks.length > 0, variant);
      assert.ok(blocks.every(b => !b.worker && !b.format), variant);
    }
    assert.deepEqual(evidenceBlocks(variants[1], name).map(b => b.text), [body, 'Extra paragraph.']);
  }
});
