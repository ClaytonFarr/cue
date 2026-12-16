#!/usr/bin/env node
// Drift check for docs/capability-map.md and docs/amp-routes.md (pnpm check:map; also the end of pnpm smoke).
// Fails on: counts that differ from At a glance (or from the verified counts in intent-and-direction.md), values that are not allowed, Verified cells without
// a date, a build in git and the proof, links to Amp pages only the owner can open, Amp calls in server/ that no row names,
// and a Calls Cue makes table in amp-routes.md that misses a call, lists one the code no longer makes, or gives a route other than SDK, API, CLI or Unpublished.
// Warns when `amp --version` differs from the version in At a glance, and lists `amp --help` commands
// that are new or gone since docs/amp-cli-commands.txt. `--write-cli-commands` saves the current list.
// CUE_MAP and CUE_SERVER override the paths (used to test the check itself).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAP = process.env.CUE_MAP ?? path.join(ROOT, 'docs/capability-map.md');
const SERVER = process.env.CUE_SERVER ?? path.join(ROOT, 'server');
const ROUTES_DOC = process.env.CUE_ROUTES ?? path.join(ROOT, 'docs/amp-routes.md');
const CLI_LIST = path.join(ROOT, 'docs/amp-cli-commands.txt');

const CLIENT = ['Built', 'Planned', 'Idea', 'Ask in chat', 'Open in Amp', 'Not planned', 'Not possible'];
const ROUTES = ['App only', 'SDK', 'CLI', 'API', 'Agent', 'Message', 'Unpublished', 'Own', 'None'];
const GROUP = { SDK: 'SDK, CLI or API', CLI: 'SDK, CLI or API', API: 'SDK, CLI or API', Agent: 'Agent or Message', Message: 'Agent or Message', Unpublished: 'Unpublished', 'App only': 'App only', Own: 'Own', None: 'None' };
const GROUPS = ['SDK, CLI or API', 'Agent or Message', 'Unpublished', 'App only', 'Own', 'None'];
// Routes in amp-routes.md's Calls Cue makes table: the published ones, and Amp's unpublished calls.
const CALL_ROUTES = ['SDK', 'API', 'CLI', 'Unpublished'];
// Amp pages that only their owner can open (threads, artifacts, portals). Public docs cannot point at them.
const PRIVATE_LINK = /(?:https?:\/\/)?(?:ampcode\.com\/(?:threads|artifacts)\/|[\w-]+\.onamp\.dev)/i;
const APP = ['Yes', 'No', '?'];
const CLIENT_ROUTE = new Set(['Built', 'Ask in chat', 'Open in Amp']); // rows whose first route the client uses (bold)
// Transport calls that keep a connection working; no row names them (docs/amp-routes.md).
const TRANSPORT = new Set(['client_reauthorize']);
// Calls whose subcommand or URL is not a literal, read by hand. Key: file and the call's text.
// Change the code and this list together; a new unreadable call fails until a person adds it here.
const READ_BY_HAND = {
  'api.ts authFetch(u.origin + u.pathname': ['url', '/user-content/attachments/'],
  // op is 'archive' or 'unarchive' (server/api.ts, the projects archive route).
  "api.ts cli(['projects', op": ['cli', ['projects', 'archive']],
};

const errors = [];
const warnings = [];
const fail = (m) => errors.push(m);

// ---- Parse the map ----
const md = fs.readFileSync(MAP, 'utf8');
const lines = md.split('\n');
const cells = (l) => {
  // Split a table row on | outside backticks.
  const out = [];
  let cur = '';
  let tick = false;
  for (const ch of l.trim().replace(/^\||\|$/g, '')) {
    if (ch === '`') tick = !tick;
    if (ch === '|' && !tick) (out.push(cur.trim()), (cur = ''));
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
};
const plain = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').trim();

const rows = [];
const areas = [];
let area = null;
let header = null;
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  const h2 = /^## (.+)$/.exec(l);
  if (h2) {
    area = null;
    header = null;
    const next = lines.slice(i + 1).find((x) => x.trim());
    if (next?.startsWith('Last checked:')) areas.push((area = h2[1].trim()));
    continue;
  }
  if (!l.startsWith('|')) {
    header = null;
    continue;
  }
  const c = cells(l);
  if (!header) {
    header = c;
    continue;
  }
  if (/^-+$/.test(c[0].replace(/[: ]/g, '-'))) continue;
  if (header[0] === 'Capability') {
    if (!area) fail(`line ${i + 1}: a capability table outside an area (an area's heading is followed by "Last checked:")`);
    if (header.join('|') !== "Capability|Exposure|Amp's app|Client|Verified|Note") fail(`line ${i + 1}: table columns must be Capability, Exposure, Amp's app, Client, Verified, Note`);
    else if (c.length !== 6) fail(`line ${i + 1}: ${c.length} cells, expected 6`);
    else rows.push({ line: i + 1, area, raw: l, capability: c[0], exposure: c[1], app: c[2], client: c[3], verified: c[4], note: c[5] });
  }
}
if (!rows.length) fail('no capability rows found');

