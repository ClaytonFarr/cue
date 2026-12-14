// Standalone after pnpm build. No real model, account or worker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withCue } from './fixture.mjs';

const session = `jobs-${randomUUID().slice(0, 12)}`;
const go = (...args) => execFileSync('agent-browser', ['--session', session, ...args], {
  encoding: 'utf8', timeout: 20000, env: { ...process.env, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1' },
}).trim();
const button = name => go('find', 'role', 'button', 'click', '--name', name, '--exact');
const parent = path.resolve('.amp/in/orb-backup');
fs.mkdirSync(parent, { recursive: true });
const home = fs.mkdtempSync(path.join(parent, 'suggestions-'));
const output = path.resolve('.amp/in/artifacts', session);
fs.mkdirSync(output, { recursive: true });
function capture(name) {
  go('eval', 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(go('eval', 'devicePixelRatio'), '2');
  assert.equal(go('eval', 'document.documentElement.scrollWidth <= innerWidth'), 'true');
  go('screenshot', path.join(output, `${name}.png`));
}

try {
  fs.writeFileSync(path.join(home, 'suggestions'), '');
  await withCue(home, async origin => {
    // Synchronous browser steps can outlast the helper's keep-alive timeout.
    const read = async () => (await fetch(`${origin}/api/cue`, { headers: { Connection: 'close' } })).json();
    const check = await fetch(`${origin}/api/cue/catch-up`, { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify({ now: true }) });
    assert.equal(check.status, 200);
    assert.deepEqual((await read()).assistance, { evidence: true, priority: true });
    // Simulate only the Home history read; no discussion or model turn to seed it.
    const words = 'Atlas  FIRST';
    const history = path.join(home, 'history.js');
    fs.writeFileSync(history, `(() => {
      const original = window.fetch;
      window.fetch = (url, init) => {
        if (new URL(url, location.href).href === location.origin + '/api/cue/discussion' && init?.method === 'GET') {
          return Promise.resolve(Response.json([{ role: 'user', text: ${JSON.stringify(words)}, at: Date.now() }]));
        }
        return original(url, init);
      };
    })()`);
    go('--init-script', history, 'open', origin);
    go('set', 'viewport', '1180', '870', '2');
    go('wait', '.finished');
    go('focus', '.finished');
    go('press', 'Enter');
    go('wait', '.proof > button');
    capture('original');
    button('Arrange by Relevance');
    go('wait', '--fn', `document.querySelector('.proof article:first-of-type')?.textContent.includes('Source block 2')`);
    assert.match(go('get', 'text', '.proof article:first-of-type'), /Source block 2.*Which comments/s);
    capture('arranged');
    go('fill', '.cue textarea.cin', 'focus block 1');
    go('press', 'Enter');
    go('wait', '.proof article[data-screen="focus"]');
    assert.match(go('get', 'text', '.proof article[data-screen="focus"]'), /Source block 1.*38 public/s);
    capture('focused');
    button('Original Order');
    assert.match(go('get', 'text', '.proof article:first-of-type'), /38 public/);
    go('click', 'aside .sh-x');
    const values = () => JSON.parse(go('eval', `[...document.querySelectorAll('.matters input[maxlength]')].map(x => x.value)`));
    go('wait', '.discussion .words', '--timeout', '8000');
    go('eval', `document.querySelector('.discussion button').scrollIntoView({ block: 'center' })`);
    assert.equal(go('get', 'text', '.discussion .words'), words);
    capture('home');
    go('fill', '#cue-home', 'What is waiting on me?');
    go('press', 'Enter');
    go('wait', '.waiting-results');
    button('Use as Priority Draft');
    go('wait', '.matters input[maxlength]:focus');
    assert.equal(go('get', 'count', '.waiting-results'), '0');
    assert.deepEqual(values(), [words]);
    capture('prefill');
    button('Review Priority');
    go('wait', '--text', 'Save Priority');
    assert.equal(go('get', 'text', '.matters ol'), 'Atlas (atlas)');
    assert.deepEqual((await read()).record.priorities, []);
    capture('local-review');
    button('Cancel');
    assert.deepEqual(values(), []);
    assert.deepEqual((await read()).record.priorities, []);

    go('click', '.cue-scope summary');
    go('fill', '.cue-scope textarea[aria-describedby]', 'Atlas');
    go('fill', '.cue-scope textarea:not([aria-describedby])', 'Review the comments export.');
    button('Review recipients');
    assert.match(go('get', 'text', '.cue-scope [aria-label="Recipient review"]'), /No verified recipients\. Confirmation unavailable/);
    assert.match(go('get', 'text', '.cue-scope [data-work-id]'), /Comments export.*Atlas.*Owned by you.*Members unknown.*Slack channels unknown/s);
    go('eval', `document.querySelector('.cue-scope').scrollIntoView()`);
    capture('atlas-scope');
    go('click', '.cue-scope summary');
    button('Describe Priority');
    go('fill', '.matters input[maxlength]', 'Put Atlas first');
    for (const narrow of [true, false]) {
      go('set', 'viewport', narrow ? '390' : '1180', '844', '2');
      button('Suggest Order with Model');
      go('wait', '--text', 'Save Priority');
      assert.deepEqual(values(), ['Put Atlas first', 'Atlas first']);
      assert.deepEqual((await read()).record.priorities, []);
      capture(narrow ? 'narrow' : 'proposal');
      if (narrow) {
        button('Discard Proposal');
        assert.deepEqual(values(), ['Put Atlas first']);
      }
    }
    button('Save Priority');
    go('wait', '--text', 'Retire');
    assert.deepEqual((await read()).record.priorities.map(p => p.projects), [['atlas']]);
    capture('saved');
    assert(!fs.existsSync(path.join(home, 'worker.jsonl')));
  });
  console.log(`PASS: source order, exact Home prefill, local discard, Atlas scope and explicit model proposal save. Screenshots: ${output}`);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
  go('close');
}
