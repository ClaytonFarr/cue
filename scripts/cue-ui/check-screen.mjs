// Standalone: node scripts/cue-ui/check-screen.mjs against the normal built UI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withCue } from './fixture.mjs';

const session = `cue-screen-${process.pid}`;
const go = (...args) => execFileSync('agent-browser', ['--session', session, ...args], {
  encoding: 'utf8', timeout: 20000, env: { ...process.env, AGENT_BROWSER_ALLOWED_DOMAINS: '127.0.0.1' },
}).trim();
const ev = code => go('eval', `(${code})`);
const wait = code => go('wait', '--fn', code, '--timeout', '8000');
const button = name => go('find', 'role', 'button', 'click', '--name', name, '--exact');
const draft = '#cue-draft';
const stage = '.talk-draft textarea';
const highlight = 'highlight "12 private comments"';
const shot = name => {
  const file = path.resolve(`.amp/in/artifacts/${session}-${name}.png`);
  assert.equal(ev('devicePixelRatio'), '2');
  ev('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
  go('screenshot', file);
  assert(fs.statSync(file).size > 0);
  console.log(file);
};

// Keep the recorder, composer, coordinator binding and screen API real. Replace
// only media input, local speech endpoints and the WebRTC transport boundary.
function syntheticVoice() {
  const assets = 'dist/ui/assets';
  const client = fs.readdirSync(assets).find(file => /^index\.module-.*\.js$/.test(file) &&
    fs.readFileSync(path.join(assets, file), 'utf8').includes('PipecatClient'));
  assert(client, 'Missing built Pipecat client');
  ev(`(async () => {
    const { PipecatClient } = await import('/assets/${client}');
    const original = window.fetch;
    window.fetch = async (url, init) => {
      const route = new URL(url, location.href).pathname;
      if (window.holdScreen && route.endsWith('/cue/screen')) {
        const result = await original(url, init);
        await new Promise(done => window.releaseScreen = done);
        return result;
      }
      if (!route.startsWith('/api/voice/')) return original(url, init);
      if (route.endsWith('/transcribe')) return Response.json({ text: ${JSON.stringify(highlight)} });
      return Response.json({ state: 'ready' });
    };
    navigator.mediaDevices.enumerateDevices = async () => [];
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const stream = audio.createMediaStreamDestination();
      const tone = audio.createOscillator();
      tone.connect(stream);
      tone.start();
      return stream.stream;
    };
    let revision = 0; // The first cue-focus arrives only when selection changes.
    Object.assign(PipecatClient.prototype, {
      initDevices: async () => {}, disconnect: async () => {},
      enableMic() {}, tracks: () => ({}),
      sendClientMessage(type, data) {
        if (type === 'cue-focus') revision = data.revision;
        if (type === 'cue-speak') {
          window.offers.push([data.text, document.querySelector('article[data-screen] mark')?.textContent]);
          this._options.callbacks.onServerMessage({ type: 'cue-playback', epoch: data.epoch, revision, accepted: true });
        }
      },
      async connect() {
        window.offers = [];
        window.grant = epoch => {
          for (const type of ['cue-state', 'cue-quiet'])
            this._options.callbacks.onServerMessage({ type, state: 'listening', epoch, revision });
        };
        window.speakCommand = text => {
          for (const type of ['cue-start', 'cue-transcript'])
            this._options.callbacks.onServerMessage({ type, turn: 1, revision, text });
        };
      },
    });
  })()`);
}

function run(command, field = draft) {
  if (command) go('fill', field, command);
  if (field === stage) button('Run Command · No Send');
  else go('press', 'Enter');
  wait(`document.querySelector('${field}')?.value === ''`);
}

function revealed(scope) {
  go('wait', `${scope} article[data-screen=highlight] mark`);
  assert.equal(go('get', 'count', `${scope} mark`), '1');
  assert.equal(go('get', 'text', `${scope} mark`), '12 private comments');
  assert.equal(ev(`(() => {
    const mark = document.querySelector('${scope} mark');
    const {left, top, width, height} = mark.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2) === mark;
  })()`), 'true', `${scope} words clipped or covered`);
}

function exercise(origin) {
  go('open', origin);
  go('set', 'viewport', '1280', '720', '2');
  go('set', 'media', 'dark', 'reduced-motion');
  assert.equal(ev(`matchMedia('(prefers-reduced-motion: reduce)').matches`), 'true');
  syntheticVoice();
  go('wait', '[data-ask]');
  run('What’s waiting on me?', '#cue-home');
  go('wait', '.waiting-results .orow');
  assert.equal(ev(`document.activeElement.id === 'cue-home'`), 'true');
  assert.match(go('get', 'text', '.waiting-results .orow'), /Comments export.*Which comments should I export\?/s);
  shot('waiting');
  go('keyboard', 'type', 'clear');
  go('press', 'Enter');
  wait(`!document.querySelector('.waiting-results')`);
  go('fill', '#cue-home', 'show me');
  go('press', 'Enter');
  go('wait', draft);
  go('fill', draft, 'What else is waiting on me?');
  go('press', 'Enter');
  go('wait', '.waiting-results');
  assert.equal(go('get', 'count', '.waiting-results .orow'), '0');
  assert.match(go('get', 'text', '.waiting-results'), /No other open decisions/);
  shot('waiting-empty');
  button('Clear Results');
  go('wait', draft);
  assert.equal(ev(`document.activeElement.id === 'cue-draft'`), 'true');
  assert.equal(ev(`fetch('/api/cue').then(r => r.json()).then(s => !!s.record.asks[0].touched)`), 'false');
  assert.equal(go('get', 'count', '.side'), '0');
  run(highlight);
  revealed('.report');
  assert.equal(ev(`document.activeElement.id === 'cue-draft'`), 'true');
  assert.equal(ev(`(() => {
    const pane = document.querySelector('.report');
    return pane.scrollTop + pane.querySelector('mark').getBoundingClientRect().top > pane.getBoundingClientRect().bottom;
  })()`), 'true', 'target must start below the fold');
  shot('typed');
  run('focus block 3');
  assert.equal(go('get', 'count', '.report article.dim'), '3');
  run('clear');
  assert.equal(go('get', 'count', '.side'), '0');
  // The overview switches to Home's composer until Clear restores the ask.
  go('fill', draft, "open What's in Play");
  go('press', 'Enter');
  go('wait', '.side.over');
  go('fill', '#cue-home', 'clear');
  go('press', 'Enter');
  go('wait', draft);
  assert.equal(go('get', 'count', '.side'), '0');

  go('click', '.deck .play');
  go('wait', '.side.over');
  go('fill', '#cue-home', 'show me');
  go('press', 'Enter');
  go('wait', draft);
  assert.equal(go('get', 'count', '.side'), '0');
  go('fill', draft, 'clear');
  go('press', 'Enter');
  go('wait', '.side.over');
  go('click', '.side .sh-x');
  button('Details');
  button('View Report');
  go('wait', '.report article');
  wait(`!document.querySelector('.thing .later')?.disabled`);
  run('show me');
  go('wait', '.report article');
  run('open details');
  go('wait', '.side .asked');
  run('clear');
  go('wait', '.report article');
  ev(`document.querySelector('.report').scrollTop = 80`);
  run('scroll to block 3');
  assert.equal(ev(`document.querySelector('.report').scrollTop > 80`), 'true');
  run('clear');
  assert.equal(ev(`document.querySelector('.report').scrollTop`), '80');
  assert.equal(go('get', 'count', '.report [data-screen]'), '0');
  go('click', '.side .sh-x');

  ev('window.holdScreen = true');
  go('fill', draft, "open What's in Play");
  go('press', 'Enter');
  wait('!!window.releaseScreen');
  button('Dictate');
  go('wait', '.dict-stop');
  ev('window.holdScreen = false, window.releaseScreen()');
  go('wait', '500'); // Give MediaRecorder a nonempty synthetic take.
  assert.equal(go('get', 'count', '.side'), '0', 'delayed navigation must not discard dictation');
  button('Stop dictation');
  wait(`document.querySelector('#cue-draft').value.endsWith(${JSON.stringify(highlight)})`);
  assert.match(go('get', 'value', draft), /^open What's in Play/);
  go('fill', draft, highlight);
  assert.equal(go('get', 'count', '.side'), '0');
  go('click', draft);
  run();
  revealed('.report');
  shot('dictated');
  run('clear');
  assert.equal(go('get', 'count', '.side'), '0');

  go('fill', draft, highlight);
  button('Talk');
  go('wait', stage);
  wait('!!window.speakCommand');
  assert.equal(go('get', 'value', stage), highlight);
  assert.equal(go('get', 'text', '.talk-mode .question'), 'Which comments should I export?');
  assert.equal(go('get', 'count', '.stage article'), '0');
  assert.equal(go('get', 'count', '.stage .chips button'), '4');
  run(null, stage);
  revealed('.stage');
  assert.equal(go('get', 'count', '.stage article'), '1');
  assert.equal(go('get', 'count', '.stage .send-work'), '0');
  shot('stage');
  run('clear', stage);
  assert.equal(go('get', 'count', '.stage article'), '0');
  run('read "12 private comments"', stage);
  revealed('.stage');
  ev('window.grant(1)');
  assert.deepEqual(JSON.parse(ev('window.offers')), [['12 private comments', '12 private comments']]);
  run('clear', stage);
  button('Minimize');
  wait(`!document.querySelector('.talk-mode')`);
  ev(`window.speakCommand(${JSON.stringify(highlight)})`);
  wait(`document.querySelector('#cue-draft')?.value === ${JSON.stringify(highlight)}`);
  wait(`document.querySelector('.fc-puck')?.naturalWidth > 0`);
  assert.equal(go('get', 'count', '.side'), '0');
  go('click', draft);
  run();
  revealed('.report');
  shot('minimized');
  run('read "12 private comments"');
  revealed('.report');
  ev('window.grant(2)');
  assert.deepEqual(JSON.parse(ev('window.offers')), Array(2).fill(['12 private comments', '12 private comments']));
  run('read "public comments" in block 3');
  run('clear');
  ev('window.grant(3)');
  assert.equal(ev('window.offers.length'), '2', 'cleared selection must not speak');
  assert.equal(go('get', 'count', '.side'), '0');
  go('fill', draft, 'Why exclude private comments?');
  button('Cue · No Tools');
  revealed('.report');
  wait(`!document.querySelector('#cue-draft').value`);
  assert.deepEqual(JSON.parse(ev('window.offers.at(-1)')), ['The “12 private comments” are not for public distribution.', '12 private comments']);
  run('clear');
  button('End');

  const duplicate = 'highlight "public comments"';
  go('fill', draft, duplicate);
  go('press', 'Enter');
  go('wait', '--text', 'unavailable or ambiguous');
  assert.equal(go('get', 'value', draft), duplicate);
  assert.equal(go('get', 'count', '.side'), '0');
  shot('duplicate');
  run('highlight "public comments" in block 3');
  assert.equal(go('get', 'text', '.report article[data-screen=highlight] mark'), 'public comments');
  assert.match(go('get', 'text', '.report article[data-screen=highlight]'), /12 private comments/);
  shot('corrected');
  return go('get', 'text', 'body');
}

fs.mkdirSync('.amp/in/artifacts', { recursive: true });
fs.mkdirSync('.amp/in/orb-backup', { recursive: true });
const home = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/screen-'));
try {
  fs.writeFileSync(path.join(home, 'screen'), '');
  fs.writeFileSync(path.join(home, 'direct'), '');
  let corrected;
  await withCue(home, origin => {
    try { corrected = exercise(origin); }
    catch (error) { console.error(go('snapshot').slice(-1800)); throw error; }
    finally { go('close'); }
  });
  const decision = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/decision-'));
  try {
    fs.writeFileSync(path.join(decision, 'direct'), '');
    const log = path.join(decision, 'worker.jsonl');
    const words = 'Export only the 38 public comments. Do not send the file.';
    function reopenDecision() {
      go('reload');
      go('wait', '[data-ask], #cue-draft');
      if (go('get', 'count', draft) === '0') {
        go('focus', '[data-ask]');
        go('press', 'Enter');
      }
      go('wait', draft);
    }
    await withCue(decision, origin => {
      try {
        go('open', origin);
        go('set', 'viewport', '1280', '720', '2');
        go('set', 'media', 'light', 'reduced-motion');
        go('wait', '.finished[data-thread]');
        go('fill', '#cue-home', 'show me');
        go('press', 'Enter');
        go('wait', draft);
        go('fill', draft, 'Draft a private export check.');
        button('Cue · No Tools');
        go('wait', '--text', 'Use as Reply Draft');
        go('fill', draft, 'My unfinished reply');
        assert.equal(go('get', 'count', '.reply-draft:disabled'), '2');
        go('fill', draft, '');
        go('wait', '.reply-draft:enabled');
        ev(`document.querySelector('.reply-draft:last-of-type').scrollIntoView({block:'center', behavior:'instant'})`);
        button('Use as Reply Draft');
        go('wait', `${draft}:focus`);
        assert.equal(go('get', 'value', draft), 'Check the export for private comments. Report the count without publishing.');
        go('fill', draft, words);
        assert.equal(go('get', 'text', '.send-work'), 'Review Answer');
        shot('draft');
        go('click', '.send-work');
        go('wait', '.handoff .quiet:focus');
        assert.equal(go('get', 'text', '.handoff .ho-you'), words);
        button('Don’t Send');
        reopenDecision();
        go('wait', '.reply-draft');
        assert.equal(go('get', 'value', draft), words);
        syntheticVoice();
        button('Talk');
        go('wait', '.talk-history summary');
        go('click', '.talk-history summary');
        assert.match(go('get', 'text', '.talk-history'), /Draft a private export check.*Check the export/s);
        assert.equal(go('get', 'text', '.talk-draft .send-work'), 'Review Answer');
        go('fill', stage, words.replace('. Do', '.\nDo'));
        for (const size of [['1280', '720'], ['390', '844']]) {
          go('set', 'viewport', ...size, '2');
          shot(`talk-history-${size[0]}`);
          assert.equal(ev(`(() => {
            const buttons = [...document.querySelectorAll('.talk-mode footer button')];
            return buttons.length === 3 && buttons.every(button => {
              const r = button.getBoundingClientRect();
              return r.top >= 0 && r.bottom <= innerHeight && button.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
            });
          })()`), 'true', 'Mute, End and Minimize must remain accessible');
        }
        go('fill', stage, words);
        go('click', '.talk-draft .send-work');
        wait(`!document.querySelector('.talk-mode')`);
        go('wait', '.handoff .quiet:focus');
        go('set', 'viewport', '390', '844', '2');
        shot('confirm');
        assert(!fs.existsSync(log));
        reopenDecision();
        go('wait', '.handoff .primary');
        assert.equal(go('get', 'text', '.handoff .ho-you'), words);
        assert(!fs.existsSync(log));
        go('click', '.handoff .primary');
        go('wait', '.discussion [data-state=received]');
        assert.match(go('get', 'text', '.discussion'), /Draft a private export check.*Check the export.*Export only the 38 public comments.*Received/s);
        shot('receipt');
        const submission = JSON.parse(fs.readFileSync(log, 'utf8'));
        assert.equal(submission.thread, 'T-comments');
        assert.equal(submission.content[0].text, words);
        go('focus', '.home-link');
        go('press', 'Enter');
        go('wait', '#cue-home');
        ev(`(() => {
          const fetch = window.fetch;
          window.fetch = async (...args) => {
            const response = await fetch(...args);
            if (response.url.includes('/cue/discussion?ask=')) await new Promise(done => window.releaseHistory = done);
            return response;
          };
        })()`);
        go('fill', '#cue-home', 'Did my answer arrive?');
        go('press', 'Enter');
        wait(`!!window.releaseHistory && document.activeElement.matches('[data-leg]')`);
        ev('window.releaseHistory()');
        go('wait', '.discussion .md');
        shot('recall');
        assert.equal(ev(`(() => {
          const row = document.activeElement;
          const r = row.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x+r.width/2, r.y+r.height/2);
          return row.matches('[data-leg]') && row.contains(hit) || [row.tagName, row.className, r.y, hit?.className];
        })()`), 'true', 'Late discussion must not displace the recalled receipt');
      } catch (error) { console.error(go('snapshot').slice(-2200)); throw error; }
      finally { go('close'); }
    });
    await withCue(decision, origin => {
      try {
        go('open', origin);
        go('set', 'viewport', '1280', '720', '2');
        go('wait', '--text', 'Should I send the file?');
        go('wait', '--text', 'Exported 38 public comments.');
        shot('result');
        assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1);
      } catch (error) { console.error(go('snapshot').slice(-2200)); throw error; }
      finally { go('close'); }
    });
  } finally { fs.rmSync(decision, { recursive: true, force: true }); }
  const paired = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/waiting-deck-'));
  try {
    const projects = { 'T-comments': 'Atlas', 'T-review': 'Meridian' };
    fs.writeFileSync(path.join(paired, 'paired.json'), JSON.stringify({ ids: Object.keys(projects), attributed: 'T-comments', projects }));
    await withCue(paired, origin => {
      try {
        go('open', origin);
        go('set', 'viewport', '390', '844', '2');
        wait(`document.querySelectorAll('.home-scroll [data-ask]').length === 2`);
        run('Show Atlas asks', '#cue-home');
        go('wait', '.home-scroll.filtered');
        run('What is waiting on me?', '#cue-home');
        go('wait', '.waiting-results .orow');
        assert.equal(go('get', 'count', '.waiting-results .orow'), '2');
        const result = go('get', 'text', '.waiting-results');
        assert.match(result, /Home and Next still use Atlas only/);
        for (const name of Object.values(projects)) assert(result.includes(name), result);
        assert.equal(ev(`document.querySelector('.overview').scrollWidth <= document.querySelector('.overview').clientWidth`), 'true');
        shot('projects');
        button('Clear Results');
        assert.equal(go('get', 'count', '.home-scroll.filtered [data-ask]'), '1');
        run('What is waiting on me?', '#cue-home');
        go('click', '.waiting-results .orow:first-of-type');
        go('wait', draft);
        const selectedProject = go('get', 'text', '.thing .proj');
        go('fill', draft, 'What else is waiting?');
        go('press', 'Enter');
        go('wait', '.waiting-results .orow');
        assert.equal(go('get', 'count', '.waiting-results .orow'), '1');
        assert(!go('get', 'text', '.waiting-results .orow').includes(selectedProject));
      } catch (error) { console.error(go('snapshot').slice(0, 2000)); throw error; }
      finally { go('close'); }
    });
    assert(!fs.existsSync(path.join(paired, 'worker.jsonl')) && !fs.existsSync(path.join(paired, 'puck.log')));
  } finally { fs.rmSync(paired, { recursive: true }); }
  const dialogHome = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/spoken-dialog-'));
  try {
    fs.writeFileSync(path.join(dialogHome, 'sidebar.json'), JSON.stringify({ meta: { lastKnownAgentState: { state: 'running_tools' } } }));
    const request = { requestId: 'r1', status: 'pending', method: 'ui.select', params: { options: {
      title: 'Export now?', message: 'Include public comments only?', requireHuman: true, options: ['Export CSV', 'Wait'], allowOther: true,
    } } };
    fs.writeFileSync(path.join(dialogHome, 'dialog.json'), JSON.stringify([{ method: 'plugin_message', params: {
      message: { event: 'plugin.ui.request_added', data: { request } },
    } }]));
    await withCue(dialogHome, async origin => {
      try {
        const catchUp = await fetch(origin + '/api/cue/catch-up', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(catchUp.status, 200);
        go('open', origin);
        go('set', 'viewport', '1280', '800', '2');
        go('set', 'media', 'dark', 'reduced-motion');
        syntheticVoice();
        go('click', '[data-ask]');
        go('wait', '.dialog-evidence');
        assert.match(go('get', 'text', '.dialog-evidence'), /Choices: “Export CSV”, “Wait”[^]*Before the dialog: The export has 38 public comments/);
        assert.equal(go('get', 'attr', draft, 'placeholder'), 'Discuss with Cue');
        shot('question');
        button('Talk');
        wait('!!window.grant');
        ev('window.grant(1)');
        assert.equal(JSON.parse(ev('window.offers'))[0][0], 'Comments export. Export now? Include public comments only? Choices: “Export CSV”, “Wait” You can also write another answer. Answer in the original chat.');
        assert.equal(go('get', 'count', '.talk-mode .send-work'), '0');
        button('End');
        ev(`window.WebSocket = class extends WebSocket {
          constructor(url, ...args) {
            super(url, ...args);
            if (new URL(url).searchParams.has('thread')) this.addEventListener('message', event => {
              const frame = JSON.parse(event.data);
              if (frame.type !== 'events' || frame.partial || window.historyFrame) return;
              window.historyFrame = frame;
              window.receive = data => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
            });
          }
        }`);
        button('Answer in Original Chat');
        go('wait', '.chat .dialog.requested');
        assert.match(go('get', 'text', '.chat .dialog.requested'), /Opened from Cue[^]*Export now\?/);
        assert.doesNotMatch(go('get', 'url'), /r1|Export|dialog/);
        shot('original');
        ev(`window.receive({ type: 'reset' })`);
        wait(`document.body.innerText.includes('Checking the original question')`);
        assert.equal(go('get', 'count', '.chat .dialog'), '0', 'cached controls while waiting for history');
        ev(`window.receive(JSON.parse(JSON.stringify(window.historyFrame).replaceAll('Export CSV', 'Export PDF')))`);
        wait(`document.body.innerText.includes('The question you opened changed or closed.')`);
        assert.match(go('get', 'text', '.chat .dialog'), /Export PDF/);
        assert.equal(go('get', 'count', '.chat .dialog.requested'), '0');
        shot('changed');
        go('back');
        go('wait', '.dialog-evidence');
        // The question disappears on the refresh that precedes Talk. The
        // old chat is cached, but even review without a match needs history.
        ev(`(() => {
          const fetch = window.fetch;
          window.fetch = async (...args) => {
            const response = await fetch(...args);
            if (new URL(args[0], location.href).pathname !== '/api/cue' || args[1]?.method === 'POST') return response;
            return Response.json({ ...await response.json(), dialogs: [] }, { headers: response.headers });
          };
        })()`);
        button('Talk');
        go('wait', '--text', 'Check the current question in the original chat.');
        assert.equal(go('get', 'count', '.talk-mode'), '0');
        ev(`window.WebSocket = class extends WebSocket {
          constructor(url, ...args) {
            super(url, ...args);
            if (new URL(url).searchParams.has('thread')) this.addEventListener('message', event => {
              if (JSON.parse(event.data).type !== 'events') return;
              event.stopImmediatePropagation();
              window.resumeChat = () => this.onmessage(event);
            });
          }
        }`);
        button('Check Original Chat');
        wait('!!window.resumeChat');
        assert.equal(go('get', 'count', '.chat .dialog'), '0');
        ev('window.resumeChat()');
        go('wait', '--text', 'Cue could not match the saved version.');
        assert.equal(go('get', 'count', '.chat .dialog.requested'), '0');
        assert.match(go('get', 'text', '.chat .dialog'), /Export CSV/);
        shot('unmatched');
        assert(!fs.existsSync(path.join(dialogHome, 'dialog-replies')));
      } catch (error) { console.error(go('snapshot').slice(-1500)); throw error; }
      finally { go('close'); }
    });
    for (const file of ['worker.jsonl', 'puck.log']) assert(!fs.existsSync(path.join(dialogHome, file)), file);
  } finally { fs.rmSync(dialogHome, { recursive: true, force: true }); }
  for (const file of ['worker.jsonl', 'puck.log']) assert(!fs.existsSync(path.join(home, file)), file);
  console.log('PASS screen-only sessions made no submissions; reviewed reply reached the fixture once across restart');
  assert.doesNotMatch(corrected, /unavailable or ambiguous/, 'Successful correction left a stale rejection');
  console.log('PASS screen commands, synthetic dictation and Talk');
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
