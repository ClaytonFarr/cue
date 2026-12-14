import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LABEL_PREFIX, PATHS } from './config.ts';

/**
 * Process supervisor: launchd user agents. The server, the runner, the voice process and each preview are separate
 * jobs, so restarting the server leaves previews and the runner running (build plan, "Process supervisor"). The job
 * files are in ~/.cue/launchd/, which launchd does not load at login: the Mac app starts the server
 * when it opens and unloads every job when it quits (shell/mac, Helper.swift).
 */

export { LABEL_PREFIX };
const domain = `gui/${os.userInfo().uid}`;

function launchctl(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('launchctl', args, { encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as any).code ?? 1) : 0, out: (stdout || '') + (stderr || '') });
    });
  });
}

export type Job = {
  label: string;
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Restart when it exits (server, runner). Previews restart only after a crash. */
  keepAlive: 'always' | 'crash';
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function logFile(label: string) {
  return path.join(PATHS.logs, `${label.replace(`${LABEL_PREFIX}.`, '')}.log`);
}

function plist(job: Job) {
  const log = logFile(job.label);
  const envXml = Object.entries(job.env)
    .map(([k, v]) => `    <key>${esc(k)}</key><string>${esc(v)}</string>`)
    .join('\n');
  const keep =
    job.keepAlive === 'always' ? '<true/>' : '<dict><key>SuccessfulExit</key><false/></dict>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${esc(job.label)}</string>
  <key>ProgramArguments</key>
  <array>
${[job.program, ...job.args].map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${esc(job.cwd)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>${keep}
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`;
}

/** PATH for jobs: launchd starts with a minimal one, so jobs get the installing shell's PATH. */
export function jobPath() {
  const dirs = [...(process.env.PATH ?? '').split(':'), path.dirname(process.execPath), path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(dirs.filter(Boolean))].join(':');
}

export function writeJob(job: Job) {
  fs.mkdirSync(PATHS.launchd, { recursive: true });
  fs.mkdirSync(PATHS.logs, { recursive: true });
  const file = path.join(PATHS.launchd, `${job.label}.plist`);
  fs.writeFileSync(file, plist(job));
  return file;
}

/**
 * Writes the job's plist and (re)loads it. Replaces a running job with the same label.
 * When an app built before 2026-11-30 owns the job (a login item registered with SMAppService, which runs the
 * command in this plist), it only restarts it, so one registrar starts the job until `pnpm shell:mac` retires it.
 */
export async function startJob(job: Job) {
  const file = writeJob(job);
  const loaded = await launchctl(['print', `${domain}/${job.label}`]);
  if (loaded.code === 0 && loaded.out.includes('managed_by = com.apple.xpc.ServiceManagement')) {
    await launchctl(['kickstart', '-k', `${domain}/${job.label}`]);
    // Fall back only when launchd refuses the spawn ("job state = spawn failed", such as a changed amc-job).
    // A job that starts and exits by itself would do the same from its file, so it keeps its login item.
    let refused = false;
    for (let i = 0; i < 40 && !refused; i++) {
      const out = (await launchctl(['print', `${domain}/${job.label}`])).out;
      if (out.includes('\n\tstate = running') && i >= 10) return;
      refused = out.includes('job state = spawn failed');
      await new Promise((res) => setTimeout(res, 200));
    }
    if (!refused) return;
    // Run it from this file, as before the shell, and tell the shell to leave it there.
    fs.mkdirSync(PATHS.state, { recursive: true });
    fs.writeFileSync(path.join(PATHS.state, 'shell-login-items-off'), `launchd refused to start the login item ${job.label} (pnpm install-app)\n`);
  }
  await launchctl(['bootout', `${domain}/${job.label}`]);
  const r = await launchctl(['bootstrap', domain, file]);
  if (r.code !== 0) {
    // bootout is asynchronous; one retry covers the race.
    await new Promise((res) => setTimeout(res, 500));
    const r2 = await launchctl(['bootstrap', domain, file]);
    if (r2.code !== 0) throw new Error(`launchctl bootstrap ${job.label}: ${r2.out.trim()}`);
  }
}

/** Starts a job from the job file `startJob` wrote, if it is not loaded yet. False when there is no job file. */
export async function loadJob(label: string): Promise<boolean> {
  const file = path.join(PATHS.launchd, `${label}.plist`);
  if (!fs.existsSync(file)) return false;
  if ((await launchctl(['print', `${domain}/${label}`])).code === 0) return true;
  const r = await launchctl(['bootstrap', domain, file]);
  if (r.code !== 0 && (await launchctl(['print', `${domain}/${label}`])).code !== 0) throw new Error(`launchctl bootstrap ${label}: ${r.out.trim()}`);
  return true;
}

/** Stops a job and keeps its job file, so `loadJob` can start it again. Waits up to 10 s until it is gone. */
export async function unloadJob(label: string) {
  await launchctl(['bootout', `${domain}/${label}`]);
  for (let i = 0; i < 100 && (await launchctl(['print', `${domain}/${label}`])).code === 0; i++) await new Promise((r) => setTimeout(r, 100));
}

export async function stopJob(label: string) {
  await launchctl(['bootout', `${domain}/${label}`]);
  fs.rmSync(path.join(PATHS.launchd, `${label}.plist`), { force: true });
}

export async function restartJob(label: string) {
  const r = await launchctl(['kickstart', '-k', `${domain}/${label}`]);
  if (r.code !== 0) throw new Error(`launchctl kickstart ${label}: ${r.out.trim()}`);
}

export async function jobInfo(label: string): Promise<{ loaded: boolean; pid: number | null; lastExit: number | null }> {
  const r = await launchctl(['print', `${domain}/${label}`]);
  if (r.code !== 0) return { loaded: false, pid: null, lastExit: null };
  const pid = /\bpid = (\d+)/.exec(r.out)?.[1];
  const exit = /last exit code = (-?\d+)/.exec(r.out)?.[1];
  return { loaded: true, pid: pid ? Number(pid) : null, lastExit: exit ? Number(exit) : null };
}

export function tailLog(label: string, lines = 40) {
  try {
    return fs.readFileSync(logFile(label), 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}
