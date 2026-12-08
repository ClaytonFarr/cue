import fs from 'node:fs';
import path from 'node:path';

/** Our permission gates (docs/build-plan.md, "Agent design"), shared by the engines that ask us per tool call. */

const FORBIDDEN_GIT = /\bgit\s+(?:-C\s+\S+\s+)?(rebase|reset|push|checkout|switch|worktree|branch\s+-[dDmM]|commit\s+[^|;&]*--amend|filter-branch|update-ref)\b/;

/** Null when allowed, or the reason to deny. */
export function gate(o: { folder: string; protectedDirs: string[]; tool: string; input: Record<string, unknown> }): string | null {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  const roots = [...new Set([o.folder, real(o.folder)])];
  const inside = (p: string) => {
    const abs = path.resolve(o.folder, p);
    const full = path.join(real(path.dirname(abs)), path.basename(abs));
    return [abs, full].some((x) => roots.some((r) => x === r || x.startsWith(r + path.sep)));
  };
  for (const k of ['file_path', 'notebook_path', 'path']) {
    const p = o.input[k];
    if (typeof p === 'string' && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(o.tool) && !inside(p)) return `Writes are allowed only inside the draft folder (${o.folder}).`;
  }
  const cmd = typeof o.input.command === 'string' ? o.input.command : '';
  if (cmd) {
    if (FORBIDDEN_GIT.test(cmd)) return 'The client owns snapshots, merges and pushes: no git rebase, reset, push, checkout, switch, amend or branch changes.';
    for (const d of o.protectedDirs) if (cmd.includes(d)) return `Never touch ${d}.`;
  }
  return null;
}
