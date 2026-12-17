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

  browser('open', base + '?scenario=quote');
  browser('click', '[data-ask="ask-research"]');
  browser('fill', field, 'Friday');
  browser('press', 'Enter');
  browser('wait', '--text', 'Send quote');
  // Hold only the response. The fixture has already processed the submission
  // when the user starts typing, so an interrupted delivery may have succeeded.
  browser('eval', `history.replaceState(null, '', '/');
    const originalFetch = window.fetch;
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      if (String(url).endsWith('/cue/route')) {
        await new Promise(resolve => window.release = resolve);
        options.signal.throwIfAborted();
      }
      return response;
    }; void 0`);
  for (const [submitted, newer, expected] of [
    ['Cancel', 'Monday', 'Quote cancelled. Nothing sent.'],
    ['Monday', 'Tuesday', 'Submission interrupted. Check delivery before trying again.'],
  ]) {
    browser('fill', field, submitted);
    browser('press', 'Enter');
    browser('wait', '--fn', '!!window.release');
    browser('fill', field, newer);
    browser('eval', 'window.release(); delete window.release');
    browser('wait', '[data-route-feedback]');
    assert.equal(browser('get', 'text', '[data-route-feedback]').trim(), expected);
    assert.equal(browser('get', 'value', field).trim(), newer);
    const { directions } = JSON.parse(execFileSync('curl', ['-fsS', base + 'api/cue/directions']));
    assert.deepEqual(directions.map(d => d.text), submitted === 'Cancel' ? [] : ['Monday']);
    console.log('PASS typing during ' + submitted + ': ' + expected);
  }

  browser('set', 'viewport', '1280', '1440', '2');
  browser('open', base + '?scenario=quote');
  browser('click', '[data-ask="ask-copy"]');
  browser('fill', field, '$249');
  browser('press', 'Enter');
  browser('wait', '--text', 'Send quote');
  // Let the periodic snapshot see our own reservation before the POST resolves.
  browser('eval', `const send = window.fetch;
    window.fetch = async (url, options) => {
      const response = await send(url, options);
      if (String(url).endsWith('/cue/route')) {
        window.confirmation = options.signal;
        await new Promise(resolve => window.release = resolve);
        throw new TypeError('Lost confirmation response');
      }
      return response;
    }; void 0`);
  browser('fill', field, 'Yes, send it');
  browser('press', 'Enter');
  browser('wait', '--fn', '!!window.release');
  browser('wait', '--text', 'Received', '--timeout', '25000');
  assert.equal(browser('eval', 'window.confirmation.aborted').trim(), 'false');
  browser('eval', 'window.release()');
  browser('wait', '--fn', `!document.body.innerText.includes('Working on your message')`);
  assert.equal(browser('get', 'value', field).trim(), '');
  assert.equal(browser('get', 'count', '[data-route-feedback]').trim(), '0');
  browser('eval', `history.replaceState(null, '', '/')`);
  browser('reload');
  browser('click', '[data-ask="ask-copy"]');
  browser('wait', '--text', 'Received');
  assert.equal(browser('get', 'value', field).trim(), '');
  console.log('PASS refreshing during confirmation leaves only the receipt and no saved draft');
} finally {
  browser('close');
}
