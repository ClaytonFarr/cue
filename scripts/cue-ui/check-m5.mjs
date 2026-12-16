// bash scripts/cue-ui/run.sh m5. Only the fake preview, never follow an external link.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const base = process.env.CUE_UI_BASE;
assert.equal(new URL(base).hostname, '127.0.0.1');
const fixture = fileURLToPath(new URL('m5-fixture.js', import.meta.url));
const ab = (...args) => JSON.parse(execFileSync('agent-browser', ['--session', 'cue-m5', ...args, '--json'], { encoding: 'utf8' })).data;
const ev = body => ab('eval', `(async () => { ${body} })()`).result;
const wait = expr => ab('wait', '--fn', expr, '--timeout', '10000');
const button = name => ab('find', 'role', 'button', 'click', '--name', name, '--exact');
const failures = [];
const capture = name => ab('screenshot', `${process.cwd()}/.amp/in/orb-backup/m5-${name}.png`);
function check(ok, name) {
  console.log(ok ? 'PASS' : 'FAIL', name);
  if (!ok) failures.push(name);
}
try {
  ab('--init-script', fixture, 'open', base);
  ab('set', 'viewport', '1280', '900', '2');
  wait(`document.querySelector('.ask-card[data-ask="ask-pricing"]') && window.m5Writes`);
  button("What's in Play");
  wait(`document.querySelector('.side.over')?.innerText.includes('Palette')`);
  ev(`await Promise.all(document.querySelector('.side.over').getAnimations().map(a => a.finished)); document.querySelector('.work-row a')?.scrollIntoView({block:'center'});`);
  capture('space');
  check(ev(`const rows = [...document.querySelectorAll('.work-row')].filter(r => r.innerText.includes('Palette'));
    return rows.length === 2 && rows.some(r => r.querySelector('a[href="https://ampcode.com/threads/T-m5-space"][target="_blank"][rel~=noreferrer]') && !/waiting for input/i.test(r.innerText))
      && ![...document.querySelectorAll('.overview-row')].some(r => /Coral|Palette/.test(r.innerText));`), 'Space opens itself, without claiming a personal wait');
  button('Close');
  for (const [id, text] of [['wait', 'Dialog waiting'], ['unknown', 'Couldn’t check for a dialog']]) {
    check(ev(`return document.querySelector('.dialog-wait a[href="https://ampcode.com/threads/T-m5-${id}"]')?.parentElement.innerText.includes('${text}')`), text);
  }
  ab('click', '.ask-card[data-ask="ask-pricing"]');
  button('Details');
  button('Open the whole chat');
  wait(`document.querySelector('.work-view .composer textarea') && window.m5Chat?.readyState === 1`);
  ev(`m5Event('snapshot', { requests: ['select','confirm','input'].map(method => ({ requestId: method, status: 'pending', method: 'ui.' + method,
    params: { options: { title: 'Palette ' + method, options: ['Coral','Mint'], allowOther: method === 'select', requireHuman: method === 'confirm' } } })) });`);
  wait(`document.querySelector('.work-view')?.innerText.includes('Palette input')`);
  capture('work');
  check(ev(`const dialogs = [...document.querySelectorAll('.work-view .dialog')];
    return dialogs.length === 3 && dialogs.every(d => !d.querySelector('button,input,textarea') && d.querySelector('a[href="https://ampcode.com/threads/T-preview-client"][target="_blank"][rel~=noreferrer]'));`), 'all three dialogs hand off to the exact worker without native choices');
  ev(`m5Event('request_settled', {requestId:'other', result:'Coral'}); m5Event('request_removed', {requestId:'confirm'});`);
  wait(`!document.querySelector('.work-view').innerText.includes('Palette confirm')`);
  check(ev(`return document.querySelector('.work-view').innerText.includes('Palette select')`), 'wrong request cannot clear the choice');
  ev(`m5Event('request_settled', {requestId:'select', result:'Mint'});
    m5Event('request_settled', {requestId:'input', status:'cancelled', result:'Coral'});
    m5Chat.dispatchEvent(new MessageEvent('message', {data:JSON.stringify({type:'event',event:{method:'message_added',params:{message:{
      messageId:'M-echo',role:'assistant',content:[{type:'text',text:'The option was Coral.'}]}}}})}));`);
  wait(`document.querySelector('.work-view').innerText.includes('The option was Coral.')`);
  wait(`!document.querySelector('.work-view .dialog')`);
  check(ev(`return !document.querySelector('.work-view').innerText.includes('Received') && !m5Writes.length`), 'dismissal and settlement do not send or show Received');
  ab('set', 'viewport', '910', '810', '2');
  button('← Back to Annual Pricing');
  ev(`const original = window.fetch; window.fetch = async (url, init) => ['/cue/route', '/cue/direction'].some(path => String(url).endsWith(path))
    ? Response.json({error:'Dialog check failed',code:'CHECK_DIALOG'}, {status:409}) : original(url, init);`);
  ab('fill', '#cue-draft', 'Coral');
  button('Send');
  wait(`!!document.querySelector('[role=alert] a')`);
  check(ev(`return document.querySelector('[role=alert] a').href === 'https://ampcode.com/threads/T-preview-client' &&
    document.querySelector('#cue-draft').value === 'Coral' && !document.querySelector('[data-direction]')`), 'late refusal keeps the draft and links the exact worker');
  capture('refusal');
  ev(`const original = window.fetch; window.fetch = async (url, init) => {
    const response = await original(url, init);
    if (!String(url).endsWith('/cue/discussion/ask-pricing')) return response;
    const turns = ['Cost', 'Timing', 'Alternatives'].map(text => ({ name: 'Puck', text, reply: 'Compare both options.' }));
    return Response.json({ ...await response.json(), turns });
  }`);
  ab('click', '.nx-under');
  wait(`document.querySelector('.thing.ask .asked b')?.innerText === 'Buyer research'`);
  ab('click', '.nx-under');
  wait(`document.querySelectorAll('[data-discussion]').length === 3`);
  check(ev(`const next = document.querySelector('.nx-under'), box = next.getBoundingClientRect();
    return next.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) &&
      document.querySelector('#cue-draft').value === 'Coral'`), 'Next stays clickable above the draft after three replies');
  ab('click', '.nx-under');
  wait(`document.querySelector('.thing.ask .asked b')?.innerText === 'Buyer research'`);
  capture('next');
  ab('set', 'viewport', '1280', '900', '2');
  check(ev(`return !document.querySelector('[role=alert] a') && !document.querySelector('.thing.ask .asked a')`),
    'switching asks clears the refusal and does not invent a starter');
  ab('fill', '#cue-draft', 'Hold');
  button('Send');
  wait(`document.querySelector('[role=alert] a')?.href.endsWith('/T-preview-studio')`);
  check(ev(`return document.querySelector('#cue-draft').value === 'Hold' && !document.querySelector('[data-direction]')`),
    'identical refusal follows only the second worker');
  capture('switched');
  button('Details');
  wait(`document.querySelector('.asked-links')`);
  check(ev(`return !document.querySelector('.asked-links a') && !/started from/i.test(document.querySelector('.asked-links').parentElement.innerText)`),
    'Details omits an unknown first sender despite a listed navigation parent');
  capture('missing');
  for (const dialog of ['pending', 'unknown']) {
    ab('open', base + '?dialog=' + dialog);
    wait(`document.querySelector('.ask-card[data-ask="ask-pricing"]') && window.m5Writes`);
    ab('click', '.ask-card[data-ask="ask-pricing"]');
    wait(`document.querySelector('.actions [role=status] a')`);
    ab('fill', '#cue-draft', 'Coral');
    ab('press', 'Enter');
    check(ev(`const origin = document.querySelector('.thing.ask .asked');
      const handoff = document.querySelector('.actions [role=status] a');
      return origin.querySelector('b').innerText === 'Reading layout evidence' &&
        origin.querySelector('a').href === 'https://ampcode.com/threads/T-m5-wait' &&
        handoff.href === 'https://ampcode.com/threads/T-preview-client' && handoff.innerText === 'Open in Amp' &&
        handoff.parentElement.innerText.includes('${dialog === 'pending' ? 'Dialog waiting' : 'Couldn’t check for a dialog'}') &&
        !document.querySelector('.actions .answer,.actions .option') &&
        [...document.querySelectorAll('button')].some(b => b.disabled && b.getAttribute('aria-label') === 'Send') &&
        document.querySelector('#cue-draft').value === 'Coral' && !m5Writes.length`),
      dialog + ': show the first sender, keep the draft and hand off only to the worker');
    capture(dialog + '-worker');
  }
  ab('open', base + '?scenario=first');
  wait(`document.querySelector('.stage') && performance.getEntriesByType('resource').some(e => e.name.endsWith('/cue/catch-up') && e.duration > 3500)`);
  check(ev(`return document.querySelector('.stage')?.innerText.includes('Couldn’t check for a dialog') &&
    !/you.re all set|there.s a dialog|dialog waiting/i.test(document.querySelector('.stage').innerText) && !document.querySelector('.ask-card')`), 'unknown alone does not claim a dialog or an all clear');
  capture('unknown');
  assert.deepEqual(failures, []);
} finally {
  ab('close');
}
