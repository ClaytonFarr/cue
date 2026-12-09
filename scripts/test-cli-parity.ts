/**
 * Parity of Cue's CLI thread changes with Amp's private calls, on the real account (docs/amp-routes.md, What should change
 * in Cue). It makes throwaway pairs, each a Space with one chat in it, a plain chat and a Puck conversation, changes one of
 * each pair through Amp's private call and the other through Cue's CLI helper (server/amp/cli.ts, `threads`), and compares
 * what Cue reads afterwards. Every thread it made is deleted at the end, also after a failure.
 *
 * Run after a change to those helpers and after each Amp CLI update: `pnpm test:cli-parity`. It needs the owner's access
 * token (AMP_API_KEY, or what `pnpm dev` reads) and uses a few cheap model turns.
 */
import { amp, newOrbChat, threadCommands as threads } from '../server/amp/cli.ts';
import { internal, startPuck } from '../server/amp/internal.ts';
import { threadSocket } from '../server/amp/threadSocket.ts';

type Kind = 'space' | 'child' | 'chat' | 'puck';
type Pair = { kind: Kind; priv: string; cli: string };
type Outcome = 'ok' | 'refused' | 'gone';

const MODEL = 'zhipuai/glm-5.3-flash';
const made: string[] = [];
let stopping = false;
/** Records a thread the run made; after Ctrl-C it is deleted at once, since cleanup may already have passed. */
const keep = (id: string) => { made.push(id); if (stopping) void internal('deleteThread', { thread: id }).catch(() => {}); };
const failures: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const outcome = (p: Promise<unknown>): Promise<Outcome> =>
  p.then((r: any) => (r && r.ok === false ? 'refused' : 'ok'), (e: any) => (e?.status === 404 ? 'gone' : 'refused'));
const priv = (method: string, params: Record<string, unknown>) => outcome(internal(method, params));

/** What Cue reads about a thread. `inSpace` is whether its Space still lists it. */
async function snapshot(id: string, space?: string) {
  const meta: any = await internal('getThreadMetadata', { thread: id, includeStartedThreads: true }).catch((e) => ({ gone: e.status === 404 }));
  if (meta.gone) return { gone: true };
  const side = await internal<{ recentThreads: any[] }>('listSidebarRecentThreads', {});
  const row = side.recentThreads.find((t) => t.id === id);
  const inSpace = space
    ? await internal<any>('getThreadMetadata', { thread: space, includeStartedThreads: true }).then((m) => (m.startedThreads ?? []).some((t: any) => t.threadID === id), () => null)
    : undefined;
  return { gone: false, title: meta.title ?? null, archived: Boolean(meta.archived), pinned: Boolean(meta.pinned), labels: [...(meta.labels ?? [])].sort(),
    startedThreads: (meta.startedThreads ?? []).length, startedBy: Boolean(meta.createdByThreadID), inSidebar: Boolean(row), unread: row?.hasUnreadMessages ?? null, inSpace };
}

/**
 * Amp's reads lag a change by a few seconds (a rename showed in metadata after 2-10 s, both ways, O 2026-12-09), so a
 * pair counts as different only when it still differs after 30 s.
 */
async function compare(step: string, pairs: Pair[], spaces: Record<string, string>, skip: Partial<Record<Kind, string[]>> = {}) {
  for (const p of pairs) {
    let diffs: string[] = [];
    for (let i = 0; i < 10; i++) {
      await sleep(3000);
      const [a, b]: any[] = await Promise.all([snapshot(p.priv, spaces[p.priv]), snapshot(p.cli, spaces[p.cli])]);
      diffs = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !skip[p.kind]?.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
        .map((k) => `${step}, ${p.kind}: ${k} is ${JSON.stringify(a[k])} by the private call, ${JSON.stringify(b[k])} by the CLI`);
      if (!diffs.length) break;
    }
    failures.push(...diffs);
  }
}

async function act(step: string, pairs: Pair[], expect: Record<Kind, [Outcome, Outcome]>, privCall: (id: string) => Promise<Outcome>, cliCall: (id: string) => Promise<unknown>) {
  for (const p of pairs) {
    const got: [Outcome, Outcome] = [await privCall(p.priv), await outcome(cliCall(p.cli))];
    const want = expect[p.kind];
    if (got[0] !== want[0] || got[1] !== want[1]) failures.push(`${step}, ${p.kind}: private ${got[0]} and CLI ${got[1]}, expected ${want[0]} and ${want[1]}`);
  }
}

async function waitForReplies(ids: string[], puckIDs: Set<string>) {
  // An orb takes a minute or more to start, so wait up to 4 minutes for every first reply.
  let waiting = ids;
  for (let i = 0; i < 80 && waiting.length; i++) {
    await sleep(3000);
    // listThreads' messageCount lags and leaves out Puck, so each thread's own messages decide.
    const counts = await Promise.all(waiting.map((id) => internal<{ messages: any[] }>('getThreadMessagesPage', { thread: id, fromIndex: 0, limit: 5 }).then((r) => r.messages.length, () => 0)));
    // Amp titles a new chat itself after its first reply; a rename before that is overwritten (O 2026-12-09), so wait for it.
    const titled = await Promise.all(waiting.map((id) => internal<any>('getThreadMetadata', { thread: id, includeStartedThreads: false }).then((m) => Boolean(m.title) || puckIDs.has(id), () => false)));
    waiting = waiting.filter((_, n) => counts[n] < 2 || !titled[n]);
  }
  if (waiting.length) throw new Error(`No reply within 4 minutes from ${waiting.join(', ')}`);
}

