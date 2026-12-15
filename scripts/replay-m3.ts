// Offline only. Report counts and row positions, never account IDs or words.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { compare } from './workload.ts';

const files = process.argv.slice(2);
assert.equal(files.length, 3);
const asks = new Map<string, string>();
let ref = '', first = 0, last = 0;
for (const [i, file] of files.entries()) {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!i) { ref = s.ref; first = s.at; }
  assert.equal(s.ref, ref);
  assert.equal(s.index, String(i + 1));
  assert(s.at - last >= 3600000 && s.at - first < 86400000);
  last = s.at;
  assert.equal(s.status, 501);
  assert.equal(s.directions, 0);
  assert(s.calls.getUserInfo && s.calls.listSidebarRecentThreads >= 2 && s.calls.getThreadMessagesPage);
  assert(Object.keys(s.calls).every(m => ['getUserInfo', 'listThreads', 'listSidebarRecentThreads', 'getThreadMetadata', 'getThreadMessagesPage'].includes(m)));
  assert(s.rows.some((r: any) => r.thread === s.target && r.history > 0));
  assert.equal(s.rows.filter((r: any) => r.flagged).length, s.flags);
  assert.equal(new Set(s.rows.map((r: any) => r.thread)).size, s.rows.length);
  let waits = 0, matched = 0, extra = 0, stale = 0, histories = 0, open = 0;
  for (const [j, r] of s.rows.entries()) {
    assert.equal(r.matches, 0);
    if (r.mine && r.active) assert(r.history > 0);
    if (r.history) histories++;
    const c = compare(r);
    waits += Number(c.wait); matched += Number(c.match); extra += c.extra; stale += c.stale;
    if (c.miss || c.extra || c.stale) console.log('exception', i + 1, j + 1, c.miss, c.extra, c.stale);
    for (const a of r.asks) {
      open++;
      if (asks.has(a.ask) && asks.get(a.ask) !== 'unknown' && c.origin !== 'unknown') assert.equal(asks.get(a.ask), c.origin);
      if (!asks.has(a.ask) || c.origin !== 'unknown') asks.set(a.ask, c.origin);
    }
  }
  assert.equal(open, s.open);
  console.log(s.index, new Date(s.at).toISOString(), { waits, matched, open, extra, stale, histories, more: s.more, unavailable: s.unavailable });
}
console.log(ref, 'distinct', asks.size, Object.fromEntries(['direct', 'space', 'thread', 'unknown'].map(k => [k, [...asks.values()].filter(v => v === k).length])));
