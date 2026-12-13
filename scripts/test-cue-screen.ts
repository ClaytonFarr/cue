import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { exactWords, resolveDrawerRequest, resolveScreenRequest, screenCommand, screenIndex, validMove, type ScreenMove } from '../ui/lib/cue-screen.ts';

test('screen commands keep ambiguous targets local without swallowing discussion questions', () => {
  for (const text of ['show table', 'highlight "private" in cell 2 3', 'open details', 'clear', 'next']) assert.ok(screenCommand(text));
  for (const text of ['Show me why private comments are excluded?', 'Next time include them.', 'Open a new file.']) assert.ok(!screenCommand(text));
});

const text = `Public only.\n\n| Visibility | Count |\n|---|---:|\n${'| Public | 120 |\n'.repeat(202)}| Private | 12 |\n\nNever <script> here.\n\n![First](file:///local)\n![Second](https://example.org/2)\n\n<suggested-replies>Approve</suggested-replies>`;
const report = { text, message: 'M' };
const index = screenIndex(report);
const [intro, table, note, gallery] = index.blocks;
const resolve = (request: string) => resolveScreenRequest(report, request);

test('one-based source order, block and object targets and view-specific drawers', () => {
  for (const [request, expected] of [
    ['Show me the table', { action: 'show', blockId: table.id }],
    ['show details', { action: 'details', blockId: intro.id }],
    ['details block 2', { action: 'details', blockId: table.id }],
    ['focus on block 3', { action: 'focus', blockId: note.id }],
    ['scroll to row 203 in block 2', { action: 'scroll', blockId: table.id, part: 'row-203' }],
    ['highlight image 2', { action: 'highlight', blockId: gallery.id, part: 'image-2' }],
    ['highlight "Public" in block 2', { action: 'highlight', blockId: table.id, words: 'Public' }],
    ['clear highlights', { action: 'clear', blockId: intro.id }],
  ] as const) {
    const move = resolve(request);
    assert.deepEqual(move, { ...expected, revision: index.revision });
    assert.deepEqual(validMove(index, move), move);
  }
  assert.equal(resolveDrawerRequest('Open Details', ['evidence']), 'evidence');
  assert.equal(resolveDrawerRequest('Show me What’s in Play', ['overview']), 'overview');
  assert.equal(resolveDrawerRequest('Open Details', ['overview']), undefined);
  assert.equal(resolveDrawerRequest('Open Details and approve', ['evidence']), undefined);
});

test('ambiguous, invented, partial, stale, hidden and option targets fail closed', () => {
  for (const request of ['show text', 'show block 0', 'focus block 5', 'show table and approve', 'choose option 1',
    'scroll to cell 1 3', 'scroll to row 204', 'focus on image 0', 'scroll to image 1 in block 2',
    'highlight "Approve"', 'highlight "Public"', 'highlight "private"', 'highlight "Priv"',
    'highlight "Private" in block 1', 'highlight "---"', 'highlight " "', 'highlight "12" in cell 1 2']) {
    assert.equal(resolve(request), undefined, request);
  }
  assert.equal(exactWords('120, 12', '12'), 5);
  assert.equal(exactWords('unpaid', 'paid'), -1);
  assert.equal(exactWords('cost $12.00?', '$12.00'), 5);
  const focus = resolve('focus table')!;
  assert.equal(validMove(screenIndex({ ...report, text: text.replace('Private', 'Another') }), focus), undefined);
  assert.equal(validMove(screenIndex({ ...report, message: 'N' }), focus), undefined);
  assert.equal(validMove({ ...index, blocks: [intro] }, focus), undefined);
  for (const change of [{ action: 'answer' }, { blockId: 'foreign' }, { words: 'Public' }, { part: 'button' },
    { selector: '#answer' }, { action: 'highlight', words: 'Approve' }, { action: 'highlight', words: 12 }]) {
    assert.equal(validMove(index, { ...focus, ...change } as ScreenMove), undefined);
  }
});

