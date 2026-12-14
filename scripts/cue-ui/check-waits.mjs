// Standalone, not run.sh. Use the corresponding build for each client:
// pnpm build && node scripts/cue-ui/check-waits.mjs
// node scripts/build.mjs --read-only && node scripts/cue-ui/check-waits.mjs --read-only
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withCue } from './fixture.mjs';

const session = `wait-${randomUUID().slice(0, 12)}`;
const go = (...args) => execFileSync('agent-browser', ['--session', session, ...args], {
  encoding: 'utf8', timeout: 20000, env: { ...process.env, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1' },
}).trim();
const text = selector => go('get', 'text', selector);
const wait = selector => go('wait', selector, '--timeout', '10000');
const question = 'Which comments should I export?';
const answer = 'Export public comments only.';

function narrow(selector) {
  go('set', 'viewport', '390', '844', '2');
  go('eval', 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  assert.equal(go('eval', `[document.documentElement, document.querySelector('${selector}')]
    .every(el => el.scrollWidth <= el.clientWidth)`), 'true', `overflow in ${selector}`);
}

async function rehearse(name, files, exercise, expectedWrites = [], afterRestart) {
  const parent = path.resolve('.amp/in/orb-backup');
  fs.mkdirSync(parent, { recursive: true });
  const home = fs.mkdtempSync(path.join(parent, 'cue-wait-'));
  try {
    for (const [file, value] of Object.entries(files)) fs.writeFileSync(path.join(home, file), value);
    for (const visit of [exercise, afterRestart].filter(Boolean)) await withCue(home, origin => {
      go('open', origin);
      go('set', 'viewport', '1280', '720', '2');
      if (files.linked !== undefined) go('set', 'viewport', '1060', '736', '2');
      try { visit(); }
      catch (error) {
        console.error(go('snapshot'));
        throw error;
      }
    }, files.inspection !== undefined);
    const log = path.join(home, 'worker.jsonl');
    const writes = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => {
      const { thread, content } = JSON.parse(line);
      return [thread, content[0].text];
    }) : [];
    assert.deepEqual(writes, expectedWrites);
    assert(!fs.existsSync(path.join(home, 'puck.log')));
    console.log(`PASS: ${name}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function normal() {
  await rehearse('scope review keeps multiple links without offering a send', { linked: '', space: '',
    'sidebar.json': JSON.stringify({ parentThreadID: 'T-project', joinedSpaceThreadID: 'T-space', parentSetByUser: true, sharedUserIDs: ['user_other'] }) }, () => {
    wait('.deck .play');
    go('click', '.deck .play');
    wait('.cue-scope summary');
    assert.match(text('body'), /No project listed/);
    go('click', '.cue-scope summary');
    go('fill', '.cue-scope label:first-child textarea', 'Comments export');
    go('fill', '.cue-scope label:last-child textarea', 'Wait for review.');
    go('click', '.cue-scope button');
    wait('.cue-scope section');
    const review = text('.cue-scope');
    for (const label of ['Manually linked', 'Sharing detected', 'T-project', 'T-outside-list', 'Outside this view', 'No verified recipients']) assert(review.includes(label));
    assert.match(review, /2 matched.*0 archived or unavailable · 2 with unknown reachability/s);
    go('fill', '.cue-scope label:first-child textarea', 'T-comments');
    assert.match(text('.cue-scope section'), /Review again/);
    go('click', '.cue-scope button');
    assert.match(text('.cue-scope'), /1 matched · 1 outside scope.*No verified recipients/s);
    assert.equal(go('eval', `document.querySelectorAll('.cue-scope [data-work-id]').length`), '1');
    assert.match(text('.cue-scope [aria-label="Linked work outside selection"]'),
      /Comments export.*T-space.*Space.*Reachability unknown.*Effective visibility unverified.*Responsibility unknown.*Members unknown.*Slack channels unknown/s);
    assert.equal(go('eval', `document.querySelectorAll('.cue-scope button').length`), '1');
    const output = path.resolve('.amp/in/artifacts', session);
    fs.mkdirSync(output, { recursive: true });
    go('set', 'viewport', '1060', '1140', '2');
    go('eval', `document.querySelector('.cue-scope').scrollIntoView({block:'start', behavior:'instant'})`);
    go('eval', 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    go('screenshot', path.join(output, 'scope.png'));
    console.log(output);
    narrow('.cue-scope');
  });
  await rehearse('linked wait opens Work without assigning an ask', { linked: '' }, () => {
    wait('.waits button');
    assert(text('.waits').includes(question));
    assert.doesNotMatch(text('body'), /You're all set/);
    assert.equal(go('eval', 'document.querySelectorAll("[data-ask]").length'), '0');
    narrow('.waits');
    go('fill', '#cue-home', 'What is waiting on me?');
    go('press', 'Enter');
    wait('.waiting-results .waits button');
    assert.match(text('.waiting-results'), /No open decisions in Cue.*couldn’t confirm who should answer.*Which comments should I export\?/s);
    assert.equal(go('get', 'count', '.waiting-results .orow'), '0');
    go('eval', `Promise.all(document.querySelector('.side.over').getAnimations().map(a => a.finished)).then(() => true)`);
    go('screenshot', path.resolve('.amp/in/artifacts', `${session}-unassigned.png`));
    go('click', '.waiting-results .waits button');
    wait('.transcript');
    assert.match(go('get', 'url'), /T-comments/);
    assert(text('.transcript').includes(question));
  });

  // Missing attribution alone no longer implies uncertainty: an exact claimed ID and words are enough.
  for (const altered of [true, false]) {
    const files = { 'missing-sender': '', 'trigger.json': '{}',
      'answer.json': JSON.stringify(altered ? { text: 'Different instruction.' } : {}) };
    const status = altered ? 'Uncertain' : 'Received';
    await rehearse(`one answer, ${status} after reload`, files, () => {
      wait('[data-ask]');
      go('focus', '[data-ask]');
      go('press', 'Enter');
      wait('#cue-draft');
      go('fill', '#cue-draft', answer);
      wait('.send-work:enabled');
      go('focus', '.send-work');
      go('press', 'Enter');
      const row = `[data-leg][data-state=${altered ? 'unconfirmed' : 'received'}]`;
      wait(row);
      assert(text(row).includes(answer));
      go('find', 'role', 'button', 'click', '--name', '‹ Home', '--exact');
      wait('.last-reply');
      go('reload');
      wait('.last-reply');
      assert(text('.last-reply').includes(`Comments export · ${status}`));
      go('focus', '.last-reply');
      go('press', 'Enter');
      wait(row);
      assert(text(row).includes(status));
      assert.equal(go('eval', 'document.querySelector(".send-work") === null'), 'true');
      if (altered) assert.match(text(row), /Check the thread before sending again/);
      else assert.doesNotMatch(text(row), /Uncertain|couldn’t verify/);
      narrow(row);
    }, [['T-comments', answer]], altered ? () => {
      wait('.last-reply');
      go('wait', '--text', 'This message may still arrive', '--timeout', '12000');
      assert.match(text('.last-reply'), /Uncertain · Queued.*Check the thread before sending again/s);
      go('focus', '.last-reply');
      go('press', 'Enter');
      const row = '[data-leg][data-state=unconfirmed]';
      wait(row);
      assert.match(text(row), /This message may still arrive\. Check the thread before sending again/);
      narrow(row);
      go('eval', `document.querySelector('[data-leg]').scrollIntoView({block:'center', behavior:'instant'})`);
      go('screenshot', path.resolve('.amp/in/artifacts', session, 'queued.png'));
    } : undefined);
  }
}

async function inspection() {
  for (const [state, expected] of [['waiting', question], ['empty', 'No current waiting flags'], ['signed out', 'couldn’t verify']]) {
    const files = { linked: '', inspection: '' };
    if (state !== 'signed out') files.login = '';
    if (state === 'empty') files['sidebar.json'] = JSON.stringify({ statusMessage: null });
    await rehearse(`read-only: ${state}`, files, () => {
      go('wait', '--text', expected, '--timeout', '7000');
      assert.equal(text('body').includes(question), state === 'waiting');
      assert.doesNotMatch(text('body'), /Personal \//);
      assert.equal(go('eval', 'document.querySelectorAll("button,input,textarea,a").length'), '0');
      narrow('main');
    });
  }
}

try {
  if (process.argv.includes('--thread')) {
    await rehearse('one pinned report, no current status or actions', { inspection: '', login: '', pinned: 'bundle',
      'trigger.json': JSON.stringify({ fromExecutorThreadID: 'T-parent' }) }, () => {
      wait('.report');
      assert.equal(text('.report'), `38 public comments and 12 private comments.\n\n${question}`);
      assert.match(text('main'), /Current waiting status unknown.*relayed/s);
      assert.match(text('main'), /Source message: M-counts/);
      assert.doesNotMatch(text('main'), /Waiting for input|No current waiting flags/);
      assert.equal(go('eval', 'document.querySelectorAll("button,input,textarea,a").length'), '0');
      const output = path.resolve('.amp/in/artifacts', session);
      fs.mkdirSync(output, { recursive: true });
      go('screenshot', path.join(output, 'report.png'));
      narrow('main');
      go('screenshot', path.join(output, 'narrow.png'));
      console.log(output);
    });
  } else if (process.argv.includes('--read-only')) await inspection();
  else await normal();
} finally {
  go('close');
}
