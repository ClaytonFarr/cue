import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';
import type { Engine } from '../core/seams.ts';

/**
 * Engine: Codex app server (`codex app-server`, JSON-RPC over stdio), one process per turn.
 * Signed in with ChatGPT (`codex login`), it uses the ChatGPT plan; an API key login uses the key.
 * Our instructions go in as developer instructions. Codex's sandbox is the gate: writes only in the
 * draft folder, and no approval prompts (a denied action fails instead of asking).
 */

export const codexEngine: Engine = {
  id: 'codex',
  label: 'Codex',

  status: () =>
    new Promise((resolve) =>
      execFile('codex', ['login', 'status'], { timeout: 15_000 }, (err, out, errOut) => {
        const s = `${out}${errOut}`.trim();
        if (!err && /Logged in/i.test(s)) return resolve({ ok: true, detail: s.replace(/^Logged in using /i, '') + (/chatgpt/i.test(s) ? ' plan' : '') });
        resolve({ ok: false, detail: /ENOENT/.test(String(err)) ? 'Codex not found: install it, then run `codex login`' : 'Not signed in: run `codex login`' });
      }),
    ),

  runTurn({ folder, instructions, text, resume, signal, emit }) {
    return new Promise((resolve, reject) => {
      const p = spawn('codex', ['app-server'], { cwd: folder, stdio: ['pipe', 'pipe', 'pipe'] });
      let stderr = '';
      p.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
      let n = 0;
      const pending = new Map<number, { res: (v: any) => void; rej: (e: any) => void }>();
      const write = (m: object) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
      const call = (method: string, params: unknown) =>
        new Promise<any>((res, rej) => {
          const id = ++n;
          pending.set(id, { res, rej });
          write({ id, method, params });
        });
      let thread = resume ?? '';
      let turnId = '';
      let model = '';
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        p.kill();
        err ? reject(err) : resolve({ session: thread });
      };
      p.on('error', (e) => finish(e));
      p.on('exit', (code) => finish(new Error(`codex app-server exited (${code}): ${stderr.slice(-1000)}`)));
      const onAbort = () => (turnId ? call('turn/interrupt', { threadId: thread, turnId }).catch(() => finish()) : finish());
      signal.addEventListener('abort', onAbort, { once: true });

      readline.createInterface({ input: p.stdout }).on('line', (line) => {
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.id !== undefined && !m.method) {
          const x = pending.get(m.id);
          pending.delete(m.id);
          return m.error ? x?.rej(new Error(m.error.message ?? JSON.stringify(m.error))) : x?.res(m.result);
        }
        // Server requests (approvals, user input): our policy never asks, so decline anything that does.
        if (m.method && m.id !== undefined) return write({ id: m.id, result: { decision: 'decline' } });
        const it = m.params?.item;
        if (m.method === 'item/started' && it?.type === 'commandExecution') emit({ type: 'tool_call', id: it.id, name: 'shell', input: { command: it.command } });
        if (m.method === 'item/completed' && it) {
          if (it.type === 'agentMessage' && it.text) emit({ type: 'text', id: it.id, text: it.text });
          else if (it.type === 'reasoning') {
            const r = [...(it.summary ?? []), ...(it.content ?? [])].join('\n');
            if (r) emit({ type: 'reasoning', id: it.id, text: r });
          } else if (it.type === 'commandExecution')
            emit({ type: 'tool_result', id: it.id, output: it.aggregatedOutput ?? '', error: it.exitCode !== 0 && it.exitCode !== null });
          else if (it.type === 'fileChange') {
            emit({ type: 'tool_call', id: it.id, name: 'edit', input: { path: (it.changes ?? []).map((c: any) => c.path).join(', ') } });
            emit({ type: 'tool_result', id: it.id, output: (it.changes ?? []).map((c: any) => c.diff).join('\n'), error: it.status === 'failed' });
          } else if (it.type === 'mcpToolCall') {
            emit({ type: 'tool_call', id: it.id, name: `${it.server}.${it.tool}`, input: it.arguments });
            emit({ type: 'tool_result', id: it.id, output: JSON.stringify(it.result ?? it.error ?? ''), error: Boolean(it.error) });
          }
        }
        if (m.method === 'turn/completed') {
          const t = m.params.turn;
          if (t.status === 'failed' && !signal.aborted) finish(new Error(t.error?.message ?? 'Turn failed'));
          else finish();
        }
      });

      (async () => {
        await call('initialize', { clientInfo: { name: 'shaper', title: 'Shaper', version: '1' }, capabilities: null });
        write({ method: 'initialized' });
        const opts = { cwd: folder, approvalPolicy: 'never', sandbox: 'workspace-write', developerInstructions: instructions };
        const t = resume ? await call('thread/resume', { threadId: resume, ...opts, excludeTurns: true }) : await call('thread/start', opts);
        thread = t.thread.id;
        if (t.model && t.model !== model) emit({ type: 'model', model: (model = t.model) });
        if (signal.aborted) return finish();
        const r = await call('turn/start', { threadId: thread, input: [{ type: 'text', text, text_elements: [] }] });
        turnId = r.turn.id;
        if (signal.aborted) onAbort();
      })().catch((e) => finish(e));
    });
  },
};
