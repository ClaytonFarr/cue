// Use the fixture's quote label once, then its normal answer label so a stray Enter would deliver.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const base = process.env.CUE_UI_BASE ?? 'http://127.0.0.1:31475/';
const browser = (...args) => execFileSync('agent-browser', ['--session', `cue-quote-${process.pid}`, ...args], { encoding: 'utf8' });
const field = '#cue-draft';
function checkEmpty() {
  browser('click', field);
  browser('press', 'Enter');
  assert.equal(browser('get', 'value', field).trim(), '');
  assert.equal(browser('eval', `performance.getEntriesByType('resource').filter(e => e.name.endsWith('/cue/route')).length`).trim(), '0');
  assert.deepEqual(JSON.parse(execFileSync('curl', ['-fsS', base + 'api/cue/directions'])).directions, []);
}

try {
  browser('open', base + '?scenario=quote');
  browser('set', 'viewport', '1280', '720', '2');
  browser('click', '[data-ask="ask-pricing"]');
  browser('fill', field, '$249');
  browser('press', 'Enter');
  browser('wait', '--text', 'Send quote');
  browser('eval', `history.replaceState(null, '', '/')`);
  browser('fill', field, 'Cancel');
  browser('press', 'Enter');
  browser('wait', '--text', 'Quote cancelled');
  browser('eval', 'performance.clearResourceTimings()');
  checkEmpty();
  browser('reload');
  browser('click', '[data-ask="ask-pricing"]');
  browser('wait', '--text', 'Cue asked for confirmation');
  checkEmpty();
  console.log('PASS Cancel then Enter leaves no draft or direction, including after reload');
} finally {
  browser('close');
}
