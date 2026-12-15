// M1 review control (offline): hand-ranked orders. Passes on the M1 candidate, fails on f2e4386. CUE_ROOT selects the checkout.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
const { cueOpenAsks } = await import(path.join(path.resolve(process.env.CUE_ROOT ?? '.'), 'server/cue-store.ts'));
const STOP = 'It stopped with an error. Retry it, or give it new direction?';
const DAY = 86_400_000;
const now = 10 * DAY;
const ask = (id: string, openedAt: number, f: Record<string, unknown> = {}) => ({ id, subject: 's-' + id, openedAt, updatedAt: openedAt, state: 'open', sources: [{ thread: 'T-' + id }], summary: '', question: id, blocking: null, dueAt: null, outcome: null, returnAt: null, pending: null, ...f });
const projectOf: Record<string, string> = { pa: 'p1', pb: 'p2', pUrg: 'p2', pDue: 'p1' };
function rank(asks: any[], priorities: any[]) {
  const subjects = asks.map(a => ({ id: a.subject, project: projectOf[a.id] ? { id: projectOf[a.id], name: projectOf[a.id] } : null }));
  return cueOpenAsks({ revision: 1, subjects, asks, priorities, visits: [], directions: [] }, now).map((a: any) => a.id);
}
const pri = [{ id: 'x', origin: 'user', projects: ['p1', 'p2'], text: 'p1 then p2', expiresAt: null, retiredAt: null }];

test('hand-ranked: bands first, priority inside a band, then longest wait', () => {
  const asks = [
    ask('pa', 9 * DAY),                              // priority p1, Needs You, newest
    ask('pb', 2 * DAY),                              // priority p2, Needs You
    ask('plain-old', 1 * DAY),                       // no project, Needs You, oldest
    ask('plain-new', 8 * DAY),                       // no project, Needs You
    ask('stop', 7 * DAY, { question: STOP }),        // Urgent by stop
    ask('due3', 6 * DAY, { dueAt: now + 3 * DAY }),  // Urgent, due exactly at three days
    ask('due3plus', 3 * DAY, { dueAt: now + 3 * DAY + 1 }), // Needs You, one ms beyond
    ask('pUrg', 5 * DAY, { blocking: 'Ship' }),      // Urgent, priority p2
    ask('pDue', 9.5 * DAY, { dueAt: now + DAY }),    // Urgent, priority p1, newest
    ask('parkedBack', 4 * DAY, { state: 'parked', returnAt: now - 1 }), // returned, Needs You
    ask('parkedAway', 0, { state: 'parked', returnAt: now + 1 }),       // hidden
  ];
  assert.deepEqual(rank(asks, pri), ['pDue', 'pUrg', 'due3', 'stop', 'pa', 'pb', 'plain-old', 'due3plus', 'parkedBack', 'plain-new']);
});
