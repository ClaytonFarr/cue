"""Exercise the real consent reader under both Terminal and piped launcher output."""
import os
import pty
import select
import subprocess
import time

driver = '''
import { confirm, choose } from './scripts/trial-input.ts';
if (await confirm('Continue with ChatGPT?', 'ChatGPT')) {
  console.log('OPEN');
  console.log(await choose('Action: ', ['codex', 'lookup', '']));
}
if (await confirm('Check Claude?', 'Claude')) console.log('CHECK');
console.log('END');
'''


def run(piped, buffered, steps):
    master, slave = pty.openpty()
    try:
        if buffered:
            os.write(master, buffered)
        with subprocess.Popen(['node', '--import', 'tsx', '--input-type=module', '-e', driver],
                              stdin=slave, stdout=subprocess.PIPE if piped else slave) as child:
            try:
                output = child.stdout.fileno() if piped else master
                pending = b''
                for expected, answer in steps:
                    deadline = time.monotonic() + 5
                    while expected not in pending:
                        assert select.select([output], [], [], max(0, deadline - time.monotonic()))[0], expected
                        data = os.read(output, 4096)
                        assert data, expected
                        pending += data
                    before, pending = pending.split(expected, 1)
                    assert b'OPEN' not in before and b'CHECK' not in before, 'unexpected consent'
                    if answer:
                        os.write(master, answer)
                assert child.wait(timeout=3) == 0
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(master)
        os.close(slave)


prompt = b'Continue with ChatGPT? [y/N] '
claude = b'Check Claude? [y/N] '
for piped in (False, True):
    for prefix in (b'\x1b[f', b'\x1b[F', b'\x1b[I', b'y\r', b'y\ry\r', b'y'):
        run(piped, prefix, [(prompt, b'n\r'), (b'ChatGPT skipped.', None), (claude, b'\r'),
                            (b'Claude skipped.', None), (b'END', None)])
    run(piped, b'', [(prompt, b'\x1b[fy\r'), (b'Invalid input', None), (prompt, b'y garbage\r'),
                     (b'Invalid input', None), (prompt, b'y\ry\r'), (b'Invalid input', None),
                     (prompt, b'y\r'), (b'OPEN', None), (b'Action: ', b'codex!\r'),
                     (b'Invalid input', None), (b'Action: ', b'codex\r'), (b'codex', None),
                     (claude, b'y\r'), (b'CHECK', None), (b'END', None)])
print('14 PTY journeys passed: Terminal and piped stdout')
