// Real CueView on the disposable preview. Only the owner of the user turn is simulated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const base = process.env.CUE_UI_BASE;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/);
assert.equal((await (await fetch(base + 'api/status')).json()).buildId, 'fake-preview');
const dir = process.cwd() + '/.amp/in/orb-backup/cue-ui-m7';
mkdirSync(dir, { recursive: true });
function ab(...args) {
  const result = JSON.parse(execFileSync('agent-browser', ['--session', 'cue-m7', ...args, '--json'], { encoding: 'utf8', timeout: 30000 }));
  assert.ok(result.success, result.error);
  return result.data;
}
const run = code => ab('eval', `(async () => {${code}})()`).result;
const wait = code => ab('wait', '--fn', code);
const shot = name => ab('screenshot', `${dir}/${name}.png`);
const pricing = '[data-ask="ask-pricing"]';
try {
  ab('open', base);
  ab('set', 'viewport', '1280', '900', '2');
  ab('click', pricing);
  wait('document.querySelectorAll("figure.shown td").length === 6');
  ab('fill', '#cue-draft', 'Keep this draft');
  shot('before');
  const parts = run(`window.begin = (await import('/lib/evidence-screen.ts')).beginEvidenceTurn;
    window.first = begin(); return first.parts.map(p => p.text)`);
  assert.deepEqual(parts, ['Plan', 'Checkout', 'Launch draft', 'Monthly', '$25', '$29', 'Annual', '$249', '$290']);
  assert.equal(run('window.nextTurn = begin(); return first.reply(first.parts[7].id)'), false);
  assert.equal(run('return nextTurn.reply("#cue-draft")'), false);
  assert.equal(run('return nextTurn.reply(nextTurn.parts[7].id)'), false);
  assert.equal(run('window.cancelled = begin(); cancelled.reply(null); return cancelled.reply(cancelled.parts[7].id)'), false);
  assert.equal(run('return document.querySelectorAll("[data-pointed]").length'), 0);
  assert.equal(run('window.live = begin(); return live.reply(live.parts[8].id)'), true);
  assert.equal(run('return live.reply(live.parts[7].id)'), false);
  assert.deepEqual(run(`return [[...document.querySelectorAll('[data-pointed]')].map(e => e.textContent),
    document.activeElement.id, document.querySelector('#cue-draft').value]`), [['$290'], 'cue-draft', 'Keep this draft']);
  shot('point');
  run('window.covered = begin()');
  ab('find', 'role', 'button', 'click', '--name', 'Details', '--exact');
  wait('!!document.querySelector("aside[aria-label=Details]")');
  assert.equal(run('return covered.reply(covered.parts[7].id)'), false);
  assert.equal(run('return begin().parts.length'), 0);
  ab('press', 'Escape');
  wait('!document.querySelector("aside[aria-label=Details]")');
  run('window.old = begin()');
  ab('click', '.subject .home-link');
  ab('click', pricing);
  wait('!!document.querySelector("figure.shown td")');
  assert.equal(run('return old.reply(old.parts[8].id)'), false);
  assert.equal(run('return begin().reply(old.parts[8].id)'), false);
  assert.equal(run('return document.querySelectorAll("[data-pointed]").length'), 0);
  assert.equal(run(`const changed = begin(); document.querySelector('figure.shown td').textContent = 'Replaced';
    return changed.reply(changed.parts[3].id)`), false);
  console.log('PASS exact table, one target, draft and focus, supersession, replay, cancellation, pane, remount and changed DOM');
} finally { ab('close'); }
