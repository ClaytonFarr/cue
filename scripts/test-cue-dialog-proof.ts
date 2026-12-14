import assert from 'node:assert/strict';
import test from 'node:test';
import { bindDialog, dialogAnswerAllowed, dialogProof, type DialogEvidence } from '../server/cue-dialog-proof.ts';

const scope = { ownerId: 'owner', thread: 'T-chat' };
const request = { requestId: 'req', revision: JSON.stringify(['ui.select', { options: ['Ship', 'Wait'] }]) };
const proposed = { ...scope, ...request, result: 'Wait', clicked: false };
const link = { ...request, toolUseID: 'TU-choice', useMessage: 'M-use' };
const tool = { type: 'tool_use', id: link.toolUseID, name: 'fixture' };
const run = { status: 'done', result: 'Wait' };
const block = { type: 'tool_result', toolUseID: link.toolUseID, run };
const use = { messageId: 'M-use', role: 'assistant', state: { type: 'complete' }, content: [tool] };
const answer = { messageId: 'M-result', role: 'user', state: { type: 'complete' }, content: [block] };

// Synthetic link and codec only. No assumption about how Amp encodes either.
function evidence(...rows: { messageId: string; role: string; content: unknown[]; state: { type: string }; meta?: unknown }[]): DialogEvidence {
  return { ...scope, links: [link], messages: new Map(rows.map(row => [row.messageId, row])),
    decodeAnswer: (call, value) => call === tool && (typeof value === 'string' || typeof value === 'boolean') ? value : undefined };
}

const claim = bindDialog(proposed, [request], evidence(use))!;

test('claim needs a unique current revision and a call without an existing result', () => {
  assert.equal(claim.toolUseID, link.toolUseID);
  for (const pending of [[], [request, request], [{ ...request, revision: 'changed' }], [{ ...request, requestId: 'other' }]]) {
    assert.equal(bindDialog(proposed, pending, evidence(use)), undefined);
  }
  assert.equal(bindDialog(proposed, [request], evidence()), undefined);
  assert.equal(bindDialog(proposed, [request], evidence(use, answer)), undefined);
  assert.equal(bindDialog({ ...proposed, result: 'Other' }, [request], evidence(use)), undefined);
});

test('human-only needs a click, select needs a unique exact choice unless text is allowed', () => {
  const confirm = JSON.stringify(['ui.confirm', { requireHuman: true }]);
  assert.equal(dialogAnswerAllowed(confirm, false, false), false);
  assert.equal(dialogAnswerAllowed(confirm, false, true), true);
  assert.equal(dialogAnswerAllowed(confirm, 'No', true), false);
  assert.equal(dialogAnswerAllowed(request.revision, 'wait', true), false);
  assert.equal(dialogAnswerAllowed(JSON.stringify(['ui.select', { options: ['Wait'], allowOther: true }]), 'Later', false), true);
  assert.equal(dialogAnswerAllowed(JSON.stringify(['ui.input', {}]), 'Later', false), true);
  for (const revision of ['bad', '["ui.input",null]', '["ui.select",{"options":["Wait","Wait"]}]',
    '["ui.input",{"requireHuman":"false"}]', '["ui.unknown",{}]']) {
    assert.equal(dialogAnswerAllowed(revision, 'Wait', true), false);
  }
});

test('later history cannot replace or edit the bound call, contradict a map key or hide a second result', () => {
  const replacement = { ...use, messageId: 'M-replacement' };
  const moved = evidence(replacement, answer);
  moved.links = [{ ...link, useMessage: replacement.messageId }];
  assert.equal(dialogProof(claim, moved), undefined);
  const edit = evidence({ ...use, content: [{ ...tool, input: 'different question' }] }, answer);
  assert.equal(dialogProof(claim, { ...edit, decodeAnswer: () => claim.result }), undefined);
  const conflict = { ...answer, protocolMessageID: 'M-other' };
  assert.equal(dialogProof(claim, evidence(use, conflict)), undefined);
  assert.equal(dialogProof(claim, evidence(use, answer, { ...answer, messageId: 'M-copy', role: 'info' })), undefined);
  assert.equal(dialogProof(claim, evidence({ ...use, meta: { fromAutomation: true } }, answer)), undefined);
});

