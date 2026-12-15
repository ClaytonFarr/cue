// Only recognize complete reports at the edges. Never search a control payload for a choice.
function parseLine(line: string) {
  const edges = /^(?:[ \t]|\x1b\[[fFIO])+|(?:[ \t]|\x1b\[[fFIO])+$/g;
  const input = line.replace(edges, '');
  const match = /^([^\r\n]+)(?:\r\n|\r|\n)$/.exec(input);
  if (!match) return;
  const value = match[1].replace(edges, '');
  const paste = /^\x1b\[200~[ \t]*([a-zA-Z0-9]+)[ \t]*\x1b\[201~$/.exec(value);
  return paste ? paste[1] : value;
}

/** Drain typeahead before each prompt. Read bytes identically with Terminal or piped stdout. */
export async function choose(prompt: string, choices: string[]) {
  const input = process.stdin;
  const raw = input.isRaw;
  input.setRawMode(true);
  try {
    return await new Promise<string>((resolve, reject) => {
      let ready = false, line = '', discarded = false;
      let timer = setTimeout(ask, 100);
      function ask() {
        if (discarded) process.stdout.write('Buffered input ignored. Enter a fresh answer.\r\n');
        discarded = false;
        line = '';
        process.stdout.write(prompt);
        ready = true;
      }
      function stop() {
        clearTimeout(timer);
        input.off('data', read).off('end', cancel).off('error', cancel);
      }
      function cancel() {
        stop();
        reject(Error('Terminal input ended'));
      }
      function read(data: Buffer) {
        if (data.includes(3) || data.includes(4)) return cancel();
        if (!ready) {
          discarded = true;
          timer.refresh();
          return;
        }
        if (line.length < 64) line += data.subarray(0, 64).toString('latin1');
        if (!/[\r\n]/.test(line) && !data.includes(13) && !data.includes(10)) return;
        clearTimeout(timer);
        // A multiline paste can arrive in several chunks. Reject the whole answer.
        timer = setTimeout(() => {
          const answer = line.length < 64 && parseLine(line);
          if (answer && choices.includes(answer)) {
            stop();
            process.stdout.write(answer + '\r\n');
            resolve(answer);
          } else {
            process.stdout.write('\r\nUnrecognized answer. Enter one of the listed choices.\r\n');
            ready = false;
            timer = setTimeout(ask, 100);
          }
        }, 50);
      }
      input.on('data', read).once('end', cancel).once('error', cancel).resume();
    });
  } finally {
    input.pause();
    input.setRawMode(raw);
  }
}

export async function confirm(question: string, action: string) {
  const answer = await choose(`${question} [y/n] `, ['y', 'Y', 'n', 'N']);
  if (answer === 'y' || answer === 'Y') return true;
  console.log(`${action} skipped.`);
  return false;
}
