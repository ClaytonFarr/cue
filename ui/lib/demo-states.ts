/**
 * Demo states (developer only): push the page into one state, such as signed out, a failed check or many asks, so it
 * can be judged on purpose. A state overrides Sample Data; no API calls reach the helper. It lasts for this tab
 * until Exit (sessionStorage).
 *
 * Shown in the developer preview, and in the live Cue only with `"developer": true` in the helper's settings.json.
 * Other areas add their states to DEMO_STATES: a group, a label, and the answers they need.
 */
import { sampleAnswer, sampleCue, sampleOn, setSample, type SampleFocus, type SampleLevel } from './sample-data.ts';
import type { call } from './voice.svelte.ts';

export type DemoAnswer = 'hang' | { status: number; body: unknown; delay?: number };
export type DemoState = {
  id: string;
  group: string;
  label: string;
  /** Answer for one call, or undefined to use Sample Data. */
  answer?: (path: string, method: string) => DemoAnswer | undefined;
  /** The page's own connection screens: shown without asking the helper. */
  connection?: 'reconnecting' | 'failed';
  /** With Sample Data on, the sample world this state's asks come from (the default: a normal day). */
  level?: SampleLevel;
  /** A call shown in Talk mode, without a microphone or the voice process: End and Mute work, nothing is heard or sent. */
  call?: Partial<Pick<typeof call, 'state' | 'downloading' | 'download' | 'firstRun' | 'micPrompt' | 'lines' | 'error' | 'target' | 'thread' | 'focus'>>;
};

const KEY = 'cue:demo', DEV = 'cue:demo-dev';
const ok = (body: unknown, delay?: number) => ({ status: 200, body, delay });
const fail = (status: number, body: unknown, delay?: number) => ({ status, body, delay });

/**
 * Saved asks from the sample world at this level, and a check that finds nothing new; `checked` 0 is a new account,
 * whose record is empty.
 */
const EMPTY = { generation: 'demo', deck: [], record: { revision: 0, subjects: [], asks: [], priorities: [], visits: [], directions: [] }, staleSources: [], unavailable: { asks: [], visits: [], subjects: [] } };
const data = (level: SampleLevel, checked = 3) => (path: string) =>
  path === 'cue' ? ok(checked === 0 ? EMPTY : sampleCue(level)) : path === 'cue/catch-up' ? ok({ read: 0, asks: [], skipped: [], checked, waiting: 0, first: false })
    : path === 'cue/directions' ? ok({ enabled: false, directions: [] }) : undefined;

/** The latest Work list the helper sent, so Show Schedules can put sample schedules on work the person can see. */
let lastSidebar: any = undefined;
let sidebarSeen: (() => void)[] = [];
/** Every Work read, answered or failed (null), so a waiting Show Schedules always settles. */
export function noteRead(path: string, body: unknown) { if (path !== 'sidebar') return; lastSidebar = body; for (const f of sidebarSeen.splice(0)) f(); }
const sidebarRead = () => lastSidebar !== undefined ? Promise.resolve(lastSidebar) : new Promise<any>(r => sidebarSeen.push(() => r(lastSidebar)));
/** Three sample schedules: on two chats and one Space from the Work list (one paused, one whose last run failed). */
async function sampleSchedules() {
  const w = await sidebarRead();
  const items: any[] = w ? [...(w.pinned ?? []), ...(w.projects ?? []).flatMap((p: any) => [...(p.chats ?? []), ...(p.spaces ?? [])]), ...(w.spaces ?? []), ...(w.recent ?? [])] : [];
  const chats = items.filter(i => i.kind === 'chat'), space = items.find(i => i.kind === 'space');
  const at = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
  // Amp's shape: every schedule wakes one thread; a Space's own thread has no `spaceId` (that is for threads inside one).
  const make = (i: number, t: any, s: Partial<Record<string, unknown>>) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, title: `Sample schedule ${i}`, schedule: 'Weekdays, 8:00 AM', enabled: true, disabledReason: null,
    nextRunAt: at(1, 8), lastRunAt: at(0, 8), lastRunError: null, threadId: t.id, threadTitle: t.title, spaceId: null,
    prompt: 'Sample data for a demo state. Nothing here is a real schedule.', ...s });
  return [
    ...(chats[0] ? [make(1, chats[0], {})] : []),
    ...(chats[1] ? [make(2, chats[1], { schedule: 'Mondays, 9:00 AM', enabled: false, disabledReason: 'user-paused', nextRunAt: null })] : []),
    ...(space ? [make(3, space, { schedule: 'Fridays, 3:00 PM', lastRunError: 'The run stopped before it finished.' })] : []),
  ];
}

