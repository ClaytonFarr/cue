// Standalone after pnpm build. Observe the normal helper's stream; never stub the response.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withCue } from './fixture.mjs';

const session = `direct-${process.pid}`;
const go = (...args) => execFileSync('agent-browser', ['--session', session, ...args], {
  encoding: 'utf8', timeout: 20000, env: { ...process.env, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1' },
}).trim();
const question = 'Why exclude private comments?';
const answer = 'The “12 private comments” are not for public distribution.';
const parent = path.resolve('.amp/in/orb-backup');
fs.mkdirSync(parent, { recursive: true });
const home = fs.mkdtempSync(path.join(parent, 'direct-'));

function openAsk() {
  go('wait', '#cue-draft, [data-ask]');
  if (go('get', 'count', '#cue-draft') === '0') go('click', '[data-ask]');
  go('wait', '#cue-draft');
}

function checkTranscript() {
  go('wait', '.discussion .md');
  assert.equal(go('get', 'text', '.discussion .words'), question);
  assert.equal(go('get', 'text', '.discussion .md'), answer);
  const attribution = go('get', 'text', '.discussion .detail:last-of-type');
  assert.match(attribution, /^Cue\b/);
  assert.doesNotMatch(attribution, /Puck/);
}

try {
  for (const marker of ['screen', 'direct', 'review-table']) fs.writeFileSync(path.join(home, marker), '');
  await withCue(home, origin => {
    try {
      go('open', origin);
      go('set', 'viewport', '1280', '720', '2');
      go('set', 'media', 'dark', 'reduced-motion');
      openAsk();
      go('eval', `(() => {
        const original = window.fetch;
        window.turns = [];
        window.fetch = async (url, init) => {
          const response = await original(url, init);
          if (init?.method === 'POST' && new URL(url, location.href).pathname === '/api/cue/discussion') {
            const turn = { request: JSON.parse(init.body), type: response.headers.get('content-type') };
            window.turns.push(turn);
            response.clone().text().then(body => turn.body = body);
          }
          return response;
        };
      })()`);
      go('fill', '#cue-draft', question);
      go('find', 'role', 'button', 'click', '--name', 'Cue · No Tools', '--exact');
      go('wait', '--fn', '!!window.turns[0]?.body');
      const turns = JSON.parse(go('eval', 'window.turns'));
      assert.equal(turns.length, 1);
      const [{ request, type, body }] = turns;
      assert.equal(request.provider, 'cue');
      assert(request.ask);
      assert.equal(request.text, question);
      assert.match(type, /^application\/x-ndjson/);
      const events = body.trim().split('\n').map(line => JSON.parse(line));
      const { lines } = events.pop();
      assert.equal(events.length, 2);
      assert.equal(events.map(e => e.text).join(''), answer);
      assert.equal(lines.length, 2);
      assert.equal(lines[1].role, 'agent');
      assert.equal(lines[1].direct, true);
      assert.equal(lines[1].text, answer);
      assert.equal(lines[1].citation.action, 'highlight');
      assert.equal(lines[1].citation.words, '12 private comments');
      checkTranscript();
      go('wait', '.report article[data-screen=highlight] mark');
      assert.equal(go('get', 'count', '.report mark'), '1');
      assert.equal(go('get', 'text', '.report mark'), '12 private comments');
      go('wait', '--fn', `(() => {
        const mark = document.querySelector('.report mark');
        const { left, top, width, height } = mark.getBoundingClientRect();
        return document.elementFromPoint(left + width / 2, top + height / 2) === mark;
      })()`);
      go('reload');
      openAsk();
      checkTranscript();
      const saved = JSON.parse(go('eval', `fetch('/api/cue/discussion?ask=${encodeURIComponent(request.ask)}').then(r => r.json())`));
      assert.equal(saved.length, 2);
      assert.equal(saved[1].direct, true);
      assert.equal(saved[1].text, answer);
      assert.equal(saved[1].citation, undefined);
      go('fill', '#cue-draft', 'What is the private review status?');
      go('find', 'role', 'button', 'click', '--name', 'Cue · No Tools', '--exact');
      const cell = '.report td[data-part="cell-2-2"][data-target] mark';
      go('wait', cell);
      assert.equal(go('get', 'text', cell), 'Withheld');
      assert.equal(go('get', 'count', '.report mark'), '1');
      go('screenshot', path.resolve(`.amp/in/artifacts/${session}-cell.png`));
      go('click', '.side .sh-x');
      go('click', '.home-link');
      go('wait', '.worker');
      go('fill', '#cue-home', 'Draft a private export check.');
      const click = name => go('find', 'role', 'button', 'click', '--name', name, '--exact');
      click('Cue · No Tools');
      go('wait', '--text', 'Use as Worker Draft');
      const calls = () => JSON.parse(go('eval', `performance.getEntriesByType('resource').filter(r => r.name.includes('/cue/worker/')).map(r => new URL(r.name).pathname)`));
      click('Use as Worker Draft');
      go('wait', '.worker textarea:focus');
      const proposal = 'Check the export for private comments. Report the count without publishing.';
      assert.equal(go('get', 'value', '.worker textarea'), proposal);
      assert.equal(go('get', 'value', '.worker select'), '');
      assert.deepEqual(calls(), []);
      go('fill', '.worker textarea', proposal + ' Stop there.');
      go('select', '.worker select', 'new');
      click('Review Message');
      go('wait', '.worker .words');
      assert.equal(go('get', 'text', '.worker .words'), proposal + ' Stop there.');
      go('screenshot', path.resolve(`.amp/in/artifacts/${session}-review.png`));
      click('Edit');
      assert.equal(go('get', 'value', '.worker textarea'), proposal + ' Stop there.');
      assert.deepEqual(calls(), ['/api/cue/worker/review']);
    } catch (error) {
      console.error(go('snapshot').slice(-1800));
      throw error;
    } finally { go('close'); }
  });
  for (const file of ['worker.jsonl', 'puck.log']) assert(!fs.existsSync(path.join(home, file)), file);
  console.log('PASS explicit Cue discussion, streamed answer, revealed quote, durable attribution and no worker or Puck submission');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
