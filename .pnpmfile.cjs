// pnpm loads this file before every command, even before its own Node version check (engine-strict in .npmrc),
// so a wrong Node gets Cue's plain message and its fix instead of pnpm's ERR_PNPM_UNSUPPORTED_ENGINE.
// It asks the `node` on PATH, which Cue's scripts run on: a standalone pnpm runs this file on its own bundled Node.
// Keep the versions in step with package.json's engines and scripts/mac.sh.
let v = '';
try { v = require('node:child_process').execFileSync('node', ['-v'], { encoding: 'utf8' }).trim(); } catch {}
const [a, b] = v.replace(/^v/, '').split('.').map(Number);
if (!((a === 22 && b >= 14) || a >= 24)) {
  console.error(`
Cue needs Node 24 (22.14 or later in 22.x also works). ${v ? `node -v shows ${v}.` : 'No node was found.'}

Install Node 24 in one of these ways:
  - From https://nodejs.org/
  - With Homebrew: brew install node@24 && brew link --overwrite --force node@24
  - With nvm, in this folder: nvm install
    Then run nvm use in this folder in each new Terminal window.

Then check that node -v shows v24 (if not, open a new Terminal window) and run: corepack enable pnpm
(add sudo if it reports a permission error; if corepack is not found: npm install -g pnpm@9.15.9).
Then run your pnpm command again.
`);
  process.exit(1);
}

module.exports = {};
