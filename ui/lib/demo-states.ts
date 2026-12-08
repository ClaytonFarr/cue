/**
 * Demo states (developer only): push the page into one state, such as signed out, a failed check or many asks, so it
 * can be judged on purpose. A state answers some API calls in the page itself; every other read goes to the helper as
 * usual, and nothing is ever sent: writes get a refusal. It lasts for this tab until Exit (sessionStorage).
 *
 * Shown in the developer preview, and in the live Cue only with `"developer": true` in the helper's settings.json.
 * Other areas add their states to DEMO_STATES: a group, a label, and the answers they need.
 */
export type DemoAnswer = 'hang' | { status: number; body: unknown; delay?: number };
export type DemoState = {
  id: string;
  group: string;
  label: string;
  /** Answer for one call, or undefined to let the real helper answer a read. */
  answer?: (path: string, method: string) => DemoAnswer | undefined;
  /** The page's own connection screens: shown without asking the helper. */
  connection?: 'reconnecting' | 'failed';
};

const KEY = 'amc:demo', DEV = 'amc:demo-dev';
const ok = (body: unknown, delay?: number) => ({ status: 200, body, delay });
const fail = (status: number, body: unknown, delay?: number) => ({ status, body, delay });

const PROJECTS = ['Product', 'Marketing', 'Studio', 'Field Notes', 'Finance'];
const QUESTIONS = [
  'Change checkout before the launch?', 'Keep the launch copy ready but unpublished?', 'Which buyer group should the next interviews cover?',
  'Include private reviewer comments in the export?', 'Approve the Q1 budget split?', 'Ship the onboarding redesign this week?',
  'Drop the legacy import path?', 'Which pricing page variant goes live?',
];
/** A Cue snapshot with n sample asks; the first few block work, as real ones often do. */
function snapshot(n: number) {
  const now = Date.now();
  const subjects = Array.from({ length: n }, (_, i) => ({ id: `demo-s${i}`, title: `Sample Subject ${i + 1}`, project: { id: null, name: PROJECTS[i % PROJECTS.length] } }));
  const asks = subjects.map((s, i) => ({
    id: `demo-a${i}`, subject: s.id, state: 'open', returnAt: null, openedAt: now - i * 3_600_000, updatedAt: now - i * 3_600_000, outcome: null, pending: null,
    question: QUESTIONS[i % QUESTIONS.length], summary: 'Sample data for a demo state. Nothing here comes from your work, and nothing you do here is sent.',
    blocking: i < 3 ? 'Sample work waiting on this answer' : null, dueAt: null, sources: [{ thread: `T-demo-${i}`, message: `M-demo-${i}`, hash: 'demo' }],
  }));
  return { generation: 'demo', record: { revision: 1, subjects, asks, priorities: [], visits: [], directions: [] }, staleSources: [], unavailable: { asks: [], visits: [], subjects: [] } };
}
/** Saved asks and a check that finds nothing new; `checked` 0 is a new account. */
const data = (n: number, checked = 3) => (path: string) =>
  path === 'cue' ? ok(snapshot(n)) : path === 'cue/catch-up' ? ok({ read: 0, asks: [], skipped: [], checked, waiting: 0, first: false })
    : path === 'cue/directions' ? ok({ enabled: false, directions: [] }) : undefined;

/** Amp's device sign-in, as the helper returns it (server/sign-in.ts); the link opens Amp's real page with a made-up code. */
const SIGN_IN = ok({ url: 'https://ampcode.com/auth/cli/device?user_code=K7P-4QX-2MD', code: 'K7P-4QX-2MD' });

