/** Mac installer only. The shell can also fail after install-app returns. */
import '../server/env.ts';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LABEL_PREFIX, PATHS } from '../server/config.ts';

export async function withAppOwnership(run: () => void | Promise<void>) {
  const fd = fs.openSync(path.join(PATHS.state, 'app.lock'), 'a');
  try {
    // Descriptor mode: the shared open-file description retains the flock
    // until close, just as in the launcher's app watcher.
    execFileSync('/usr/bin/lockf', ['-t', '0', '3'], { stdio: ['ignore', 'pipe', 'pipe', fd] });
    await run();
  } finally { fs.closeSync(fd); }
}

function launchctl(args: string[]) {
  return execFileSync('/bin/launchctl', args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
}

function instanceJobs(list: string, prefix: string) {
  const [header, ...rows] = list.trim().split('\n');
  if (!/^PID\s+Status\s+Label$/.test(header)) throw new Error('Cannot verify launchd jobs');
  return rows.map(line => {
    const label = /^(?:-|\d+)\s+(?:-|-?\d+)\s+(.+)$/.exec(line.trim())?.[1];
    if (!label) throw new Error('Cannot verify launchd job');
    return label;
  }).filter(label => label.startsWith(prefix + '.') && /^(server|runner|voice|preview\.d-[^.]+)$/.test(label.slice(prefix.length + 1)));
}

export function requireStopped() {
  if (fs.lstatSync(path.join(PATHS.state, 'app.pid'), { throwIfNoEntry: false }) || instanceJobs(launchctl(['list']), LABEL_PREFIX).length) {
    throw new Error('Quit Cue and stop all its jobs before upgrading the profile.');
  }
}

// Stop the producer first, then check again for jobs loaded during shutdown.
// Never infer successful cleanup from bootout's exit status alone.
export async function stopUpgradeJobs(control = launchctl, prefix = LABEL_PREFIX) {
  const domain = `gui/${os.userInfo().uid}`;
  let quiet = 0;
  for (let attempt = 0; attempt < 50; attempt++) {
    const jobs = instanceJobs(control(['list']), prefix);
    quiet = jobs.length ? 0 : quiet + 1;
    if (quiet === 2) return;
    const server = `${prefix}.server`;
    for (const label of jobs.sort((a, b) => Number(b === server) - Number(a === server))) {
      try { control(['bootout', `${domain}/${label}`]); } catch { /* verify by listing again */ }
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Could not verify that Cue jobs stopped. Keep both copies offline and check launchd.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await withAppOwnership(() => stopUpgradeJobs());
}
