import { spawnSync } from 'node:child_process';

// Terminal owns echo and editing. Node has no tcflush to discard even an unfinished line.
const readChoice = String.raw`
import os, select, signal, sys, termios
signal.signal(signal.SIGINT, signal.SIG_DFL)
flags = termios.tcgetattr(0)[3]
if not (flags & termios.ICANON and flags & termios.ECHO):
    sys.exit(1)
choices = sys.argv[2:]
while True:
    termios.tcflush(0, termios.TCIFLUSH)
    print(sys.argv[1], end='', file=sys.stderr, flush=True)
    line = os.read(0, 4096)
    if not line.endswith(b'\n'):
        sys.exit(1)
    answer = line[:-1].strip(b' ')
    if answer.isascii() and answer.decode() in choices and not select.select([0], [], [], .05)[0]:
        print(choices.index(answer.decode()), end='')
        break
    print('Unrecognized answer. Enter one of the listed choices.', file=sys.stderr)
`;

export async function choose(prompt: string, choices: string[]) {
  // Ctrl-C reaches both processes. Let the reader exit so the launcher can disconnect.
  const deferToReader = () => {};
  process.on('SIGINT', deferToReader);
  try {
    const result = spawnSync('python3', ['-I', '-S', '-c', readChoice, prompt, ...choices], {
      stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8',
    });
    if (result.status !== 0 || !/^\d+$/.test(result.stdout) || !choices[Number(result.stdout)]) {
      throw Error('Terminal input ended');
    }
    return choices[Number(result.stdout)];
  } finally {
    process.off('SIGINT', deferToReader);
  }
}

export async function confirm(question: string, action: string) {
  const answer = await choose(`${question} [y/n] `, ['y', 'Y', 'n', 'N']);
  if (answer === 'y' || answer === 'Y') return true;
  console.log(`${action} skipped.`);
  return false;
}
