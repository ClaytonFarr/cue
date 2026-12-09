import path from 'node:path';
import { INSTANCE, PATHS } from '../../server/config.ts';
import { jobInfo, jobPath, LABEL_PREFIX, startJob, stopJob, tailLog } from '../../server/supervisor.ts';
import { run, tail } from '../core/run.ts';
import type { Host, PreviewTarget } from '../core/seams.ts';
import type { Draft } from '../core/store.ts';
import { deployNow } from '../../server/deploy.ts';

/** Preview seam, local: the draft's own server with Vite hot reload, a launchd job, behind /preview/<id>/. */
const label = (d: Draft) => `${LABEL_PREFIX}.preview.${d.id}`;
const base = (d: Draft) => `/preview/${d.id}/`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function healthy(d: Draft) {
  try {
    const r = await fetch(`http://127.0.0.1:${d.port}${base(d)}api/health`, { signal: AbortSignal.timeout(1000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function install(folder: string) {
  const i = await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], folder);
  if (i.code !== 0) throw new Error(`Install failed: ${tail(i.out, 1500)}`);
}

export const localPreview: PreviewTarget = {
  prepare: install,
  path: base,
  async alive(d) {
    return (await jobInfo(label(d))).loaded && (await healthy(d));
  },
  async start(d) {
    try {
      await startJob({
        label: label(d),
        program: path.join(d.folder, 'node_modules/.bin/tsx'),
        args: ['server/main.ts'],
        cwd: d.folder,
        env: {
          PATH: jobPath(),
          HOME: process.env.HOME ?? '',
          CUE_MODE: 'preview',
          PORT: String(d.port),
          CUE_BASE: base(d),
          CUE_DRAFT_ID: d.id,
          CUE_HOME: PATHS.home,
          ...(INSTANCE && { CUE_INSTANCE: INSTANCE }),
        },
        keepAlive: 'crash',
      });
    } catch (e: any) {
      return { ok: false, error: e.message };
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 60_000) {
      if (await healthy(d)) return { ok: true, ms: Date.now() - t0 };
      await sleep(300);
    }
    return { ok: false, error: tailLog(label(d), 30) || 'The preview did not answer within 60 s' };
  },
  stop: (d) => stopJob(label(d)),
};

/** Host seam, local: checks are install, typecheck and build; deploy is a local build of main, reloaded in place. */
export const localHost: Host = {
  async checks(folder) {
    const steps: [string[], Record<string, string>][] = [
      [['install', '--frozen-lockfile', '--prefer-offline'], {}],
      [['run', 'check'], {}],
      [['run', 'build'], { CUE_BUILD_OUT: path.join(folder, 'dist/check') }],
    ];
    for (const [args, env] of steps) {
      const r = await run('pnpm', args, folder, env);
      if (r.code !== 0) return { ok: false, out: `$ pnpm ${args.join(' ')}\n${r.out}` };
    }
    return { ok: true, out: '' };
  },
  deploy: () => deployNow(),
};
