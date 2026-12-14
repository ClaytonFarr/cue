import assert from 'node:assert/strict';
import test from 'node:test';
import { bindSpacePost, spacePostProof, spacePostText, v2Eligible, v2Proof } from '../server/cue-route-proof.ts';

const scope = { ownerId: 'U-owner', thread: 'T-orb' };
const claim = { ...scope, messageID: 'M-client', text: 'Use blue.' };

test('v2 needs an owned orb, matching actor and an eligible write grant inside its workspace', () => {
  const target = { ...scope, kind: 'orb', workspace: 'W-work' };
  const grant = { actor: scope.ownerId, kind: 'personal', workspace: 'W-work', scopes: ['amp.api:threads:write'] };
  assert.equal(v2Eligible(claim, target, grant), true);
  assert.equal(v2Eligible(claim, target, { ...grant, workspace: null }), true);
  assert.equal(v2Eligible(claim, target, { ...grant, kind: 'sign-in-with-amp' }), true);
  for (const patch of [{ kind: 'runner' }, { kind: 'puck' }, { kind: 'space' }, { ownerId: 'other' }, { thread: 'other' }]) {
    assert.equal(v2Eligible(claim, { ...target, ...patch }, grant), false);
  }
  for (const patch of [{ kind: 'legacy' }, { kind: 'service' }, { actor: 'other' }, { workspace: 'other' },
    { kind: 'sign-in-with-amp', workspace: null }, { scopes: ['amp.api:threads.contents:read'] }]) {
    assert.equal(v2Eligible(claim, target, { ...grant, ...patch }), false);
  }
});

test('only a matching v2 202 proves receipt, independent of queue state', () => {
  const body = { thread: { id: scope.thread }, messageID: claim.messageID };
  const ack = { ...scope, kind: 'response' as const, status: 202, body };
  for (const queued of [true, false]) {
    assert.deepEqual(v2Proof(claim, { ...ack, queued }), { ...scope, messageID: claim.messageID, queued });
  }
  for (const patch of [{ status: 200 }, { ownerId: 'other' }, { thread: 'other' }, { body: {} },
    { body: { ...body, messageID: 'M-other' } }, { body: { ...body, thread: { id: 'T-other' } } }]) {
    assert.equal(v2Proof(claim, { ...ack, ...patch }), undefined);
  }
});

test('lost response needs a unique attributed v2 message in complete destination history', () => {
  const row = { messageID: claim.messageID, text: claim.text, authorUserID: scope.ownerId };
  const history = { ...scope, kind: 'history' as const, complete: true, messages: [row] };
  assert.deepEqual(v2Proof(claim, history), { ...scope, messageID: claim.messageID });
  for (const patch of [{ complete: false }, { thread: 'other' }, { messages: [] }, { messages: [row, row] },
    { messages: [{ ...row, authorUserID: undefined }] }, { messages: [{ ...row, authorUserID: 'other' }] },
    { messages: [{ ...row, text: 'Use blue. ' }] }, { messages: [{ ...row, messageID: 'M-other' }] }]) {
    assert.equal(v2Proof(claim, { ...history, ...patch }), undefined);
  }
});

test('Space receipt binds the returned ID, exact quoted question and answer, destination and sender', () => {
  const space = { ownerId: scope.ownerId, spaceId: 'T-space' };
  const before = { ...space, complete: true, postIds: ['P-existing'] };
  const proposed = { ...space, before, proposedId: 'M-client', answer: 'Blue.', question: 'Which color?\nRed or blue?', openAsks: 2 };
  const text = '> Which color?\n> Red or blue?\n\nBlue.';
  assert.equal(spacePostText(proposed), text);
  assert.equal(spacePostText({ ...proposed, openAsks: 1 }), proposed.answer);
  assert.equal(spacePostText({ ...proposed, question: undefined }), undefined);
  const ack = { ...space, proposedId: proposed.proposedId, postId: 'P-returned' };
  assert.equal(bindSpacePost(proposed), undefined);
  assert.equal(bindSpacePost(proposed, { ...ack, postId: 'P-existing' }), undefined);
  assert.equal(bindSpacePost({ ...proposed, before: { ...before, complete: false } }, ack), undefined);
  assert.equal(bindSpacePost({ ...proposed, before: { ...before, spaceId: 'other' } }, ack), undefined);
  for (const patch of [{ ownerId: 'other' }, { proposedId: 'other' }, { spaceId: 'other' }, { postId: '' }]) {
    assert.equal(bindSpacePost(proposed, { ...ack, ...patch }), undefined);
  }
  const bound = bindSpacePost(proposed, ack)!;
  assert.deepEqual(bound, { ...space, postId: ack.postId, text });
  const post = { messageId: ack.postId, author: { type: 'user', userId: scope.ownerId }, content: [{ type: 'text', text }] };
  const feed = { ...space, method: 'space_chat', params: { messages: [post] } };
  assert.deepEqual(spacePostProof(bound, feed), { ...space, postId: ack.postId });
  for (const patch of [{ method: 'message_added' }, { ownerId: 'other' }, { spaceId: 'other' }]) {
    assert.equal(spacePostProof(bound, { ...feed, ...patch }), undefined);
  }
  for (const messages of [[], [post, post], [{ ...post, messageId: proposed.proposedId }], [{ ...post, editedAt: 'later' }],
    [{ ...post, author: { type: 'agent', userId: scope.ownerId } }], [{ ...post, author: { type: 'user', userId: 'other' } }],
    [{ ...post, content: [{ type: 'text', text: proposed.answer }] }], [{ ...post, content: [...post.content, ...post.content] }]]) {
    assert.equal(spacePostProof(bound, { ...feed, params: { messages } }), undefined);
  }
});