async function setup() {
  const space = async (name: string) => {
    const out = JSON.parse(await amp(['spaces', 'create', `cue-parity ${name} (throwaway)`, '--shared-with', 'only-me', '--json']));
    keep(out.threadID);
    return out.threadID as string;
  };
  const chat = async (spaceID?: string) => {
    const id = await newOrbChat('Parity test. Reply with the single word OK.', { model: MODEL, space: spaceID });
    keep(id);
    return id;
  };
  const puck = async () => {
    const id = await startPuck();
    keep(id);
    // The CLI refuses to rename an empty thread, so each Puck conversation gets one message first.
    await threadSocket(id).call((s: any) => s.sendBlocks([{ type: 'text', text: 'Parity test. Reply with the single word OK.' }], 'puck', {}));
    return id;
  };
  const [sa, sb] = [await space('A'), await space('B')];
  const pairs: Pair[] = [
    { kind: 'space', priv: sa, cli: sb },
    { kind: 'child', priv: await chat(sa), cli: await chat(sb) },
    { kind: 'chat', priv: await chat(), cli: await chat() },
    { kind: 'puck', priv: await puck(), cli: await puck() },
  ];
  await waitForReplies(made.filter((id) => id !== sa && id !== sb), new Set([pairs[3].priv, pairs[3].cli]));
  const spaces = { [pairs[1].priv]: sa, [pairs[1].cli]: sb };
  return { pairs, spaces };
}

async function run() {
  const { pairs, spaces } = await setup();
  const all = (o: Outcome): Record<Kind, [Outcome, Outcome]> => ({ space: [o, o], child: [o, o], chat: [o, o], puck: [o, o] });
  const notSpaces = pairs.filter((p) => p.kind !== 'space');
  const space = pairs.filter((p) => p.kind === 'space');

  // The same title on both, so the titles compare too. A leading "-" checks the CLI's `--`.
  const title = '-cue-parity renamed';
  await act('rename', pairs, { ...all('ok'), space: ['refused', 'refused'] }, (id) => priv('updateThread', { thread: id, title }), (id) => threads.rename(id, title));
  await compare('rename', pairs, spaces, { space: ['title'] });
  // Known difference: the CLI labels a Space, which the private call refuses.
  await act('label', pairs, { ...all('ok'), space: ['refused', 'ok'] }, (id) => priv('updateThread', { thread: id, labels: { add: ['cue-parity'] } }), (id) => threads.label(id, 'cue-parity'));
  await compare('label', pairs, spaces, { space: ['title', 'labels'] });
  for (const [group, name] of [[notSpaces, 'chats'], [space, 'Spaces']] as const) {
    await act(`archive ${name}`, group, all('ok'), (id) => priv('archiveThread', { thread: id, archived: true }), (id) => threads.archive(id));
    await compare(`archive ${name}`, pairs, spaces, { space: ['title', 'labels'] });
    await act(`unarchive ${name}`, group, all('ok'), (id) => priv('archiveThread', { thread: id, archived: false }), (id) => threads.unarchive(id));
    await compare(`unarchive ${name}`, pairs, spaces, { space: ['title', 'labels'] });
  }
  // Spaces first, so their chats show what deleting a Space leaves.
  await act('delete Spaces', space, all('ok'), (id) => priv('deleteThread', { thread: id }), (id) => threads.remove(id));
  await compare('delete Spaces', pairs, spaces, { space: ['title', 'labels'], child: ['inSpace'] });
  await act('delete', notSpaces, all('ok'), (id) => priv('deleteThread', { thread: id }), (id) => threads.remove(id));
  await compare('delete', pairs, spaces);
  // A thread that is gone: every change answers 404, except delete, which reports success.
  const gone = pairs[2].cli;
  for (const [name, call] of [['archive', () => threads.archive(gone)], ['unarchive', () => threads.unarchive(gone)], ['rename', () => threads.rename(gone, 'x')], ['label', () => threads.label(gone, 'x')]] as const) {
    const o = await outcome(call());
    if (o !== 'gone') failures.push(`${name} on a deleted thread: ${o}, expected gone (404)`);
  }
  if ((await outcome(threads.remove(gone))) !== 'ok') failures.push('delete on a deleted thread: expected the CLI to report success');
}

let crashed: unknown = null;
// Ctrl-C still deletes what the run made.
process.once('SIGINT', () => { stopping = true; crashed = new Error('interrupted'); void cleanup().then(() => process.exit(130)); });
async function cleanup() {
  for (const id of made) await internal('deleteThread', { thread: id }).catch(() => {});
  const left: string[] = [];
  for (const id of made) if (!(await internal('getThreadMetadata', { thread: id, includeStartedThreads: false }).then(() => false, (e) => e.status === 404))) left.push(id);
  if (left.length) failures.push(`not deleted (or not confirmed gone): ${left.join(', ')}`);
  else console.log(`cleanup: all ${made.length} throwaway threads are gone`);
}
try {
  await run();
} catch (e) {
  crashed = e;
} finally {
  await cleanup();
}
if (crashed) failures.push(`stopped: ${(crashed as Error).message ?? crashed}`);
console.log(failures.length ? `FAIL\n${failures.map((f) => `- ${f}`).join('\n')}` : 'cli parity: ok');
process.exit(failures.length ? 1 : 0);