/** Sample schedules as the helper's answers: the list, or one schedule by ID (404 for any other). */
function scheduleAnswer(p: string): DemoAnswer | undefined {
  if (p === 'automations') return ok(sampleSchedules());
  if (!p.startsWith('automations/')) return undefined;
  return { status: 200, body: sampleSchedules().then(l => l.find(a => `automations/${a.id}` === p) ?? Promise.reject(Object.assign(new Error('Schedule not found'), { status: 404 }))) };
}

/** Amp's device sign-in, as the helper returns it (server/sign-in.ts); the link opens Amp's real page with a made-up code. */
const SIGN_IN = ok({ url: 'https://ampcode.com/auth/cli/device?user_code=K7P-4QX-2MD', code: 'K7P-4QX-2MD' });

// The preview's own asks (server/preview.ts), so a minimized call on Home and on an ask matches the page.
// The preview fixture's own project IDs (server/preview.ts), so a demo call shows the same colours as the page.
const PREVIEW_ASKS = [{ id: 'ask-pricing', project: { id: '11111111-1111-4111-8111-111111111111', name: 'Product' }, title: 'Annual Pricing', question: 'Change checkout before the launch?', show: '| Plan | Checkout | Launch draft |\n| --- | --- | --- |\n| Monthly | $25 | $29 |\n| Annual | $249 | $290 |' }, { id: 'ask-research', project: { id: '31111111-1111-4111-8111-111111111111', name: 'Studio' }, title: 'Buyer Research', question: 'Which buyer group should the next interviews cover?' }, { id: 'ask-comments', project: { id: '41111111-1111-4111-8111-111111111111', name: 'Field Notes' }, title: 'Private Reviewer Comments', question: 'Include private reviewer comments in the export?' }];
const TALK_LINES = [{ who: 'you' as const, text: 'Hello, are you there?', at: 1 }, { who: 'puck' as const, text: "I'm here. What do you need?", at: 2 }];

