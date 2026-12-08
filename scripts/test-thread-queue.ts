/** Where a message stands in a thread's queue, from the socket's own event log (Mark Not Sent relies on it). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ThreadSocket } from '../server/amp/threadSocket.ts';

const socket = (...events: { method: string; params: any }[]) => { const s = new ThreadSocket('T-q'); s.log = events as any; return s; };
const snap = (...ids: string[]) => ({ method: 'queued_messages', params: { messages: ids.map(messageId => ({ queuedMessage: { messageId } })) } });

test('no snapshot since resume means the queue is unknown, never empty', () => {
  assert.equal(socket().queueState('M-1'), null);
  assert.equal(socket({ method: 'queued_message_added', params: { message: { queuedMessage: { messageId: 'M-1' } } } }).queueState('M-1'), null);
});

test('queued, then taken for a turn, stays on its way until the person removes it', () => {
  assert.equal(socket(snap()).queueState('M-1'), 'none');
  assert.equal(socket(snap('M-1')).queueState('M-1'), 'queued');
  assert.equal(socket(snap('M-1'), { method: 'queued_message_dequeued', params: { queuedMessageId: 'M-1' } }).queueState('M-1'), 'moving');
  assert.equal(socket(snap('M-1'), snap()).queueState('M-1'), 'moving', 'gone from a later snapshot without a removal');
  assert.equal(socket(snap(), { method: 'message_added', params: { message: { messageId: 'M-1' } } }).queueState('M-1'), 'moving');
  assert.equal(socket(snap('M-1'), { method: 'queued_message_removed', params: { queuedMessageId: 'M-1' } }).queueState('M-1'), 'none');
  assert.equal(socket(snap('M-2')).queueState('M-1'), 'none', 'another message does not count');
});
