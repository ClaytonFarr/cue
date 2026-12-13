import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMicrophone } from '../ui/lib/setup-microphone.ts';

test('a permission check requests only audio and stops every track before returning', async () => {
  let stopped = 0;
  const result = await checkMicrophone({ async getUserMedia(constraints) {
    assert.deepEqual(constraints, { audio: true });
    return { getTracks: () => [0, 1].map(() => ({ stop() { stopped++; } })) } as MediaStream;
  } });
  assert.equal(result, 'allowed');
  assert.equal(stopped, 2);
});

test('refusal and missing hardware have distinct recovery paths, neither retries', async () => {
  let requests = 0;
  for (const [name, expected] of [['NotAllowedError', 'denied'], ['NotFoundError', 'missing']]) {
    assert.equal(await checkMicrophone({ async getUserMedia() {
      requests++;
      throw new DOMException('', name);
    } }), expected);
  }
  assert.equal(requests, 2);
});