test('one bound call and later exact typed result, even with another identical answer', () => {
  const other = { ...block, toolUseID: 'TU-other' };
  const proof = dialogProof(claim, evidence(use, { ...answer, content: [other, block] }));
  assert.deepEqual(proof, { ...claim, ...link, resultMessage: answer.messageId });
  const revision = JSON.stringify(['ui.confirm', {}]);
  const confirmed = evidence(use, { ...answer, content: [{ ...block, run: { ...run, result: false } }] });
  confirmed.links = [{ ...link, revision }];
  assert.equal(dialogProof({ ...claim, revision, result: false }, confirmed)?.result, false);
  assert.equal(dialogProof({ ...claim, revision, result: 'false' }, confirmed), undefined);
});

test('no proof from closure, a matching string, inferred link or unverified answer codec', () => {
  assert.equal(dialogProof(claim), undefined);
  const closed = { ...evidence(use), closedDialogs: [request.requestId] };
  assert.equal(dialogProof(claim, closed), undefined);
  const guessed = { ...tool, requestId: request.requestId };
  const unbound = evidence({ ...use, content: [guessed] }, answer);
  assert.equal(dialogProof(claim, { ...unbound, links: [], decodeAnswer: () => 'Wait' }), undefined);
  assert.equal(dialogProof(claim, { ...evidence(use, answer), decodeAnswer: () => undefined }), undefined);
  assert.equal(dialogProof(claim, { ...evidence(use, answer), decodeAnswer() { throw new Error('unknown codec'); } }), undefined);
  for (const result of ['wait', 'Wait ', 'Chose Wait', { output: 'Wait' }, null]) {
    assert.equal(dialogProof(claim, evidence(use, { ...answer, content: [{ ...block, run: { ...run, result } }] })), undefined);
  }
});

test('scope, revision and one-to-one request binding are mandatory', () => {
  const observed = evidence(use, answer);
  for (const patch of [{ ownerId: 'other' }, { thread: 'T-other' }, { requestId: 'other' }, { revision: 'old' }]) {
    assert.equal(dialogProof({ ...claim, ...patch }, observed), undefined);
  }
  for (const links of [[link, link], [link, { ...link, requestId: 'other' }], [link, { ...link, toolUseID: 'TU-other' }],
    [{ ...link, useMessage: 'M-other' }], [{ ...link, toolUseID: 'TU-other' }]]) {
    assert.equal(dialogProof(claim, { ...observed, links }), undefined);
  }
});

test('missing, reversed, repeated, conflicting or incomplete calls and results fail closed', () => {
  for (const observed of [evidence(answer), evidence(answer, use), evidence(use, { ...use, messageId: 'M-copy' }, answer),
    evidence(use, answer, { ...answer, messageId: 'M-copy' }), evidence(use, { ...answer, content: [block, block] }),
    evidence(use, { ...answer, content: [block, { type: 'tool_result', run }] }),
    evidence(use, { ...answer, content: [block, { ...block, run: { ...run, result: 'Ship' } }] }),
    evidence(use, { ...answer, content: [{ ...block, toolUseID: 'TU-other' }] }),
    evidence(use, { ...answer, state: { type: 'error' } }), evidence(use, { ...answer, role: 'assistant' })]) {
    assert.equal(dialogProof(claim, observed), undefined);
  }
  for (const bad of [undefined, { status: 'done' }, { ...run, status: 'running' }, { ...run, error: 'failed' }]) {
    assert.equal(dialogProof(claim, evidence(use, { ...answer, content: [{ ...block, run: bad }] })), undefined);
  }
  for (const meta of [{ fromUserID: 'other' }, { fromExecutorThreadID: 'T-relay' }, { fromAutomation: true },
    { automationType: 'schedule' }, { fromSubagentToolUseID: 'TU-child' }]) {
    assert.equal(dialogProof(claim, evidence(use, { ...answer, meta })), undefined);
  }
});
