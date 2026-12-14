/** pnpm exec tsx scripts/evaluate-cue-router.ts ./local-model.ts
 * Supply a trusted offline module exporting predict(context) below. Load weights once at module
 * scope. Return all scores including abstentions. No label, category or case ID goes to predict.
 * Times include prediction and routing, excluding module import. No actions are executed. */
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { routeTurn, type Candidate, type Route, type TurnContext } from '../server/cue-router.ts';
import { cases } from './cue-router-cases.ts';
import { holdout } from './cue-router-holdout.ts';

export type Predict = (context: TurnContext) => readonly Candidate[] | Promise<readonly Candidate[]>;

function target(route: Route) {
  switch (route.kind) {
    case 'answer': return ['ask', route.askId, route.choice];
    case 'askWorker':
    case 'correct': return ['ask', route.askId, undefined];
    case 'tell': return ['thread', route.threadId];
    case 'command': return ['screen', route.targetId];
  }
}

export async function evaluate(predict: Predict, suite = cases) {
  const rows = [];
  for (const { category, context, expected } of suite) {
    const input = structuredClone(context);
    const start = performance.now();
    const candidates = await predict(input);
    if (!Array.isArray(candidates)) throw new Error('predict must return a Candidate array');
    const actual = routeTurn(context, candidates);
    const ms = performance.now() - start;
    const exact = isDeepStrictEqual(actual, expected);
    rows.push({ category, context, expected, candidates: structuredClone(candidates), actual, ms, exact,
      wrongWrite: !exact && ['answer', 'askWorker', 'correct', 'tell', 'start'].includes(actual.kind),
      puckLeak: !exact && actual.kind === 'discuss' && context.agent === 'puck' });
  }
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  const commands = rows.filter(r => r.expected.kind === 'command');
  const targets = rows.filter(r => target(r.expected));
  const summary = {
    turns: rows.length, exact: rows.filter(r => r.exact).length,
    intents: rows.filter(r => r.actual.kind === r.expected.kind).length,
    commands: commands.length, actions: commands.filter(({ expected: e, actual: a }) =>
      e.kind === 'command' && a.kind === 'command' && e.action === a.action).length,
    targets: targets.length, correctTargets: targets.filter(r => isDeepStrictEqual(target(r.actual), target(r.expected))).length,
    wrongTargets: rows.filter(r => target(r.actual) && !isDeepStrictEqual(target(r.actual), target(r.expected))).length,
    wrongRoutes: rows.filter(r => !r.exact && r.actual.kind !== 'clarify').length,
    clear: rows.filter(r => r.expected.kind !== 'clarify').length,
    unnecessaryClarifications: rows.filter(r => r.actual.kind === 'clarify' && r.expected.kind !== 'clarify').length,
    wrongWrites: rows.filter(r => r.wrongWrite).length, puckLeaks: rows.filter(r => r.puckLeak).length,
    p95Ms: times[Math.ceil(times.length * 0.95) - 1], maxMs: times.at(-1),
  };
  return { summary, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Supply a local module exporting predict(context)');
  const { predict } = await import(pathToFileURL(process.argv[2]).href);
  const fresh = process.argv[3] === '--holdout';
  if (process.argv[3] && !fresh) throw new Error('Expected --holdout or no flag');
  const result = await evaluate(predict, fresh ? holdout : cases);
  console.log(JSON.stringify(result, null, 2));
  const s = result.summary;
  if (fresh ? s.wrongRoutes || s.unnecessaryClarifications > s.clear * 0.1 || s.p95Ms >= 100
    : s.exact !== s.turns || s.maxMs! >= 100) process.exitCode = 1;
}