export const DEMO_STATES: DemoState[] = [
  { id: 'opening', group: 'Startup and Sign-In', label: 'Opening', answer: p => p === 'settings' || p === 'signed-in' ? 'hang' : undefined },
  { id: 'slow', group: 'Startup and Sign-In', label: 'Slow Open', level: 'few', answer: p => p === 'settings' ? ok({}, 3000) : p === 'cue' ? ok(sampleCue('few'), 2500) : p === 'cue/catch-up' ? ok({ read: 0, asks: [], skipped: [], checked: 3, waiting: 0, first: false }, 6000) : data('few')(p) },
  { id: 'signedout', group: 'Startup and Sign-In', label: 'Signed Out', answer: p => p === 'sign-in' ? SIGN_IN : fail(503, { error: 'Not signed in (demo)', code: 'AMP_SIGNED_OUT' }) },
  { id: 'signin-terminal', group: 'Startup and Sign-In', label: "Sign-In Didn't Open", answer: p => p === 'sign-in' ? fail(502, { error: 'No sign-in link (demo)' }) : fail(503, { error: 'Not signed in (demo)', code: 'AMP_SIGNED_OUT' }) },
  { id: 'signin', group: 'Startup and Sign-In', label: 'Sign-In Refused', answer: () => fail(403, { error: 'Owner not confirmed (demo)' }) },
  { id: 'unavailable', group: 'Startup and Sign-In', label: "Asks Didn't Open", answer: p => p === 'cue' ? fail(500, { error: 'Saved work unavailable (demo)' }) : undefined },
  { id: 'checking', group: 'Home and Catch-Up', label: 'Checking', level: 'few', answer: p => p === 'cue/catch-up' ? 'hang' : data('few')(p) },
  { id: 'check-failed', group: 'Home and Catch-Up', label: 'Check Failed', level: 'few', answer: p => p === 'cue/catch-up' ? fail(502, { error: 'Check failed (demo)' }, 800) : data('few')(p) },
  { id: 'check-failed-empty', group: 'Home and Catch-Up', label: 'Check Failed, No Asks', level: 'none', answer: p => p === 'cue/catch-up' ? fail(502, { error: 'Check failed (demo)' }, 800) : data('none')(p) },
  { id: 'quiet', group: 'Home and Catch-Up', label: "You're All Set", level: 'none', answer: data('none') },
  // The first look at a new account's work: it takes a while, then finds nothing.
  { id: 'first', group: 'Home and Catch-Up', label: 'First Run', level: 'none', answer: (p, m) => p === 'cue/catch-up' ? (m === 'GET' ? ok({ first: true }) : ok({ read: 0, asks: [], skipped: [], checked: 0, waiting: 0, first: true, failures: 0 }, 8000)) : data('none', 0)(p) },
  { id: 'reconnecting', group: 'Connection', label: 'Reconnecting', connection: 'reconnecting' },
  { id: 'reconnect-failed', group: 'Connection', label: "Couldn't Reconnect", connection: 'failed', answer: p => p === 'sign-in' ? SIGN_IN : undefined },
  { id: 'work-empty', group: 'Work Drawer', label: 'No Work Yet', answer: p => p === 'sidebar' ? ok({ work: [], coverage: { loaded: 0, limit: 200, complete: true }, pinned: [], projects: [], spaces: [], recent: [] }) : p === 'coordinator' ? fail(503, { error: 'No work (demo)' }) : undefined },
  { id: 'work-failed', group: 'Work Drawer', label: "Work Didn't Load", answer: p => p === 'sidebar' || p === 'coordinator' ? fail(502, { error: "Work didn't load (demo)" }) : undefined },
  { id: 'schedules-show', group: 'Schedules', label: 'Show Schedules', answer: (p, m) => m === 'GET' ? scheduleAnswer(p) : undefined },
  { id: 'schedules-failed', group: 'Schedules', label: "Schedules Didn't Load", answer: p => p === 'automations' ? fail(502, { error: "Schedules didn't load (demo)" }) : undefined },
  { id: 'talk-mic', group: 'Talk Mode', label: 'First Call Asking for the Mic', call: { state: 'preparing', micPrompt: 'asking', downloading: true, firstRun: true, download: { bytes: 140_000_000, total: 2_840_000_000 }, target: { kind: 'puck', thread: null, title: 'Puck' } } },
  { id: 'talk-download', group: 'Talk Mode', label: 'First Call Downloading', call: { state: 'preparing', micPrompt: 'allowed', downloading: true, firstRun: true, download: { bytes: 1_210_000_000, total: 2_840_000_000 }, target: { kind: 'puck', thread: null, title: 'Puck' } } },
  { id: 'talk-loading', group: 'Talk Mode', label: 'First Call Loading', call: { state: 'preparing', micPrompt: 'allowed', firstRun: true, target: { kind: 'puck', thread: null, title: 'Puck' } } },
  { id: 'talk-listen', group: 'Talk Mode', label: 'Listening, Before a Topic', call: { state: 'listening', target: { kind: 'puck', thread: 'T-preview-puck', title: 'Puck', asks: PREVIEW_ASKS }, thread: 'T-preview-puck', lines: TALK_LINES } },
  { id: 'talk-speak', group: 'Talk Mode', label: 'Speaking', call: { state: 'speaking', target: { kind: 'puck', thread: 'T-preview-puck', title: 'Puck', asks: PREVIEW_ASKS }, thread: 'T-preview-puck', lines: [...TALK_LINES, { who: 'you', text: 'What is going on with the annual pricing?', at: 3 }, { who: 'puck', text: 'Checkout still charges $249 and the launch draft says $290, so Billing has to verify tax first. After that we can get to Buyer Research.', at: 4 }] } },
  { id: 'talk-min', group: 'Talk Mode', label: 'Minimized on Home', call: { state: 'working', focus: false, target: { kind: 'puck', thread: 'T-preview-puck', title: 'Puck', asks: PREVIEW_ASKS }, thread: 'T-preview-puck', lines: TALK_LINES } },
  { id: 'talk-puck-work', group: 'Talk Mode', label: 'Puck Working, Nothing in Focus', call: { state: 'working', target: { kind: 'puck', thread: null, title: 'Puck' } } },
  { id: 'talk-work', group: 'Talk Mode', label: 'Working in a Project Chat', call: { state: 'working', target: { kind: 'chat', thread: 'T-preview-field', title: 'Comment export boundaries', project: { id: 'demo-field-notes', name: 'Field Notes' } }, thread: 'T-preview-field', lines: [{ who: 'you', text: 'Leave the private comments out and run the export again.', at: 1 }] } },
  { id: 'talk-space', group: 'Talk Mode', label: 'Hearing You in a Space', call: { state: 'hearing', target: { kind: 'space', thread: 'T-preview-studio', title: 'Studio launch', project: { id: 'demo-studio', name: 'Studio' } }, thread: 'T-preview-studio', lines: [] } },
  { id: 'talk-failed', group: 'Talk Mode', label: 'Call Failed', call: { state: 'error', error: 'The call disconnected. Call again to reconnect.', target: { kind: 'puck', thread: null, title: 'Puck' } } },
  // Mac voice: the next dictation shows the one-time download, which never ends, without deleting the models. Stop ends it.
  { id: 'dictation-download', group: 'Dictation', label: 'First Download (Mac Voice)', answer: p => p === 'voice/warm' ? ok({ state: 'starting', downloading: true }) : undefined },
  // A spoken priority, as Cue will record it: Home ranks the named lane's asks first (Sample Data's lanes).
  ...([['felt', 'Felt First'], ['consult', 'Consulting First'], ['amp', 'Amp Client First']] as [SampleFocus, string][]).map(([k, label]): DemoState => (
    { id: `priority-${k}`, group: 'Priority', label, answer: p => p === 'cue' ? ok(sampleCue('normal', k)) : data('normal')(p) })),
  { id: 'none', group: 'Amount of Data', label: 'No Asks', level: 'none', answer: data('none') },
  { id: 'few', group: 'Amount of Data', label: 'A Few Asks', level: 'few', answer: data('few') },
  { id: 'many', group: 'Amount of Data', label: 'Many Asks', level: 'many', answer: data('many') },
];

