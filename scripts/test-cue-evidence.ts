import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { arrangeEvidence, evidenceBlocks, evidenceCopy } from '../ui/lib/cue-evidence.ts';
import { resolveScreenRequest } from '../ui/lib/cue-screen.ts';

const options = `| Plan | Annual cost | Delivery |
|---|---:|---|
| Base | $40 | Friday |
| Plus | $75 | Tuesday |`;

test('a decision keeps prices, dates, qualifications and missing values with the right option', () => {
  const report = `${options}\n| Rush | | Monday |\n\n- [x] Plus includes support\n- [ ] Rush price confirmed\n\n> Do not choose Rush without a quote.`;
  const [table, tasks, quote] = evidenceBlocks(report, 'M-3');
  assert.equal(table.kind, 'table');
  assert.deepEqual(table.columns, ['Plan', 'Annual cost', 'Delivery']);
  assert.deepEqual(table.rows, [['Base', '$40', 'Friday'], ['Plus', '$75', 'Tuesday'], ['Rush', '', 'Monday']]);
  assert.equal(tasks.kind, 'checklist');
  assert.equal(quote.kind, 'quote');
  assert.equal(quote.text, '> Do not choose Rush without a quote.');
  const malformed = `${options}\n| Slow | $10 | Sunday | cancelled |`;
  assert.equal(evidenceBlocks(malformed, 'M')[0].kind, 'text', 'never lose the extra cell');
});

test('the ninth block and all rows survive saving, including an oversized first row', () => {
  const table = `${options.split('\n').slice(0, 2).join('\n')}\n| ${'A'.repeat(3200)} | $10 | Monday |\n| Total | $90 | Friday |`;
  const report = `${'Repeat.\n\n'.repeat(8)}${table}`.replaceAll('\n', '\r\n');
  const blocks = evidenceBlocks(report, 'M:5');
  assert.equal(new Set(blocks.map(b => b.id)).size, 9);
  assert.deepEqual(JSON.parse(JSON.stringify(blocks)), evidenceBlocks(report, 'M:5'));
  for (const b of blocks) assert.equal(report.slice(b.start, b.start + b.text.length), b.text);
  const last = blocks[8];
  assert.equal(last.kind, 'table');
  assert.equal(last.text, report.slice(report.indexOf('|')));
  assert.deepEqual(last.rows[1], ['Total', '$90', 'Friday']);
});

test('one gallery spans blank lines and a caption separates the next gallery', () => {
  const pair = '![Before](https://example.org/a(1).png)\n\n![After](https://example.org/b.png)';
  const blocks = evidenceBlocks(`:::gallery side-by-side\n${pair}\n:::\n\nSecond option:\n${pair}`, 'M');
  assert.deepEqual(blocks.map(b => b.kind), ['image', 'text', 'image']);
  assert.equal(blocks[0].kind, 'image');
  assert.equal(blocks[0].text, pair);
  assert.deepEqual(blocks[0].images.map(i => i.label), ['Before', 'After']);
});

test('copy source parts without rewriting escaping, prices, whitespace or CRLF', () => {
  const row = '| A \\| B | $40.00 | |';
  const table = `${options}\n${row}`.replaceAll('\n', '\r\n');
  const diff = '-  old  \r\n+  new';
  const link = '[Plan](https://example.org/a "Not approved")';
  const [t, d, l] = evidenceBlocks([table, '', '```diff', diff, '```', '', link].join('\r\n'), 'M');
  assert.equal(evidenceCopy(t), table);
  assert.equal(evidenceCopy(t, 'header-2'), 'Annual cost');
  assert.equal(evidenceCopy(t, 'row-3'), row);
  assert.equal(evidenceCopy(t, 'cell-3-1'), 'A \\| B');
  assert.equal(evidenceCopy(t, 'cell-3-2'), '$40.00');
  assert.equal(evidenceCopy(t, 'cell-3-3'), '');
  assert.equal(evidenceCopy(t, 'cell-4-1'), undefined);
  assert.equal(evidenceCopy(t, 'line-1'), undefined);
  assert.equal(evidenceCopy(d), diff);
  assert.equal(evidenceCopy(d, 'line-1'), '-  old  ');
  assert.equal(evidenceCopy(l, 'link-1'), link);
  const malformed = `${options}\n| A \\\\| B | $40 | Friday |`;
  assert.equal(evidenceBlocks(malformed, 'M')[0].kind, 'text');
});

