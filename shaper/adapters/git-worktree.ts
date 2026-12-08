import { git, gitOk, withLock } from '../core/run.ts';
import type { DraftStore, MergeResult, Snapshot } from '../core/seams.ts';
import type { Draft } from '../core/store.ts';

/**
 * Draft store over Git: one worktree per draft, added from one repository (the live checkout),
 * snapshots as commits with Shaper-* trailers, merge-never-rebase, ship as a --no-ff merge into the base.
 */
export function gitWorktreeStore(o: { repo: string; remote?: string }): DraftStore {
  const repo = o.repo;
  const remote = o.remote ?? 'origin';
  const refresh = () => withLock('fetch', () => gitOk(repo, 'fetch', '--quiet', remote)).then(() => {});
  const changes = async (folder: string) => (await git(folder, 'status', '--porcelain')).out;

  return {
    refresh,
    changes,
    async branchExists(branch) {
      return (await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)).code === 0;
    },
    async create(d) {
      await refresh();
      const fs = await import('node:fs');
      if (fs.existsSync(d.folder)) return;
      if (await this.branchExists(d.branch)) await gitOk(repo, 'worktree', 'add', d.folder, d.branch);
      else await gitOk(repo, 'worktree', 'add', '-b', d.branch, d.folder, `${remote}/${d.base}`);
    },
    async snapshot(d, message, trailers) {
      await gitOk(d.folder, 'add', '-A');
      const conflict = /leftover conflict marker/.test((await git(d.folder, 'diff', '--cached', '--check')).out);
      const args = ['commit', '--quiet', '--allow-empty', '--no-verify', '-m', message];
      for (const [k, v] of Object.entries(trailers)) args.push('--trailer', `${k}: ${v}`);
      if (conflict) args.push('--trailer', 'Shaper-Conflict: true');
      await gitOk(d.folder, ...args);
      return { conflict };
    },
    async push(d) {
      const r = await git(d.folder, 'push', '--quiet', '-u', remote, d.branch);
      if (r.code !== 0) console.error(`[${d.id}] push failed: ${r.out}`);
      return r.code === 0;
    },
    async mergeBase(d): Promise<MergeResult> {
      await refresh();
      const m = await git(d.folder, 'merge', '--no-edit', `${remote}/${d.base}`);
      if (m.code === 0) return { ok: true, upToDate: /Already up to date/.test(m.out) };
      const files = (await git(d.folder, 'diff', '--name-only', '--diff-filter=U')).out.split('\n').filter(Boolean);
      return { ok: false, files, out: m.out };
    },
    async merging(folder) {
      return (await git(folder, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')).code === 0;
    },
    async differs(d) {
      if (await changes(d.folder)) return true;
      return (await git(d.folder, 'diff', '--quiet', `${remote}/${d.base}`, 'HEAD')).code === 1;
    },
    async conflictMarkers(d) {
      // `git diff --check` also flags whitespace; keep only conflict markers (build plan, Terms: Checks).
      return (await git(d.folder, 'diff', `${remote}/${d.base}`, '--check')).out.split('\n').filter((l) => l.includes('leftover conflict marker'));
    },
    async aheadBehind(d) {
      const r = await git(repo, 'rev-list', '--left-right', '--count', `${remote}/${d.base}...${d.branch}`);
      const [behind, ahead] = r.out.split(/\s+/).map(Number);
      return { ahead: ahead || 0, behind: behind || 0 };
    },
    mergeIntoBase(d, title) {
      // Ships and deploys take turns on the live checkout.
      return withLock('live', async () => {
        await refresh();
        await gitOk(repo, 'checkout', '--quiet', d.base);
        await gitOk(repo, 'reset', '--hard', `${remote}/${d.base}`);
        const mm = await git(repo, 'merge', '--no-ff', '-m', title, '-m', `Draft ${d.id}, branch ${d.branch}`, d.branch);
        if (mm.code !== 0) {
          await git(repo, 'merge', '--abort');
          await git(repo, 'reset', '--hard', `${remote}/${d.base}`);
          throw new Error(`Merge into ${d.base} failed: ${mm.out.slice(0, 1000)}`);
        }
        const p = await git(repo, 'push', '--quiet', remote, d.base);
        if (p.code !== 0) {
          await git(repo, 'reset', '--hard', `${remote}/${d.base}`);
          return p.out || 'push rejected';
        }
        return true as const;
      });
    },
    async remove(d) {
      const r = await git(repo, 'worktree', 'remove', d.folder);
      return r.code === 0 ? null : r.out;
    },
    async snapshots(d): Promise<Snapshot[]> {
      const fmt = '%x1e%H%x1f%s%x1f%cI%x1f%P%x1f%(trailers:key=Shaper-Message,valueonly)%x1f%(trailers:key=Shaper-Interrupted,valueonly)%x1f%(trailers:key=Shaper-Conflict,valueonly)%x1f';
      const r = await git(repo, 'log', `--format=${fmt}`, '--name-only', `${remote}/${d.base}..${d.branch}`);
      if (r.code !== 0) return [];
      return r.out
        .split('\x1e')
        .filter((s) => s.trim())
        .map((rec) => {
          const [sha, subject, at, parents, message, interrupted, conflict, files = ''] = rec.split('\x1f');
          return {
            sha: sha.trim(),
            subject,
            at,
            message: message.trim() || null,
            interrupted: interrupted.trim() === 'true',
            conflict: conflict.trim() === 'true',
            merge: parents.trim().split(' ').length > 1,
            files: files.split('\n').map((f) => f.trim()).filter(Boolean),
          };
        });
    },
  };
}