export const DEMO_STATES: DemoState[] = [
  { id: 'opening', group: 'Startup and Sign-In', label: 'Opening', answer: p => p === 'settings' || p === 'signed-in' ? 'hang' : undefined },
  { id: 'slow', group: 'Startup and Sign-In', label: 'Slow Open', answer: p => p === 'settings' ? ok({}, 3000) : p === 'cue' ? ok(snapshot(3), 2500) : p === 'cue/catch-up' ? ok({ read: 0, asks: [], skipped: [], checked: 3, waiting: 0, first: false }, 6000) : data(3)(p) },
  { id: 'signedout', group: 'Startup and Sign-In', label: 'Signed Out', answer: p => p === 'sign-in' ? SIGN_IN : fail(503, { error: 'Not signed in (demo)', code: 'AMP_SIGNED_OUT' }) },
  { id: 'signin-terminal', group: 'Startup and Sign-In', label: "Sign-In Didn't Open", answer: p => p === 'sign-in' ? fail(502, { error: 'No sign-in link (demo)' }) : fail(503, { error: 'Not signed in (demo)', code: 'AMP_SIGNED_OUT' }) },
  { id: 'signin', group: 'Startup and Sign-In', label: 'Sign-In Refused', answer: () => fail(403, { error: 'Owner not confirmed (demo)' }) },
  { id: 'unavailable', group: 'Startup and Sign-In', label: 'Saved Work Unavailable', answer: p => p === 'cue' ? fail(500, { error: 'Saved work unavailable (demo)' }) : undefined },
  { id: 'checking', group: 'Home and Catch-Up', label: 'Checking', answer: p => p === 'cue/catch-up' ? 'hang' : data(3)(p) },
  { id: 'check-failed', group: 'Home and Catch-Up', label: 'Check Failed', answer: p => p === 'cue/catch-up' ? fail(502, { error: 'Check failed (demo)' }, 800) : data(3)(p) },
  { id: 'check-failed-empty', group: 'Home and Catch-Up', label: 'Check Failed, Nothing Saved', answer: p => p === 'cue/catch-up' ? fail(502, { error: 'Check failed (demo)' }, 800) : data(0)(p) },
  { id: 'quiet', group: 'Home and Catch-Up', label: 'Nothing Needs You', answer: data(0) },
  { id: 'first', group: 'Home and Catch-Up', label: 'First Run', answer: data(0, 0) },
  { id: 'reconnecting', group: 'Connection', label: 'Reconnecting', connection: 'reconnecting' },
  { id: 'reconnect-failed', group: 'Connection', label: "Couldn't Reconnect", connection: 'failed', answer: p => p === 'sign-in' ? SIGN_IN : undefined },
  { id: 'work-empty', group: 'Work Drawer', label: 'No Work Yet', answer: p => p === 'sidebar' ? ok({ work: [], coverage: { loaded: 0, limit: 200, complete: true }, pinned: [], projects: [], spaces: [], recent: [] }) : p === 'coordinator' ? fail(503, { error: 'No work (demo)' }) : undefined },
  { id: 'work-failed', group: 'Work Drawer', label: "Work Didn't Load", answer: p => p === 'sidebar' || p === 'coordinator' ? fail(502, { error: "Work didn't load (demo)" }) : undefined },
  { id: 'schedules-empty', group: 'Schedules', label: 'No Schedules', answer: p => p === 'automations' ? ok([]) : undefined },
  { id: 'schedules-failed', group: 'Schedules', label: "Schedules Didn't Load", answer: p => p === 'automations' ? fail(502, { error: "Schedules didn't load (demo)" }) : undefined },
  { id: 'none', group: 'Amount of Data', label: 'No Asks', answer: data(0) },
  { id: 'few', group: 'Amount of Data', label: 'A Few Asks', answer: data(3) },
  { id: 'many', group: 'Amount of Data', label: 'Many Asks', answer: data(25) },
];

const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
/** The active demo state in this tab, if any. */
export const demoState = (): DemoState | null => DEMO_STATES.find(s => s.id === read(KEY)) ?? null;
/** Whether this tab was allowed the panel before a state hid the settings that allow it (signed out, opening). */
export const demoAllowedHere = () => read(DEV) === '1';
export function enterDemo(id: string | null) {
  try {
    // Exit also forgets the tab's permission; the real setting or the preview grants it again after the reload.
    if (id) { sessionStorage.setItem(KEY, id); sessionStorage.setItem(DEV, '1'); } else { sessionStorage.removeItem(KEY); sessionStorage.removeItem(DEV); }
  } catch { /* Storage denied: demo states are unavailable. */ }
  location.reload();
}
/** The demo's answer for one call. Writes never reach the helper while a state is on. */
export function demoAnswer(path: string, method: string): DemoAnswer | undefined {
  const s = demoState();
  if (!s) return undefined;
  const a = s.answer?.(path, method);
  if (a) return a;
  // A catch-up reads only; states that don't set it get a quiet success, not the write refusal below.
  if (path === 'cue/catch-up') return ok({ read: 0, asks: [], skipped: [], checked: 3, waiting: 0, first: false });
  if (method !== 'GET') return fail(409, { error: 'Demo state: nothing was sent. Exit the demo to act on your work.' });
  return undefined;
}