test('a worker declaration must match one native block; otherwise extract the actual evidence', () => {
  const fence = (kind: string, body: string) => evidenceBlocks(`\`\`\`cue-${kind}\n${body}\n\`\`\``, 'M');
  assert.equal(fence('table', options)[0].worker, true);
  const mismatch = fence('list', options)[0];
  assert.equal(mismatch.kind, 'table');
  assert.equal(mismatch.worker, undefined);
  const mixed = fence('table', `${options}\n\n- Keep the old plan\n- Switch`);
  assert.deepEqual(mixed.map(b => b.kind), ['table', 'list']);
  assert.ok(mixed.every(b => !b.worker));
  assert.equal(fence('image', '![Mockup](file:///private)')[0].worker, undefined);
  for (const [name, body] of [['comparison', options], ['timeline', '- Friday: check\n- Monday: publish'],
    ['number', '$40'], ['chart', '![Costs](https://example.org/chart.png)'], ['map', '[Route](https://example.org/map)'],
    ['diagram', '![Flow](https://example.org/flow.png)']]) {
    const [block] = fence(name, body);
    assert.equal(block.format, name);
    assert.equal(block.text, body);
    assert.equal(fence(name, '<script>fake()</script>')[0].worker, undefined);
  }
});

test('code is inert; links stay external; answer suggestions are not evidence', () => {
  const code = '```diff\n- $40\n+ $42\n![not a picture](https://example.org/x)\n```';
  const blocks = evidenceBlocks(`${code}\n\n[Plan](https://ampcode.com/artifacts/example)\n[Bad](javascript:alert(1))\n\n<suggested-replies>\n- Approve\n- Reject\n</suggested-replies>`, 'M');
  assert.deepEqual(blocks.map(b => b.kind), ['diff', 'link', 'link']);
  assert.equal(blocks[0].text, code);
  assert.equal(blocks[1].kind, 'link');
  assert.equal(blocks[1].links[0].href, 'https://ampcode.com/artifacts/example');
  assert.equal(blocks[2].kind, 'link');
  assert.equal(blocks[2].links[0].href, '');
  const attached = evidenceBlocks('Ship?\n<suggested-replies>\n- Yes\n- No\n</suggested-replies>', 'M');
  assert.deepEqual(attached.map(b => b.text), ['Ship?']);
});

test('arrangement rejects a dropped negation, invented price, duplicate and foreign source', () => {
  const report = 'Do not ship.\n\nCost: $40.';
  const [a, b] = evidenceBlocks(report, 'M');
  const foreign = evidenceBlocks(report, 'N')[0];
  assert.deepEqual(arrangeEvidence([a, b], [{ ...a, text: 'ship.' }, { ...b, text: 'Cost: $4.' }, foreign]), []);
  assert.deepEqual(arrangeEvidence([a, b], [b, b, a]), [b, a]);
  assert.deepEqual(evidenceBlocks('', 'M'), []);
  assert.deepEqual(evidenceBlocks(report, ''), []);
});

