// External proxy probe for fixtures or the credential-free real-helper check.
// Pipe agent-browser cookies --json to stdin; never save or print session values.
import assert from 'node:assert/strict';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { WebSocket } from 'ws';

const origin = new URL(process.env.PREVIEW_URL);
const address = process.env.PREVIEW_PROXY_IP;
const helper = process.env.PREVIEW_HELPER_CHECK === '1';
assert.equal(origin.protocol, 'https:');
assert.match(process.env.PREVIEW_OWNER_ID ?? '', /^user_[A-Za-z0-9]+$/);
assert(isIPv4(address ?? ''), 'An IPv4 proxy address is required');
// Confirm this address through public DNS separately. Reject internal ranges so
// an accidental local lookup cannot use the owning orb's portal bypass.
const [a, b] = address.split('.').map(Number);
assert(!(a === 0 || a === 10 || a === 127 || a >= 224 ||
  (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) ||
  (a === 169 && b === 254) || (a === 192 && b === 168)), 'Use the public proxy address');
let input = '';
for await (const chunk of process.stdin) input += chunk;
let cookies;
try {
  cookies = JSON.parse(input).data.cookies;
  assert(Array.isArray(cookies) && cookies.every(c =>
    c && ['domain', 'name', 'value'].every(k => typeof c[k] === 'string')));
} catch {
  // JSON parser errors can contain fragments of session values.
  throw new Error('Invalid browser cookie input; details withheld');
}
input = '';
const cookie = cookies.filter(c => {
  const domain = c.domain.replace(/^\./, '');
  return origin.hostname === domain || origin.hostname.endsWith('.' + domain);
}).map(c => `${c.name}=${c.value}`).join('; ');
assert(cookie, 'A signed-in portal session is required');
const lookup = (_host, options, callback) => options?.all
  ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4);
const ownerHeaders = { Cookie: cookie, Origin: origin.origin };
const forged = { 'X-Amp-User-ID': 'user_forged', 'X-Amp-Authenticated': 'amp-user=no, collaborator=no' };

function httpStatus(headers, pathname = helper ? '/api/health' : '/api/status', method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = https.request(new URL(pathname, origin), { headers, method, lookup, timeout: 10000 }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end();
  });
}
async function socketStatus(path, headers) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, origin);
    url.protocol = 'wss:';
    const hmr = url.pathname === '/__vite_hmr';
    const ws = new WebSocket(url, hmr ? ['vite-hmr'] : [], {
      headers, lookup, handshakeTimeout: 10000, followRedirects: false,
    });
    let settled = false;
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('WebSocket timeout')); }, 12000);
    const finish = result => { settled = true; clearTimeout(timer); resolve(result); };
    // Success requires the expected protocol message, not just an upgrade.
    ws.once('message', data => {
      try {
        const replay = JSON.parse(data);
        if (hmr) assert.equal(replay.type, 'connected');
        else {
          assert.equal(replay.type, 'events');
          assert(Array.isArray(replay.events));
          assert(replay.events.some(e => e.method === 'message_added' && e.params?.message?.messageId === 'M-preview-welcome'));
          assert(replay.events.some(e => e.method === 'agent_state' && e.params?.agentMode === 'preview'));
        }
        finish(101);
      } catch { clearTimeout(timer); reject(new Error('Invalid fixture replay; details withheld')); }
      ws.close();
    });
    ws.once('unexpected-response', (_req, res) => {
      res.resume(); finish(res.statusCode); ws.terminate();
    });
    ws.on('error', error => { if (!settled) { clearTimeout(timer); reject(error); } });
  });
}
let passed = 0;
function check(label, actual, expected) {
  assert.equal(actual, expected, label);
  console.log(`PASS ${label}: ${actual}`);
  passed++;
}
// Run separately with a real non-owner's signed-in portal session after an
// owner run confirms this is the fixture service. Never substitute forged headers.
if (process.env.PREVIEW_EXPECT_DENIED === '1') {
  const spoofOwner = {
    ...ownerHeaders, 'X-Amp-User-ID': process.env.PREVIEW_OWNER_ID,
    'X-Amp-Authenticated': 'amp-user=yes, collaborator=yes',
  };
  check('non-owner HTTP', (await httpStatus(ownerHeaders)).status, 403);
  check('non-owner HTTP with forged owner', (await httpStatus(spoofOwner)).status, 403);
  for (const path of ['/ws?thread=T-preview-welcome', '/__vite_hmr']) {
    check(`non-owner ${path}`, await socketStatus(path, ownerHeaders), 403);
    check(`non-owner ${path} with forged owner`, await socketStatus(path, spoofOwner), 403);
  }
  console.log(`${passed} denial checks passed. Confirm separately whose session was used and whether the proxy allowed thread access.`);
  process.exit(0);
}
const status = await httpStatus(ownerHeaders);
check('owner HTTP', status.status, 200);
let hmrPath = '/__vite_hmr';
if (helper) {
  assert.equal(JSON.parse(status.body).mode, 'dev');
  check('real helper local settings', (await httpStatus(ownerHeaders, '/api/settings')).status, 200);
  check('real helper account routes remain blocked', (await httpStatus(ownerHeaders, '/api/status')).status, 503);
  check('real helper mutations remain blocked', (await httpStatus(ownerHeaders, '/api/settings', 'POST')).status, 503);
  const vite = await httpStatus(ownerHeaders, '/@vite/client');
  const token = /const wsToken = ("[^"]+")/.exec(vite.body);
  assert(token, 'Vite handshake token missing');
  hmrPath += '?token=' + encodeURIComponent(JSON.parse(token[1]));
  check('real helper authenticated HMR', await socketStatus(hmrPath, ownerHeaders), 101);
} else assert.equal(JSON.parse(status.body).fake, true, 'Probe is only authorized for a fake preview');
check('owner HTTP with forged identity overwritten', (await httpStatus({ ...ownerHeaders, ...forged })).status, 200);
const chat = '/ws?thread=T-preview-welcome';
check(helper ? 'real account WS remains blocked' : 'owner WS replay', await socketStatus(chat, ownerHeaders), helper ? 503 : 101);
check('owner WS forged identity overwritten', await socketStatus(chat, { ...ownerHeaders, ...forged }), helper ? 503 : 101);
check('owner WS duplicate identity overwritten', await socketStatus(chat, { ...ownerHeaders, 'X-Amp-User-ID': ['user_forged', 'user_other'] }), helper ? 503 : 101);
for (const path of [chat, hmrPath]) {
  const labelPath = path.split('?')[0];
  for (const [label, headers] of [
    ['missing Origin', { Cookie: cookie }],
    ['null Origin', { ...ownerHeaders, Origin: 'null' }],
    ['foreign Origin', { ...ownerHeaders, Origin: 'https://evil.invalid' }],
  ]) check(`${labelPath} ${label}`, await socketStatus(path, headers), 403);
  check(`${labelPath} signed-out forged identity`, await socketStatus(path, {
    Origin: origin.origin, 'X-Amp-User-ID': process.env.PREVIEW_OWNER_ID,
    'X-Amp-Authenticated': 'amp-user=yes, collaborator=yes',
  }), 401);
}
console.log(`${passed} external checks passed. Owner session and forged headers only; NOT a second signed-in identity.`);