// ---- Values and proof ----
const splitTop = (s) => {
  // Split on ; outside backticks and parentheses.
  const out = [];
  let cur = '';
  let tick = false;
  let depth = 0;
  for (const ch of s) {
    if (ch === '`') tick = !tick;
    if (!tick && ch === '(') depth++;
    if (!tick && ch === ')') depth--;
    if (ch === ';' && !tick && depth === 0) (out.push(cur.trim()), (cur = ''));
    else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
};
const gitHas = (sha) => {
  try {
    // On the checked-out history, not just in the object store: a rebased-away build is missing from other clones.
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
for (const r of rows) {
  const at = `line ${r.line} (${r.capability.slice(0, 40)})`;
  if (!CLIENT.includes(r.client)) fail(`${at}: Client "${r.client}" is not one of ${CLIENT.join(', ')}`);
  if (!/^(Yes|No|\?)( \(D\))?$/.test(r.app)) fail(`${at}: Amp's app "${r.app}" must be Yes, No or ?, with an optional (D)`);
  r.appValue = r.app.split(' ')[0];
  const segs = splitTop(r.exposure);
  if (!segs.length) fail(`${at}: Exposure is empty`);
  // The client's routes come first, in bold (a row can use more than one); the other routes follow.
  let plainSeen = false;
  segs.forEach((s, n) => {
    const bold = s.startsWith('**');
    const word = ROUTES.find((w) => s.replace(/^\*\*/, '').startsWith(w) && !/[A-Za-z]/.test(s.replace(/^\*\*/, '')[w.length] ?? ''));
    if (!word) fail(`${at}: Exposure route "${s.slice(0, 40)}" must start with one of ${ROUTES.join(', ')}`);
    if (n === 0) {
      r.route = word;
      if (CLIENT_ROUTE.has(r.client) && !bold) fail(`${at}: the first route is the client's route, so it is bold for ${r.client}`);
    }
    if (bold && !CLIENT_ROUTE.has(r.client)) fail(`${at}: a ${r.client} row has no bold route (the client does not use one)`);
    if (bold && plainSeen) fail(`${at}: the client's bold routes come before the other routes`);
    if (!bold) plainSeen = true;
  });
  if (r.client === 'Built') {
    // The proof names the record or the test that passed, in words or a public link.
    const m = /^(Yes|Partly) · (\d{4}-\d{2}-\d{2}) · ([0-9a-f]{7,40}) · \S.*$/.exec(r.verified);
    if (m) {
      r.verifiedValue = m[1];
      // The repo restarted on 2026-12-08; earlier builds are in a private archive.
      if (m[2] > '2026-12-08' && !gitHas(m[3])) fail(`${at}: build ${m[3]} is not in the history of HEAD (rebased away, or only on a branch)`);
    } else if (r.verified === 'No') r.verifiedValue = 'No';
    else fail(`${at}: Verified must be "Yes · <date> · <build> · <proof>", the same with Partly, or No`);
  } else if (r.verified !== '-') fail(`${at}: Verified is "-" for rows that are not Built`);
}

// ---- Counts ----
const tableAfter = (heading) => {
  const i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return fail(`missing heading "${heading}"`), null;
  let j = i + 1;
  while (j < lines.length && !lines[j].startsWith('|')) j++;
  const t = [];
  for (; j < lines.length && lines[j].startsWith('|'); j++) t.push(cells(lines[j]).map(plain));
  return { head: t[0], body: t.slice(2) };
};
const count = (area) => {
  const rs = rows.filter((r) => !area || r.area === area);
  const by = (k, v) => rs.filter((r) => r[k] === v).length;
  return {
    Rows: rs.length,
    ...Object.fromEntries(CLIENT.map((v) => [v, by('client', v)])),
    Verified: by('verifiedValue', 'Yes'),
    Partly: by('verifiedValue', 'Partly'),
    ...Object.fromEntries(GROUPS.map((g) => [g, rs.filter((r) => GROUP[r.route] === g).length])),
    ...Object.fromEntries(APP.map((v) => [v, by('appValue', v)])),
    // At a glance groups the Client values in four columns.
    glance: {
      Capabilities: rs.length,
      'In the client': by('client', 'Built'),
      'Done another way': by('client', 'Ask in chat') + by('client', 'Open in Amp'),
      'Not yet': by('client', 'Planned') + by('client', 'Idea'),
      No: by('client', 'Not planned') + by('client', 'Not possible'),
    },
  };
};
const compare = (heading, cols, pick = (n) => n) => {
  const t = tableAfter(heading);
  if (!t) return;
  if (t.head.slice(1).join('|') !== cols.join('|')) return fail(`${heading}: columns must be Area, ${cols.join(', ')}`);
  const seen = new Set();
  for (const row of t.body) {
    const name = row[0];
    const total = name === 'Total';
    if (!total && !areas.includes(name)) fail(`${heading}: "${name}" is not an area`);
    seen.add(name);
    const want = pick(count(total ? null : name));
    cols.forEach((c, k) => {
      const got = row[k + 1] === '-' ? 0 : Number(row[k + 1]);
      if (got !== want[c]) fail(`${heading}, ${name}, ${c}: the table says ${row[k + 1]}, the rows give ${want[c]}`);
    });
  }
  for (const a of [...areas, 'Total']) if (!seen.has(a)) fail(`${heading}: no line for ${a}`);
};
compare('## At a glance', ['Capabilities', 'In the client', 'Done another way', 'Not yet', 'No'], (n) => n.glance);
compare("## Routes and Amp's app, by area", [...GROUPS, ...APP]);
{
  const t = count(null);
  // The legend under the At a glance table splits each column into its Client values.
  const unverified = t.Built - t.Verified - t.Partly;
  const legend = [
    `- **In the client:** Built; ${t.Verified} verified end to end with proof, ${t.Partly} partly${unverified ? `, ${unverified} No` : ''}.`,
    `- **Done another way:** ${t['Ask in chat']} Ask in chat (an agent does the work), ${t['Open in Amp']} Open in Amp (Amp's page does it).`,
    `- **Not yet:** ${t.Planned} Planned, ${t.Idea} Idea (no decision to build).`,
    `- **No:** ${t['Not planned']} Not planned (Amp has a route; no plan uses it), ${t['Not possible']} Not possible (no route in Amp).`,
  ];
  const start = md.indexOf('## At a glance');
  const glance = md.slice(start, md.indexOf('\n## ', start + 1));
  for (const label of [`**Partly verified (${t.Partly}):**`, `**No (${unverified}):**`])
    if (!glance.includes(label)) fail(`At a glance must list ${label}`);
  for (const want of legend) if (!glance.includes(`\n${want}\n`)) fail(`At a glance must have this legend line under its table: "${want}"`);
  // intent-and-direction.md repeats the verified counts (Using it day to day).
  if (!process.env.CUE_MAP) {
    const intent = fs.readFileSync(path.join(ROOT, 'docs/intent-and-direction.md'), 'utf8');
    for (const want of [`${t.Verified} of the ${t.Built} built rows are verified`, `The ${t.Partly} partly verified rows`])
      if (!intent.includes(want)) fail(`docs/intent-and-direction.md must say "${want}"`);
  }
}

// ---- Code against map ----
// The client's calls must be named in a row's bold Exposure routes, the routes it uses.
const boldText = (e) => splitTop(e).filter((x) => x.startsWith('**')).join(' ; ');
const spans = rows.flatMap((r) => [...boldText(r.exposure).matchAll(/`([^`]+)`/g)].map((m) => m[1]));
const named = (name) => spans.some((s) => new RegExp(`(^|[^\\w.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`).test(s));
const words = (s) => {
  const out = [];
  for (const w of s.trim().split(/\s+/)) {
    if (!w || (w.startsWith('-') && !/^-o?x$/.test(w)) || /^[<"'[{(]/.test(w)) break;
    out.push(w);
  }
  return out;
};
const cliSpans = spans.filter((s) => s.startsWith('amp ')).map((s) => words(s.slice(4)));
const cliNamed = (w) =>
  cliSpans.some((s) => {
    const k = Math.min(s.length, w.length);
    return k >= Math.min(2, w.length) && s.slice(0, k).join(' ') === w.slice(0, k).join(' ');
  });
const literals = (arr) => {
  // Leading string literals of an array literal's text, until a flag or a non-literal.
  const out = [];
  for (const part of arr.split(',')) {
    const m = /^\s*'([^']*)'\s*$/.exec(part);
    if (!m || (m[1].startsWith('-') && !/^-o?x$/.test(m[1]))) break;
    out.push(m[1]);
  }
  return out;
};
const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|mjs|js)$/.test(e.name)) files.push(p);
  }
};
walk(SERVER);
const calls = []; // { kind, name, where }
const unreadable = [];
for (const f of files) {
  const rel = path.relative(SERVER, f);
  const src = fs.readFileSync(f, 'utf8');
  const where = (idx) => `server/${rel}:${src.slice(0, idx).split('\n').length}`;
  for (const m of src.matchAll(/\binternal(?:<[^()]*?>)?\(\s*'(\w+)'/g)) calls.push({ kind: 'internal method', name: m[1], where: where(m.index) });
  for (const m of src.matchAll(/\brequest\(\s*'(\w+)'/g)) calls.push({ kind: 'WebSocket method', name: m[1], where: where(m.index) });
  for (const m of src.matchAll(/request\('executor_plugin_message',[\s\S]{0,300}?method: '([\w.]+)'/g)) calls.push({ kind: 'WebSocket method', name: m[1], where: where(m.index) });
  for (const m of src.matchAll(/(?<![\w.])(?:amp|cli)\(\s*\[([^\]]*)\]/g)) {
    const w = literals(m[1]);
    // One literal word (such as ['projects', op]) matches too many rows, so a person reads it.
    if (w.length === 1 && !/^-o?x$/.test(w[0])) unreadable.push({ key: `${rel} ${m[0].replace(/,\s*'--.*$|\]$/, '').replace(/,\s*[A-Za-z_$][\w$]*\s*,.*$/, (x) => x.split(',').slice(0, 2).join(','))}`, where: where(m.index) });
    else calls.push({ kind: 'amp subcommand', name: w, where: where(m.index) });
  }
  for (const m of src.matchAll(/\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*'amp',\s*\[([^\]]*)\]/g)) calls.push({ kind: 'amp subcommand', name: literals(m[1]), where: where(m.index) });
  for (const m of src.matchAll(/(?<![\w.])(?:this\.|s\.)?(internal|request)(?:<[^()]*?>)?\(\s*([A-Za-z_$][\w$]*)\s*(?=[,)])/g)) unreadable.push({ key: `${rel} ${m[1]}(${m[2]}`, where: where(m.index) });
  for (const m of src.matchAll(/\bargs\s*=\s*([^;\n]*)/g))
    for (const a of m[1].matchAll(/\[([^\]]*)\]/g)) if (literals(a[1]).length) calls.push({ kind: 'amp subcommand', name: literals(a[1]), where: where(m.index) });
  const hasArgs = /\bargs\s*=\s*[^;\n]*\[/.test(src);
  for (const m of src.matchAll(/(?<![\w.]|function )(?:amp|cli)\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) if (!(m[1] === 'args' && hasArgs)) unreadable.push({ key: `${rel} ${m[0].replace(/[,)]$/, '')}`, where: where(m.index) });
  for (const m of src.matchAll(/spawn\(\s*AMP_BIN,\s*([A-Za-z_$][\w$]*)/g)) if (!(m[1] === 'args' && (hasArgs || /function amp\(args/.test(src)))) unreadable.push({ key: `${rel} spawn(AMP_BIN, ${m[1]}`, where: where(m.index) });
  for (const m of src.matchAll(/\bauthFetch\(\s*([^,)]+)/g)) {
    const arg = m[1].trim();
    const lit = /^[`'"]https:\/\/ampcode\.com(\/[^`'"?$]*)/.exec(arg);
    if (lit) {
      if (lit[1] !== '/api/internal') calls.push({ kind: 'direct request', name: lit[1], where: where(m.index) });
    } else if (!(rel === 'token.ts')) unreadable.push({ key: `${rel} authFetch(${arg}`, where: where(m.index) });
  }
  // Plain fetch to Amp (the owner check in account-auth.ts), not through authFetch.
  for (const m of src.matchAll(/(?<![\w.])fetch\(\s*[`'"]https:\/\/ampcode\.com(\/[^`'"?$]*)(?:\?(\w+))?/g)) {
    if (m[1] === '/api/internal' && m[2]) calls.push({ kind: 'internal method', name: m[2], where: where(m.index) });
    else if (m[1] !== '/api/internal') calls.push({ kind: 'direct request', name: m[1], where: where(m.index) });
  }
}
for (const u of unreadable) {
  const known = READ_BY_HAND[u.key];
  if (!known) {
    fail(`${u.where}: cannot read this Amp call ("${u.key}"); check it by hand, name it in a row, and add it to READ_BY_HAND`);
    continue;
  }
  known.used = true;
  if (known[0] === 'url') calls.push({ kind: 'direct request', name: known[1], where: u.where });
  else calls.push({ kind: 'amp subcommand', name: known[1], where: u.where });
}
for (const [k, v] of Object.entries(READ_BY_HAND)) if (!v.used) fail(`READ_BY_HAND has "${k}", which is no longer in server/; remove it`);
const missing = new Map();
for (const c of calls) {
  if (c.kind === 'amp subcommand') {
    if (!c.name.length) {
      fail(`${c.where}: an amp call with no literal subcommand; add it to READ_BY_HAND`);
      continue;
    }
    if (!cliNamed(c.name)) missing.set(`amp ${c.name.join(' ')}`, c);
  } else if (c.kind === 'direct request') {
    if (!spans.some((s) => s.includes(c.name))) missing.set(c.name, c);
  } else if (!TRANSPORT.has(c.name) && !named(c.name)) missing.set(c.name, c);
}
for (const [name, c] of missing) fail(`${c.where}: ${c.kind} \`${name}\` is not named in any row of the map`);

// ---- Links ----
const routesMd = fs.readFileSync(ROUTES_DOC, 'utf8');
for (const [file, text] of [[MAP, md], [ROUTES_DOC, routesMd]])
  text.split('\n').forEach((l, i) => { if (PRIVATE_LINK.test(l)) fail(`${path.relative(ROOT, file)} line ${i + 1}: links an Amp page only its owner can open; name it in words`); });

// ---- Calls Cue makes (amp-routes.md) ----
// Each call the code makes, by the name the table uses: a method or path, or `amp` and its subcommand words.
const callKey = (c) => (c.kind === 'amp subcommand' ? `amp ${c.name.filter((w) => /^(-o?x|[a-z][\w-]*)$/.test(w)).join(' ')}` : c.name);
{
  const rl = routesMd.split('\n');
  const i = rl.findIndex((l) => l.trim() === '## Calls Cue makes');
  if (i < 0) fail('docs/amp-routes.md: missing "## Calls Cue makes"');
  else {
    let j = i + 1;
    while (j < rl.length && !rl[j].startsWith('|')) j++;
    const head = cells(rl[j] ?? '');
    if (head[0] !== 'Call' || head[1] !== 'Route') fail('docs/amp-routes.md, Calls Cue makes: the table starts with columns Call, Route');
    const listed = new Map();
    for (j += 2; j < rl.length && rl[j].startsWith('|'); j++) {
      const c = cells(rl[j]);
      const [call, route] = c;
      if (!CALL_ROUTES.includes(route)) fail(`docs/amp-routes.md line ${j + 1}: Route "${route}" must be one of ${CALL_ROUTES.join(', ')}`);
      const names = [...call.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/^(GET|POST) /, '').replace(/ \{.*$/, ''));
      if (!names.length) fail(`docs/amp-routes.md line ${j + 1}: name the call in backticks`);
      // Where: the files that make the call, by their path under server/.
      const files = [...c.slice(2).join(' ').matchAll(/`(server\/[^`]+)`/g)].map((m) => m[1]);
      for (const file of files) if (!fs.existsSync(path.join(ROOT, file))) fail(`docs/amp-routes.md line ${j + 1}: ${file} does not exist`);
      for (const n of names) listed.set(n, { line: j + 1, route, files });
    }
    const made = new Map();
    for (const c of calls) made.set(callKey(c), [...(made.get(callKey(c)) ?? []), c]);
    for (const [k, cs] of made) {
      const row = listed.get(k);
      if (!row) {
        fail(`${cs[0].where}: ${cs[0].kind} \`${k}\` is not in docs/amp-routes.md, Calls Cue makes`);
        continue;
      }
      // An amp command is the CLI; every other call Cue makes (internal methods, the thread socket, direct requests) is unpublished.
      const want = cs[0].kind === 'amp subcommand' ? 'CLI' : 'Unpublished';
      if (row.route !== want) fail(`docs/amp-routes.md line ${row.line}: \`${k}\` is ${want}, not ${row.route}`);
      const at = new Set(cs.map((c) => c.where.replace(/:\d+$/, '')));
      if (!row.files.some((file) => at.has(file))) fail(`docs/amp-routes.md line ${row.line}: Where names none of the files that make \`${k}\` (${[...at].join(', ')})`);
    }
    for (const [k, row] of listed) if (!made.has(k)) fail(`docs/amp-routes.md line ${row.line}: \`${k}\` is not a call in server/; remove it or fix its name`);
  }
}

// ---- Amp CLI version (warning only) ----
const helpCommands = (help) => {
  const out = [];
  const stack = [];
  let on = false;
  for (const l of help.split('\n')) {
    if (/^Commands:/.test(l)) (on = true);
    else if (on && /^\S/.test(l)) break;
    else if (on) {
      const m = /^( +)([a-z][\w-]*)(?: {2,}|$)/.exec(l);
      if (!m) continue;
      const depth = (m[1].length - 2) / 2;
      if (!Number.isInteger(depth) || depth < 0) continue;
      stack.length = depth;
      stack[depth] = m[2];
      if (stack[0] !== 'svc' || depth === 0) out.push(stack.join(' ')); // svc lists each person's connected services
    }
  }
  return out;
};
// The CLI's output goes to a file: through a pipe, `amp --help` was cut off at about 16 KB (O, 2026-11-30).
const run = (args) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-map-'));
  const file = path.join(dir, 'out');
  const fd = fs.openSync(file, 'w');
  try {
    execFileSync(process.env.CUE_AMP_BIN ?? 'amp', args, { timeout: 15_000, stdio: ['ignore', fd, 'ignore'] });
    return fs.readFileSync(file, 'utf8');
  } finally {
    fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
let version = null;
try {
  version = /\d+\.\d+\.\d+/.exec(run(['--version']))?.[0] ?? null;
} catch {
  warnings.push('amp --version did not run; the CLI check was skipped');
}
if (version) {
  const want = /Amp CLI `(\d+\.\d+\.\d+)`/.exec(md)?.[1];
  if (!want) fail('At a glance must name the Amp CLI version of the last pnpm smoke --full as Amp CLI `<version>`');
  let now = null;
  try {
    now = helpCommands(run(['--help']));
  } catch {
    warnings.push('amp --help did not run; the command list was not compared');
  }
  if (!now);
  else if (process.argv.includes('--write-cli-commands')) {
    fs.writeFileSync(CLI_LIST, `# amp --help commands, Amp CLI ${version}. Refresh: pnpm check:map --write-cli-commands\n${now.join('\n')}\n`);
    console.log(`wrote ${path.relative(ROOT, CLI_LIST)} (${now.length} commands)`);
  } else if (want && want !== version) {
    warnings.push(`amp --version is ${version}; At a glance names ${want}. Run pnpm smoke --full, check the rows below, then update At a glance`);
    const saved = fs.existsSync(CLI_LIST) ? fs.readFileSync(CLI_LIST, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')) : [];
    const added = now.filter((c) => !saved.includes(c));
    const gone = saved.filter((c) => !now.includes(c));
    if (added.length) warnings.push(`new amp commands since docs/amp-cli-commands.txt: ${added.join(', ')}`);
    if (gone.length) warnings.push(`amp commands gone since docs/amp-cli-commands.txt: ${gone.join(', ')}`);
  }
}

for (const w of warnings) console.log(`warn ${w}`);
for (const e of errors) console.log(`FAIL ${e}`);
console.log(errors.length ? `check:map: ${errors.length} failed` : `check:map: ok (${rows.length} rows, ${areas.length} areas, ${calls.length} Amp calls in server/)`);
process.exit(errors.length ? 1 : 0);