test('the actual component exposes the decision, discloses clipping and never embeds an artifact', async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  // The shared Markdown renderer reads the page query when it imports api.ts.
  Object.assign(globalThis, { location: new URL('http://localhost/') });
  try {
    const { default: Evidence } = await vite.ssrLoadModule('/components/CueEvidence.svelte');
    const { render } = await vite.ssrLoadModule('svelte/server');
    const draw = (text: string, picks?: { id: string; text: string }[]): string =>
      render(Evidence, { props: { text, messageId: 'M', picks } }).body;
    const html = draw(`${options}\n${'| Other | $85 | Monday |\n'.repeat(6)}| Hidden | $95 | Wednesday |\n\n[Plan](https://ampcode.com/artifacts/example)`);
    assert.match(html, /Plus[^]*\$75[^]*Tuesday/);
    assert.match(html, /Show All 9 Rows/);
    assert.doesNotMatch(html, /Hidden|iframe/);
    assert.match(html, /href="https:\/\/ampcode.com\/artifacts\/example" target="_blank"/);
    assert.match(draw(''), /No report evidence available/);
    assert.doesNotMatch(draw('[No](javascript:alert(1))'), /href=/);
    assert.match(draw('```html\n<script>doSomething()<\/script>\n```'), /&lt;script/);
    assert.match(draw('```diff\n-a\n+b\n```'), /Copy Markdown/);
    assert.match(draw('Literal `<suggested-replies>` still here.'), /still here/);
    assert.match(draw('Use `example <suggested-replies>literal</suggested-replies>`.'), /literal&lt;\/suggested-replies/);
    assert.match(draw('[ref]: https://example.org/source'), /https:\/\/example.org\/source/);
    assert.match(draw('Report: <suggested-replies> not closed. Still waiting.'), /Still waiting/);
    assert.match(draw('[Plan](https://example.org/a "Not approved")'), /Not approved/);
    const artifact = draw('![Plan](https://ampcode.com/artifacts/example)');
    assert.match(artifact, /href="https:\/\/ampcode.com\/artifacts\/example" target="_blank"/);
    assert.doesNotMatch(artifact, /<img|iframe/);
    const last = '![Fifth](file:///local "Not final")';
    const gallery = '![First](https://example.org/a)\r\n\r\n'.repeat(4) + last;
    const [group] = evidenceBlocks(gallery, 'M');
    assert.equal(evidenceCopy(group), gallery);
    assert.equal(evidenceCopy(group, 'image-5'), last);
    assert.match(draw(gallery), /Show All 5 Images/);
    assert.doesNotMatch(draw(gallery), /Fifth/);
    const { default: Decision } = await vite.ssrLoadModule('/components/DecisionEvidence.svelte');
    const move = resolveScreenRequest({ text: gallery, message: 'M' }, 'show image 5');
    const show = (text: string): string => render(Decision, { props: { text, message: 'M', move } }).body;
    assert.match(show(gallery), /Image unavailable[^]*Fifth[^]*Not final[^]*Copy image 5/);
    assert.doesNotMatch(show(gallery), /file:\/\//);
    assert.doesNotMatch(show(gallery.replace('Fifth', 'Other')), /Copy image 5|Other/);
    const arranged = draw('Do not ship.\n\nCost: $40.', [{ id: 'M:0', text: 'Do not ship.' }, { id: 'M:14', text: 'Cost: $4.' }]);
    assert.match(arranged, /Arranged by Cue[^]*Do not ship/);
    assert.doesNotMatch(arranged, /Cost:/);
    const text = 'First paragraph.\n\nLast paragraph.';
    const picks = evidenceBlocks(text, 'M').reverse();
    const focus = resolveScreenRequest({ text, message: 'M' }, 'focus block 1');
    const focused = (stage: boolean) => render(Evidence, { props: { text, messageId: 'M', picks, move: focus, stage } }).body;
    assert.match(focused(false), /Source block 2[^]*Last paragraph[^]*data-screen="focus"[^]*Source block 1[^]*First paragraph/);
    assert.match(focused(true), /2 · text[^]*aria-pressed="true"[^]*1 · text[^]*Source block 1[^]*First paragraph/);
    assert.doesNotMatch(focused(true), /Last paragraph/);
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
    await vite.close();
  }
});
