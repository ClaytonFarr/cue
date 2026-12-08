import path from 'node:path';
import { PATHS } from '../../server/config.ts';
import { claudeEngine } from '../adapters/claude-engine.ts';
import { codexEngine } from '../adapters/codex-engine.ts';
import { gitWorktreeStore } from '../adapters/git-worktree.ts';
import { shaperAgent } from '../core/agent.ts';
import * as loop from '../core/loop.ts';
import { localHost, localPreview } from './local.ts';

/** The Amp client's choice for each Shaper seam. Another app (or a cloud setup) wires different ones. */
export function startShaper() {
  const protectedDirs = [PATHS.live];
  return loop.init({
    agent: shaperAgent({ recordDir: path.join(PATHS.state, 'chats'), engines: [claudeEngine, codexEngine], defaultEngine: 'claude', protectedDirs }),
    defaultEngine: 'claude',
    drafts: gitWorktreeStore({ repo: PATHS.live }),
    preview: localPreview,
    host: localHost,
    draftsDir: PATHS.drafts,
    appName: 'the Amp Malleable Client',
    protectedDirs,
    checkCommand: 'pnpm check',
    ledgerDir: 'shaper/ledger',
  });
}
