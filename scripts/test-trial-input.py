"""Drive the trial launcher under a PTY. Replace all provider imports before it loads."""
import fcntl
import os
import pty
import select
import subprocess
import termios
import time

driver = '''
import { registerHooks } from 'node:module';
const stub = `
  export class ChatGPT {
    constructor() { if (process.argv.length > 2) throw Error('unexpected profile access'); }
    accounts = []; active = null;
    async disconnect() { if (process.env.FAIL === 'cleanup') throw Error('private fixture'); this.active = null; return true; }
    async prove() { if (this.active === null) throw Error('Sign in'); console.log('LOOKUP'); }
    async discuss(text, propose, signal, selected) {
      if (this.active === null) throw Error('Sign in');
      selected('gpt-6.2-sol');
      console.log('CODEX');
      if (process.env.FAIL === 'tool') throw new CodexError('Codex turn failed: unexpected tool');
    }
  }
  export class CodexError extends Error {}
  export class ProofError extends Error {}
  export class RejectedGrant extends Error {}
  export class PlanError extends Error {}
  export async function login(a) {
    console.log('OPEN');
    if (process.env.FAIL === 'login') throw Error('private fixture');
    a.active = 0;
    return 'Fixture';
  }
  export async function claudeStatus() { console.log('CHECK'); return process.env.FAIL === 'signed-out' ? 'signed-out' : 'claude.ai'; }
  export async function claudeTurn(text, propose, signal, stage) {
    console.log('CLAUDE');
    stage('account and billing check');
    if (process.env.FAIL === 'billing') throw Error('private fixture');
  }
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


def control_terminal():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def run(piped, buffered, steps, fail=False, interrupt=False, args=()):
    master, slave = pty.openpty()
    try:
        if buffered:
            os.write(master, buffered)
        with subprocess.Popen(['node', '--import', 'tsx', '--input-type=module', '-e', driver, '--', 'trial', *args],
                              preexec_fn=control_terminal if interrupt else None,
                              env={'PATH': os.environ['PATH'], 'CUE_INSTANCE': 'models-trial', 'FAIL': fail or ''},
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
                        flags = termios.tcgetattr(slave)[3]
                        assert flags & termios.ICANON and flags & termios.ECHO
                        os.write(master, answer[0])
                        assert select.select([master], [], [], 1)[0]
                        assert os.read(master, 4096).endswith(answer[0])
                        assert not pending and not select.select([output], [], [], .15)[0], expected
                        os.write(master, answer[1])
                    elif answer:
                        os.write(master, answer)
                assert child.wait(timeout=3) == int(bool((fail and fail != 'signed-out') or interrupt))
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
offer = (b'Optional local Claude', None)
decline = [offer, (claude, b'n\r'), end]
for piped in (False, True):
    only = ['--claude-only']
    checked = [offer, (claude, b'y\r'), (b'CHECK', None)]
    accepted = [*checked, (b'Commercial Terms', None), (proposal, b'y\r'), (b'CLAUDE', None)]
    run(piped, b'', decline, args=only)
    run(piped, b'', [*checked, (proposal, b'n\r'), end], args=only)
    run(piped, b'', [*checked, (proposal, b'\x03'), end], interrupt=True, args=only)
    run(piped, b'', [*checked, (b'No Claude request.', None), end], fail='signed-out', args=only)
    run(piped, b'', [*accepted, (b'Claude Code passed.', None), end], args=only)
    run(piped, b'', [*accepted, (b'Cue stopped at Claude Code account and billing check.', None),
                     (b'No fallback request was sent.', None), end], fail='billing', args=only)
    run(piped, b'', [(b'Unexpected trial arguments.', None), end], fail='args', args=[*only, 'extra'])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (action, b'\x03'), (b'Cue stopped at test selection.', None),
                     (b'Disconnected locally.', None), (b'Disconnected profiles refused requests', None), end], interrupt=True)
    for prefix in (b'\x1b[f', b'\x1b[F', b'\x1b[I', b'y\r', b'y\ry\r', b'y'):
        run(piped, prefix, [(prompt, b'n\r'), (b'ChatGPT skipped.', None), *decline])
    bad = [b'\x1by', b'y garbage', b'y\ry', b'yes', b'', b'y\x00', b'\x1b[y', b'\x1b[fy n',
           b'\x1b]0;y\x07', b'\x1bPqy\x1b\\', b'\x1b[200~y', b'y\x1b[201~', b'\x1b[200~y\rn\x1b[201~',
           b'\x1b[200~y\x1b[201~n', b'\x1b[200~y\r\x1b[201~', b'\x1b[f', b'\x1b[1;2y', b'y\x1b[']
    reject = [step for answer in bad for step in [(prompt, answer+b'\r'), invalid]]
    run(piped, b'\x1b[f', reject + [(prompt, b'y\r'), (b'OPEN', None), (action, b'codex!\r'), invalid,
        (action, b'codex\r'), (b'CODEX', None), (b'Optional local Claude', None), (claude, b'\r'), invalid,
        (claude, b'y\r'), (b'CHECK', None), (proposal, b'yes\r'), invalid, (proposal, b'n\r'),
        (b'Claude Code proposal skipped.', None), end])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (action, b'skip\r'), (b'ChatGPT test skipped.', None), *decline])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (b'Cue stopped at local sign-in listener.', None), *decline], fail='login')
    failed = [(prompt, b'y\r'), (b'OPEN', None), (action, b'codex\r'),
              (b'Selected listed Codex model: gpt-6.2-sol', None), (b'CODEX', None),
              (b'Codex turn failed: unexpected tool', None), (b'Disconnected locally.', None),
              (b'Disconnected profiles refused requests', None), (b'ChatGPT did not complete', None), offer]
    run(piped, b'', failed + [(claude, b'n\r'), end], fail='tool')
    run(piped, b'', failed + [(claude, b'y\r'), (b'CHECK', None), (proposal, b'y\r'), (b'CLAUDE', None), end], fail='tool')
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (action, b'skip\r'), (b'Cue stopped at ChatGPT disconnect.', None), end], fail='cleanup')
    for chunks in ([b'y', b'\r'], [b'Y', b'\n'], [b' Y ', b'\r'], [b'n', b'\x7fy\r']):
        run(piped, b'', [(prompt, chunks), (b'OPEN', None),
                          (action, [b's', b'kip\r']), (b'ChatGPT test skipped.', None), *decline])
    run(piped, b'y', [(prompt, b'\r'), invalid, (prompt, b' N \r'), (b'ChatGPT skipped.', None), *decline])
    run(piped, b'', [(prompt, b'y\r'), (b'OPEN', None), (action, b'lookup\r'), (b'LOOKUP', None),
                     (b'Optional local Claude', None), (claude, b'y\r'), (b'CHECK', None),
                     (proposal, b'y\r'), (b'CLAUDE', None), end])
    run(piped, b'', [(prompt, b'\x04'), (b'Cue stopped at ChatGPT consent.', None), end], fail='eof')
print('54 launcher PTY journeys passed: Terminal and piped stdout')