const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const selected = () => DEMO_STATES.find(s => s.id === read(KEY));
/** Dictation asks the state directly before sending binary audio, bypassing api(). */
export function demoState(): DemoState | null {
  if (!sampleOn()) return null;
  const state = selected() ?? { id: 'sample', group: 'Data', label: 'Sample Data' };
  return { ...state, answer: demoAnswer };
}
/** A demo state or Sample Data is on: nothing the page does is sent or saved. */
export const pretending = sampleOn;
/** Whether this tab was allowed the panel before a state hid the settings that allow it (signed out, opening). */
export const demoAllowedHere = () => read(DEV) === '1';
export function enterDemo(id: string | null) {
  if (!id && !selected()) return setSample(false);
  try {
    // Exit also forgets the tab's permission; the real setting or the preview grants it again after the reload.
    if (id) { sessionStorage.setItem(KEY, id); sessionStorage.setItem(DEV, '1'); } else { sessionStorage.removeItem(KEY); sessionStorage.removeItem(DEV); }
  } catch { /* Storage denied: demo states are unavailable. */ }
  location.reload();
}
/** The demo's answer for one call. Writes never reach the helper while a state is on. */
export function demoAnswer(path: string, method: string): DemoAnswer | undefined {
  if (!sampleOn()) return undefined;
  if (path === 'coordinator?workOnly=1') path = 'coordinator';
  const s = selected();
  // Never let a read fixture (notably GET cue) acknowledge a mutation on the same path.
  const simulated = method === 'GET' || (method === 'POST' && ['cue/catch-up', 'sign-in', 'voice/warm'].includes(path));
  const a = simulated ? s?.answer?.(path, method) : undefined;
  if (a) return a;
  if (method === 'GET' || (method === 'POST' && path === 'titles')) return sampleAnswer(path, s?.level);
  // A catch-up reads only; states that don't set it get a quiet success, not the write refusal below.
  if (method === 'POST' && path === 'cue/catch-up') return ok({ read: 0, asks: [], skipped: [], checked: 3, waiting: 0, first: false });
  return fail(409, { error: s ? 'Demo state: nothing was sent. Exit the demo to act on your work.' : 'Sample Data: nothing was sent. Switch to Live Data to act on your work.' });
}
