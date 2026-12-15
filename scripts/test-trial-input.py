"""Drive the trial launcher under a PTY. Replace all provider imports before it loads."""
import os
import pty
import select
import subprocess
import time

driver = '''
import { registerHooks } from 'node:module';
const stub = `
  export class ChatGPT {
    accounts = []; active = null;
    async disconnect() { this.active = null; return true; }
    async prove() { if (this.active === null) throw Error('Sign in'); console.log('LOOKUP'); }
    async discuss() { if (this.active === null) throw Error('Sign in'); console.log('CODEX'); }
  }
  export class RejectedGrant extends Error {}
  export class PlanError extends Error {}
  export async function login(a) {
    console.log('OPEN');
    if (process.env.FAIL) throw Error('private fixture');
    a.active = 0;
    return 'Fixture';
  }
  export async function claudeStatus() { console.log('CHECK'); return 'claude.ai'; }
  export async function claudeTurn() { console.log('CLAUDE'); }
  export async function proveProposal(turn) { await turn(); }
`;
registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('../server/') || specifier === './model-proof.ts')
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
  return next(specifier, context);
}});
Object.defineProperty(process, 'platform', {value:'darwin'});
await import('./scripts/chatgpt-trial.ts');
console.log('END');
'''


def run(piped, buffered, steps, fail=False):
    master, slave = pty.openpty()
    try:
        if buffered:
            os.write(master, buffered)
        with subprocess.Popen(['node', '--import', 'tsx', '--input-type=module', '-e', driver],
                              env={'PATH': os.environ['PATH'], 'CUE_INSTANCE': 'models-trial', 'FAIL': '1' if fail else ''},
                              stdin=slave, stderr=subprocess.STDOUT, stdout=subprocess.PIPE if piped else slave) as child:
            try:
                output = child.stdout.fileno() if piped else master
                readers = [output, master] if piped else [output]
                pending = b''
                for expected, answer in steps:
                    deadline = time.monotonic() + 5
                    while expected not in pending:
                        ready = select.select(readers, [], [], max(0, deadline - time.monotonic()))[0]
                        assert ready, expected
                        # macOS waits for terminal echo to drain before entering raw mode.
                        # Echo never counts as launcher output when stdout is piped.
                        if piped and master in ready:
                            os.read(master, 4096)
                        if output not in ready:
                            continue
                        data = os.read(output, 4096)
                        assert data, expected
                        pending += data
                    before, pending = pending.split(expected, 1)
                    for marker in (b'OPEN', b'CHECK', b'CLAUDE', b'CODEX', b'LOOKUP', b'private fixture', b'Optional local Claude'):
                        assert marker not in before, marker
                    if isinstance(answer, list):
                        for chunk in answer:
                            if isinstance(chunk, float):
                                # Neither consent nor rejection before an explicit Return.
                                assert not pending and not select.select([output], [], [], chunk)[0], expected
                            else:
                                os.write(master, chunk)
                    elif answer:
                        os.write(master, answer)
                assert child.wait(timeout=3) == int(fail)
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(master)
        os.close(slave)


prompt = b'Continue with ChatGPT? [y/n] '
action = b'Type codex, lookup or skip: '
claude = b'Check the installed Claude Code login method? [y/n] '
proposal = b'Use Claude Code for one synthetic proposal? [y/n] '
invalid = (b'Unrecognized answer', None)
end = (b'END', None)
for piped in (False, True):
    for prefix in (b'\x1b[f', b'\x1b[F', b'\x1b[I', b'y\r', b'y\ry\r', b'y'):
        run(piped, prefix, [(prompt, b'n\r'), (b'ChatGPT skipped.', None), end])
    bad = [b'\x1by', b'y garbage', b'y\ry', b'yes', b'', b'y\x00', b'\x1b[y', b'\x1b[fy n',
           b'\x1b]0;y\x07', b'\x1bPqy\x1b\\', b'\x1b[200~y', b'y\x1b[201~', b'\x1b[200~y\rn\x1b[201~',
           b'\x1b[200~y\x1b[201~n', b'\x1b[200~y\r\x1b[201~', b'\x1b[f', b'\x1b[1;2y', b'y\x1b[']
    reject = [step for answer in bad for step in [(prompt, answer+b'\r'), invalid]]
    run(piped, b'\x1b[f', reject + [(prompt, b'y\r'), (b'OPEN', None), (action, b'codex!\r'), invalid,
        (action, b'codex\r'), (b'CODEX', None), (b'Optional local Claude', None), (claude, b'\r'), invalid,
        (claude, b'y\r'), (b'CHECK', None), (proposal, b'yes\r'), invalid, (proposal, b'n\r'),
        (b'Claude Code proposal skipped.', None), end])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (action, b'skip\r'), (b'ChatGPT test skipped.', None), end])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (b'Cue stopped at local sign-in listener.', None), end], fail=True)
    for chunks in ([b'y', .55, b'\r'], [b'Y', .15, b'\n'], [b' \tY ', .15, b'\r\n'],
                   [b'\x1b', .12, b'[f', .12, b'y', .2, b'\x1b[O\r'],
                   [b'\x1b[20', .1, b'0~ y', .15, b' \x1b[201~', .25, b'\r'],
                   [b'\x1b[I\x1b[fY\r\x1b[F']):
        run(piped, b'', [(prompt, chunks), (b'OPEN', None),
                          (action, [b's', .08, b'ki', .1, b'p', .1, b'\r']), (b'ChatGPT test skipped.', None), end])
    run(piped, b'y', [(prompt, b'\r'), invalid, (prompt, b'\x1b[200~ N \x1b[201~\r'), (b'ChatGPT skipped.', None), end])
print('32 launcher PTY journeys passed: Terminal and piped stdout')
