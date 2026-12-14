// Standalone after a normal build. Only the disposable helper's upstream is fake.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withCue } from './fixture.mjs';

const parent = path.resolve('.amp/in/orb-backup');
fs.mkdirSync(parent, { recursive: true });
const home = fs.mkdtempSync(path.join(parent, 'cue-dialog-'));
const go = (...args) => execFileSync('agent-browser', ['--session', path.basename(home), ...args], {
  encoding: 'utf8', timeout: 20000, env: { ...process.env, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1' },
}).trim();
const requests = [
  ['confirm', { requireHuman: true }],
  ['select', { requireHuman: true, options: ['Wait', 'Go'] }],
  ['select', { requireHuman: true, options: ['Wait'], allowOther: true }],
  ['input', { requireHuman: true }],
  ['input', {}],
].map(([kind, options], i) => ({ requestId: `r${i}`, method: `ui.${kind}`, status: 'pending', params: { options } }));

try {
  fs.writeFileSync(path.join(home, 'dialog.json'), JSON.stringify([{ method: 'plugin_message', params: {
    message: { event: 'plugin.ui.snapshot', data: { requests } },
  } }]));
  await withCue(home, origin => {
    go('open', `${origin}/?chat=T-comments`);
    go('set', 'viewport', '1280', '900', '2');
    go('wait', '--fn', 'document.querySelectorAll(".chat .dialog").length === 5');
    go('screenshot', path.resolve(`.amp/in/artifacts/dialog-${process.pid}.png`));
    // Count attempts, not just accepted responses: server rejection must not mask a UI regression.
    go('eval', `(() => {
      const original = window.fetch;
      window.attempts = 0;
      window.fetch = (...args) => {
        if (String(args[0]).endsWith('/dialog')) window.attempts++;
        return original(...args);
      };
      document.querySelectorAll('.chat .dialog').forEach((el, i) => el.dataset.test = 'r' + i);
    })()`);
    for (const [i, { requestId }] of requests.entries()) {
      const dialog = `[data-test=${requestId}]`;
      if (i >= 2) go('fill', `${dialog} input`, ['Later', 'Exact text', 'Ordinary'][i - 2]);
      if (i < 4) {
        go('eval', `(() => {
          const el = document.querySelector('${dialog}');
          el.querySelectorAll('button').forEach(b => b.click());
          el.querySelector('form')?.requestSubmit();
        })()`);
        if (i >= 2) go('press', 'Enter');
        assert.equal(go('eval', 'window.attempts'), String(i), requestId);
      }
      if (i === 0) go('click', `${dialog} button:last-child`);
      else if (i === 1) {
        go('focus', `${dialog} button:first-child`);
        go('press', 'Space');
      } else {
        if (i < 4) go('press', 'Tab');
        go('press', 'Enter');
      }
      go('wait', '--fn', `!document.querySelector('${dialog}') && !document.querySelector('.choices[inert]')`);
      assert.equal(go('eval', 'window.attempts'), String(i + 1));
    }
    const log = fs.readFileSync(path.join(home, 'dialog-replies'), 'utf8');
    assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line)),
      [false, 'Wait', 'Later', 'Exact text', 'Ordinary'].map((result, i) => ({ requestId: `r${i}`, result })));
    console.log('PASS: original chat blocks synthetic and implicit human answers, accepts pointer and keyboard activation and ordinary Enter');
  });
} finally {
  try { go('close'); } finally { fs.rmSync(home, { recursive: true, force: true }); }
}