test('Clear restores the manual drawer and stale previews never render a Send control', async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  Object.assign(globalThis, { location: new URL('http://localhost/') });
  try {
    const { CueDrawers } = await vite.ssrLoadModule('/components/CueView.svelte');
    const drawers = new CueDrawers();
    const overview = { pane: 'overview', source: null, report: false };
    const chat = { pane: 'evidence', source: { thread: 'T', message: 'M', hash: 'v1' }, report: false };
    const report = { ...chat, report: true };
    for (const manual of [undefined, chat, overview, report]) {
      drawers.open(manual);
      drawers.open(overview, true);
      drawers.open(report, true);
      assert.equal(drawers.visible, report);
      drawers.clear();
      assert.equal(drawers.visible, manual);
    }
    drawers.open(overview, true);
    drawers.open(chat);
    drawers.clear();
    assert.equal(drawers.visible, chat);

    const { default: Directions } = await vite.ssrLoadModule('/components/CueDirections.svelte');
    const { render } = await vite.ssrLoadModule('svelte/server');
    const preview = { generation: 'g', revision: 1, ask: 'a', destination: 'T', draft: 'Keep it' };
    const split = { generation: 'g', revision: 1, ask: 'a', text: 'Keep it', evidence: 'v1', legs: [{ destination: 'T', text: 'Keep it' }] };
    const draw = (change: object) => render(Directions, { props: { directions: [], work: () => ({ title: 'Thread' }), split, preview, ...change } }).body;
    assert.match(draw({}), />Send<\/button>/);
    assert.match(draw({ pending: true }), /disabled[^>]*>Send<\/button>/);
    for (const stale of [null, ...[{ generation: 'h' }, { revision: 2 }, { ask: 'b' }, { destination: 'U' }, { draft: 'New' }].map(c => ({ ...preview, ...c }))]) {
      const html = draw({ preview: stale });
      assert.doesNotMatch(html, />Send<\/button>/);
      assert.match(html, /out of date[^]*Don’t Send/);
    }
    assert.match(draw({ split: { ...split, preserveDraft: true }, preview: { ...preview, draft: 'Separate' } }), />Send<\/button>/);
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
    await vite.close();
  }
});

test('the component targets one part, reveals 203 rows, escapes source and clears; Talk stages only one visual', async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  Object.assign(globalThis, { location: new URL('http://localhost/') });
  try {
    const { default: Decision } = await vite.ssrLoadModule('/components/DecisionEvidence.svelte');
    const { render } = await vite.ssrLoadModule('svelte/server');
    const draw = (move?: ScreenMove, stage = false): string => render(Decision, { props: { ...report, move, stage } }).body;
    const html = draw(resolve('highlight "12"'));
    assert.equal(html.match(/<mark\b/g)?.length, 1);
    assert.match(html, /Private[^]*<mark[^>]*>12<\/mark>/);
    assert.doesNotMatch(html, /Approve|file:\/\//);
    assert.match(html, /Image unavailable/);
    assert.match(draw(resolve('highlight "<script>"')), /<mark[^>]*>&lt;script/);
    assert.match(draw(resolve('focus block 2')), /class="[^"]*dim/);
    assert.match(draw(resolve('highlight image 2')), /data-part="image-2"[^>]*data-target/);
    assert.equal(draw(resolve('highlight "Public" in cell 2 1')).match(/<mark\b/g)?.length, 1);
    assert.equal(draw(resolve('scroll to row 203')).match(/data-part="row-/g)?.length, 203);
    assert.equal(draw(resolve('clear')), draw());
    assert.equal(draw().match(/data-part="row-/g)?.length, 8);
    assert.equal(draw(undefined, true).match(/<article/g)?.length, 1);
    assert.match(draw(undefined, true), /data-kind="image"/);
    assert.doesNotMatch(draw(undefined, true), /Approve|<table/);
    const stage = (id: string | null, move?: ScreenMove) => render(Decision, { props: {
      ...report, stage: true, choice: { id, move }, move,
    } }).body;
    assert.doesNotMatch(stage(null), /<article/);
    assert.doesNotMatch(stage(null, resolve('show table')), /<article/);
    assert.match(stage(table.id), /data-kind="table"[^>]*data-picked/);
    const collapsed = (request: string) => render(Decision, { props: { ...report, stage: true,
      choice: { id: table.id, expanded: { [table.id]: false }, hidden: { [gallery.id]: true } }, move: resolve(request),
    } }).body;
    for (const request of ['scroll to row 203', 'highlight "Private"', 'show image']) {
      assert.match(collapsed(request), /report is hidden/);
      assert.doesNotMatch(collapsed(request), /data-screen|<figure|data-part="row-9"/);
    }
    assert.match(collapsed('scroll to row 2'), /data-screen="scroll"/);
    assert.doesNotMatch(collapsed('scroll to row 2'), /data-part="row-9"/);
    const optional = render(Decision, { props: { message: 'M', text: table.text, stage: true } }).body;
    assert.match(optional, /aria-pressed="false"/);
    assert.doesNotMatch(optional, /<article/);
    assert.doesNotMatch(draw(undefined, true), /data-picked|data-screen/);
    assert.doesNotMatch(draw(resolve('clear'), true), /data-picked|data-screen/);
    assert.doesNotMatch(draw(resolve('show block 1'), true), /<table|<figure/);
  } finally {
    Reflect.deleteProperty(globalThis, 'location');
    await vite.close();
  }
});
