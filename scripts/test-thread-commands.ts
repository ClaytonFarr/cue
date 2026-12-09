/** Cue's CLI thread changes against a fake `amp` that answers as the real CLI did (O 2026-12-09, docs/amp-routes.md). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

const dir = fs.mkdtempSync(path.resolve('.amp/in/orb-backup/thread-commands-test-'));
const bin = path.join(dir, 'amp');
// The fake prints what the real CLI printed for a missing thread, or for a refusal that is not about the thread.
fs.writeFileSync(bin, `#!/bin/sh
echo "$@" >> "${dir}/calls"
case "$FAKE" in
  gone-archive) echo "Error: Failed to archive thread: Thread not found" >&2; exit 1;;
  gone-unarchive) echo "Error: Failed to unarchive thread: Thread not found" >&2; exit 1;;
  gone-rename) echo "Thread https://ampcode.com/threads/$3 does not exist." >&2; exit 1;;
  gone-label) echo "Error: Thread https://ampcode.com/threads/$3 not found" >&2; exit 1;;
  other) echo "Error: Workspace not found" >&2; exit 1;;
  *) echo ok;;
esac
`, { mode: 0o755 });
process.env.CUE_AMP_BIN = bin;
process.env.AMP_API_KEY = 'sgamp_user_fake';
const { threadCommands } = await import('../server/amp/cli.ts');
const ID = 'T-01a25b48-c9df-730d-9a65-903f48bcd194';
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => e.status ?? 500);

test('a missing thread answers 404, as the private calls did', async () => {
  process.env.FAKE = 'gone-archive'; assert.equal(await status(threadCommands.archive(ID)), 404);
  process.env.FAKE = 'gone-unarchive'; assert.equal(await status(threadCommands.unarchive(ID)), 404);
  process.env.FAKE = 'gone-rename'; assert.equal(await status(threadCommands.rename(ID, 'x')), 404);
  process.env.FAKE = 'gone-label'; assert.equal(await status(threadCommands.label(ID, 'x')), 404);
});

test('another refusal is not read as gone', async () => {
  process.env.FAKE = 'other';
  assert.notEqual(await status(threadCommands.archive(ID)), 404);
});

test('a title or label that starts with "-" goes after --', async () => {
  process.env.FAKE = 'ok';
  const last = () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').at(-1)!;
  await threadCommands.rename(ID, '-dash');
  assert.match(last(), new RegExp(`^threads rename ${ID} -- -dash$`));
  await threadCommands.label(ID, '-dash');
  assert.match(last(), new RegExp(`^threads label ${ID} -- -dash$`));
});
