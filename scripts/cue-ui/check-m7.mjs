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
  ab('fill', '#cue-draft', '');
  ab('click', '.subject .home-link');
  run(`window.voice = await import('/lib/voice.svelte.ts'); window.c = voice.call;
    c.target = { kind:'puck', thread:null, title:'Puck', asks:[
      {id:'ask-pricing', title:'Annual Pricing'}, {id:'ask-research', title:'Buyer Research'}, {id:'removed', title:'Old project'}] };
    c.state = 'listening'; c.focus = true;
    window.stateOfScreen = () => [c.onAsk?.id ?? null, document.querySelector('.talk-mode h1')?.textContent, document.querySelector('.subject h1')?.textContent ?? null];`);
  wait('!!document.querySelector(".talk-mode h1")');
  const home = run('return stateOfScreen()');
  assert.equal(home[0], null);
  run(`c.lines = [{who:'puck', text:'Annual Pricing', at:1}]`);
  assert.deepEqual(run('return stateOfScreen()'), home);
  assert.deepEqual(run('return begin().asks.map(a => a.ask).sort()'), ['ask-pricing', 'ask-research']);
  for (const action of ['send', 'answer', 'edit', 'removed']) {
    assert.equal(run(`return begin().reply('${action}')`), false);
    assert.deepEqual(run('return stateOfScreen()'), home);
  }
  run(`window.openTurn = begin(); window.price = openTurn.asks.find(a => a.ask === 'ask-pricing').id`);
  assert.equal(run('return openTurn.reply(price)'), true);
  wait('!!document.querySelector(".talk-mode .visual td")');
  const onPrice = ['ask-pricing', 'Annual Pricing', 'Change checkout before the launch?'];
  assert.deepEqual(run('return stateOfScreen()'), onPrice);
  assert.equal(run('return openTurn.reply(openTurn.asks.find(a => a.ask === "ask-research").id)'), false);
  assert.equal(run('const talk = begin(); return talk.reply(talk.parts[7].id)'), true);
  assert.deepEqual(run('return [...document.querySelectorAll("[data-pointed]")].map(e => [!!e.closest(".talk-mode"),e.textContent])'), [[true, '$249']]);
  run(`c.lines.push({who:'puck', text:'Buyer Research', at:2})`);
  assert.deepEqual(run('return stateOfScreen()'), onPrice);
  shot('talk');
  run(`window.late = begin(); c.focus = false`);
  wait('!document.querySelector(".talk-mode")');
  ab('fill', '#cue-draft', 'Stay here');
  assert.equal(run('const t = begin(); return t.reply(t.asks.find(a => a.ask === "ask-research").id)'), false);
  assert.deepEqual(run('return stateOfScreen()'), [onPrice[0], null, onPrice[2]]);
  run(`c.focus = true; window.realFetch = fetch; window.fetch = async (...args) => {
    const response = await realFetch(...args);
    if (!response.url.endsWith('/api/cue')) return response;
    const data = await response.json(); data.staleSources = data.record.asks.find(a => a.id === 'ask-pricing').sources;
    return new Response(JSON.stringify(data), {headers:response.headers});
  }`);
  ab('wait', '--fn', '!!document.querySelector(".hold") && !document.querySelector("figure.shown, .talk-mode .visual")', '--timeout', '22000');
  assert.equal(run('return late.reply(late.parts[7].id)'), false);
  assert.equal(run(`return begin().asks.some(a => a.ask === 'ask-pricing') || !!begin().parts.length`), false);
  assert.deepEqual(run('return stateOfScreen()'), onPrice);
  shot('stale');
  console.log('PASS Talk opening, unsupported commands, removed ask, accepted ask, Talk target, refusal, late reply and stale source');
} finally { ab('close'); }
