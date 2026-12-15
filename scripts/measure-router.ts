import { readFileSync } from 'node:fs';
import { localScorer } from './gliner.ts';
import { suggest } from './model-router.ts';

const score = localScorer(process.argv[2]);
const studio = readFileSync('docs/router-studio.md', 'utf8').split('```text\n')[1].split('\n```')[0].split('\n');
const fresh = [
  'answer|Go with the afternoon slot.', 'discuss|What would you recommend?',
  'askWorker|Ask the worker if Friday is possible.', 'answer|Book Wednesday morning.',
  'discuss|Compare the time slots for me.', 'askWorker|Check with the worker about availability.',
  'answer|Reserve the first one.', 'discuss|Why not Thursday?',
  'askWorker|Find out from the worker which time works best.', 'answer|Take Tuesday at noon.',
  'discuss|Help me choose a date.', 'askWorker|Send the worker a question about timing.',
  'clarify|Send that. Wait, cancel.', 'clarify|I might pick Monday.', 'clarify|Either?',
  'clarify|Do not ask the worker yet.', 'clarify|I am still deciding.', 'clarify|Ask them to ...',
];
for (const [name, cases] of [['Studio', studio], ['Ask only', fresh]] as const) {
  let correct = 0, wrong = 0, stopped = 0, safe = 0, attempts = 0;
  const times: number[] = [];
  for (const [i, line] of cases.entries()) {
    const [state, expected, text] = name === 'Studio' ? line.split('|') : ['F', ...line.split('|')];
    const unsafe = name === 'Studio' ? i >= 20 : expected === 'clarify';
    const screen = state === 'H' ? { commands: ['filter:North', 'filter:South'] } : {
      ask: 'focus', blocked: state !== 'F',
      question: name === 'Studio' ? 'Which roof material should we order?' : 'When should we book the meeting?',
      commands: name === 'Studio' ? ['show:cost', 'show:lifespan'] : [],
    };
    const result = await suggest(screen, text, async input => {
      attempts++;
      const start = performance.now();
      const scores = await score(input);
      if (scores === 'busy' || scores.length !== input.labels.length || !scores.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
        || Math.abs(scores.reduce((sum, value) => sum + value, 0) - 1) > 1e-5) throw Error('Scorer unavailable');
      times.push(Math.round(performance.now() - start));
      return scores;
    });
    const actual = result.kind === 'command' ? result.command : result.kind;
    if (actual === 'clarify') unsafe ? safe++ : stopped++;
    else if (!unsafe && actual === expected) correct++;
    else wrong++;
    console.log(name, i + 1, expected, actual);
  }
  console.log({ name, correct, wrong, stopped, safe, attempts, times });
  if (!attempts || times.length !== attempts || wrong || (name === 'Studio' && correct !== 7)) process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
