/**
 * Sample Data (developer only, Demo States panel): the whole app shows made-up work instead of the person's, in this
 * tab until switched back to Live Data. The page answers the reads that carry the person's work (Work, Home's asks,
 * chats, Spaces, Puck conversations, schedules, boxes, archived chats), including fictional settings and account. Like a demo
 * state it sends nothing and keeps no drafts (ui/lib/demo-states.ts, ui/lib/api.ts), and a demo state applies on top of it.
 * A call refuses to start too: its first step asks the voice process to start, which is a write.
 *
 * The world is one fictional person's week across three connected lanes: Amp Client (a voice front end for Amp, built
 * in one Space), Consulting (a Northwind proposal and a Space that scans for leads) and Felt (a photo frame and phone
 * app, before a six-home library test). Most asks are plain; some show one block of their report (a table, list,
 * checklist, code or diff) and one shows an image (decision 6, Cue architecture). Every value has the shape Cue reads
 * from Amp (server/sidebar.ts, server/api.ts) and Cue's own record (server/cue-store.ts), and asks follow the producer's
 * rules (server/cue-producer.ts): a flagged reply's ask is its closing question with the reply's first paragraph; only
 * a Puck reading gives a short topic, blocking work, a shown block or a due date, and a due date only when the reply
 * states it. All names and numbers are made up.
 */
import { cueOpenAsks, cuePressing } from '../../server/cue-ranking.ts';
import type { CueRecord } from '../../server/cue-store.ts';

const BASE = import.meta.env?.BASE_URL ?? '/';
const KEY = 'cue:sample';
// A demo must also isolate thread sockets and saved drafts, which check sampleOn directly.
export function sampleOn() { try { return sessionStorage.getItem(KEY) === '1' || !!sessionStorage.getItem('cue:demo'); } catch { return false; } }
export function setSample(on: boolean) {
  try {
    if (on) sessionStorage.setItem(KEY, '1');
    else for (const key of [KEY, 'cue:demo', 'cue:demo-dev']) sessionStorage.removeItem(key);
  } catch { /* Storage denied: Live Data only. */ }
  // Home, not the page that was open: its URL may name a chat or topic from the other data.
  location.assign(BASE);
}

/** How many asks the world holds: none, a few, a normal day (the default), or many. Rows that carry open asks join by level. */
export type SampleLevel = 'none' | 'few' | 'normal' | 'many';
const LEVEL = { none: 0, few: 1, normal: 2, many: 3 } as const;

// Stable made-up IDs in Amp's shapes: T-<uuid> threads, M-<22 base62> messages, UUID projects and schedules.
function hex(s: string, n: number) {
  let out = '';
  for (let i = 0; out.length < n; i++) {
    let h = 2166136261;
    for (const c of `${s}#${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, n);
}
const uuid = (s: string) => { const x = hex(s, 32); return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-a${x.slice(17, 20)}-${x.slice(20)}`; };
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const mid = (s: string) => 'M-' + Array.from(hex(s, 44).match(/../g)!, b => B62[parseInt(b, 16) % 62]).join('');
const tid = (key: string) => `T-${uuid(`thread:${key}`)}`;

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** Local calendar day `days` from today, as a Puck reading's due date states it. */
const dayFrom = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const NS = 'northlight';
const PROJECTS = {
  amp: { name: 'Amp Client', repo: 'northlight/amp-client' },
  consult: { name: 'Consulting', repo: 'northlight/consulting' },
  felt: { name: 'Felt', repo: 'northlight/felt' },
} as const;
type ProjectKey = keyof typeof PROJECTS;
const projectId = (k: ProjectKey) => uuid(`project:${k}`);

/** An ask Cue keeps from a row. Without `topic` it is the flagged kind, made from the reply alone. */
type Ask = {
  /** A Puck reading's 2-5 word subject; its question, summary and blocking work. */
  topic?: string; question?: string; summary?: string; blocking?: string;
  /** One block of the reply, copied as written, that the ask shows. */
  show?: string;
  /** Due in this many days: the reply states the date (Puck keeps a due date only then). */
  due?: number;
  /** Parked until this many days from now at 9:00, or until brought back (null). */
  parked?: number | null;
  /** Settled with this outcome, as catch-up writes it. */
  settled?: string;
  /** The reply it came from (an index into turns); the last reply by default. */
  turn?: number;
};
type Row = {
  key: string; kind: 'chat' | 'space'; title: string; project: ProjectKey | null;
  /** The Space it belongs to, and the thread in that Space that started it. */
  space?: string; under?: string;
  /** Hours since its last turn. Turns before it sit `gap` hours apart. */
  hours: number; gap?: number;
  /** Amp's agent state while it works (seen: streaming, running_tools, compacting); idle otherwise. */
  state?: 'streaming' | 'running_tools' | 'compacting' | 'error';
  unread?: boolean; pinned?: boolean; archived?: boolean; model?: string;
  /** Commits Amp links to the work. */
  commits?: number;
  /** Amp's status text (set_thread_status). With `waiting`, the waiting flag is set after the person's last message. */
  status: string | null; waiting?: boolean;
  /** Alternating messages, the person's first. In a Space, its posts. */
  turns: string[];
  ask?: Ask;
  /** The level that brings this row and its open ask in (Few 1, the default 2, Many 3). */
  tier?: 1 | 2 | 3;
  /** A Space's read point, hours ago, for its "Since you've been gone" card. */
  readThrough?: number;
};

const SETTLED_REPLY = 'Settled: you replied in its work.';

/**
 * The blocks reports show (decision 6, Cue architecture): each is written in the report as the worker wrote it, and an
 * ask that shows one copies it exactly. Until Cue draws its own kinds, a timeline or a chart is written as a table.
 */
const B = {
  screen: '| | Tablet on a stand | E Ink frame |\n| --- | --- | --- |\n| One thread of 8 photos | 16 s | 2 min 36 s |\n| Change between photos | Under 1 s | About 20 s |\n| Looks like | A screen | A print |\n| At night | Dims, still glows | No glow |\n| Voice | Built in | Needs a separate speaker |',
  route: '| | On the device | In the cloud |\n| --- | --- | --- |\n| Photos leave the home | No | Yes, deleted after analysis |\n| Sources | iCloud only | iCloud and Google exports |\n| Models | Weaker | Strongest |\n| Threads from 3,000 photos | Overnight | About an hour |\n| Test homes it covers | All 6 (all iCloud) | All 6 |',
  line: '![The frame on a wall: A shows the photo alone, B adds the thread\'s line]({sample}felt-thread-line.jpg)',
  hold: '| Week 1 | Hold a week | Start Tuesday |\n| --- | --- | --- |\n| Felt | 4 h | 16 h |\n| Consulting | 18 h | 18 h |\n| Amp Client | 10 h | 10 h |\n| Total | 32 h | 44 h |',
  checklist: '- [x] Consent forms signed by all 6 homes\n- [x] 3,000 photos picked in each library\n- [x] Libraries connected in 4 homes\n- [ ] Libraries connected in the last 2 homes\n- [ ] Privacy filter checked on the test libraries',
  leads: '| Lead | Fit | Start | Length | Source |\n| --- | --- | --- | --- | --- |\n| Harbor Works | Voice front end for a support team | February | 8 weeks | Referral |\n| Larkspur Studio | Hardware prototyping partner | February | 12 weeks | Intro from a past client |\n| Ostrander Labs | Workflow design for an agent team | January | 6 weeks | Inbound |\n| Fieldgate | On-site product role | Now | Ongoing | Job board |',
  scope: '| | 6-week pilot | 12-week engagement |\n| --- | --- | --- |\n| Weeks | 1 to 6 | 1 to 12 |\n| Hours a week | About 16 | About 20 |\n| Scope | Voice demo, one workflow | Demo, three workflows, handover |\n| Felt prototype, weeks 7 to 10 | Clear | Overlaps 4 weeks |\n| Amp Client demo | Week 3 | Week 3 |',
  fee: '| | Fixed fee | Capped day rate | Day rate |\n| --- | --- | --- | --- |\n| What Northwind asked for | Yes, a set budget | Close: a budget with a ceiling | No |\n| If the scope grows | Comes out of your time | Billed up to the cap | Billed as it happens |\n| Invoicing | Two invoices | Monthly, with timesheets | Monthly, with timesheets |\n| Best for | A small, clear pilot | A pilot that may grow | The longer engagement |',
  theme: '```diff\n--- a/ui/lib/cue-theme.svelte.ts\n+++ b/ui/lib/cue-theme.svelte.ts\n@@ -41,7 +41,9 @@ export function applyTheme(id: ThemeId) {\n-  document.documentElement.dataset.theme = id;\n+  const root = document.documentElement;\n+  root.dataset.theme = id;\n+  root.style.colorScheme = THEMES[id].dark ? \'dark\' : \'light\';\n   store.set(\'cue:theme\', id);\n }\n```',
  install: '```sh\npnpm test:mac-install\n```',
  notes: '- Talk mode shows a table, list, code or image beside Puck\n- Puck\'s lips follow the sound of his reply\n- You can talk over Puck while he speaks\n- An ask shows one block of its report\n- Details can expand to read a long conversation',
  layout: '| | Stacked | Side by side |\n| --- | --- | --- |\n| Phone | One column | Falls back to stacked |\n| Desktop | Evidence under the answer buttons | Evidence beside the summary |\n| Buttons in view without scrolling | Only with short evidence | Always |\n| Layouts to keep in step | One | Two |',
  chart: '![Reply delay by build: the faster model stays near 0.8 seconds, the current one near 1.2]({sample}voice-delay.png)',
  voice: '| Build | Current model | Faster model |\n| --- | --- | --- |\n| 212 | 1.21 s | 0.82 s |\n| 213 | 1.18 s | 0.79 s |\n| 214 | 1.24 s | 0.81 s |\n| 215 | 1.19 s | 0.78 s |\n| 216 | 1.22 s | 0.80 s |',
};

const ROWS: Row[] = [
  // Amp Client: the voice front end for Amp, built in one Space with worker threads.
  { key: 'build', kind: 'space', title: 'Talk and Home', project: 'amp', hours: 0.8, gap: 0.2, pinned: true, unread: true, status: 'Tracking five Amp Client threads', readThrough: 14, turns: [
    'Keep the Talk and Home work moving this week, and tell me what needs a decision.',
    'Five threads are working:\n\n- [Ask layout for long evidence](https://ampcode.com/threads/{t:layout}) has two layouts for you\n- [Home with the new ask layout](https://ampcode.com/threads/{t:homelayout}) waits on the layout choice\n- [Dark themes miss form fields](https://ampcode.com/threads/{t:theme}) is ready to merge\n- [Measure voice reply delay](https://ampcode.com/threads/{t:latency}) is running on build 217\n- [Puck\'s mouth follows his reply](https://ampcode.com/threads/{t:mouth}) is merged\n\nI will post here when one of them changes.',
    'The Northwind demo is in week 3, so the layout needs to settle before then.',
    'Noted. The layout thread now says the Northwind demo depends on it, and the Home thread holds until you choose.',
  ] },
  { key: 'layout', kind: 'chat', title: 'Ask layout for long evidence', project: 'amp', space: 'build', hours: 1.5, unread: true, tier: 1, status: 'Built two ask layouts', ask: { topic: 'Ask Layout', question: 'Ask layout: side by side or stacked?', summary: 'Work recommends: side by side. On a desktop the answer buttons stay in view, **even under a long table**.\nSide by side: buttons always in view; a second layout to keep in step\nStacked: one layout everywhere; long evidence pushes the buttons down', blocking: 'the Home layout thread' }, turns: [
    'Long evidence pushes the answer buttons off screen. Try a layout that keeps them in view.',
    'Built two layouts on the `ask-layout` branch and tried both with a 20-row table, a diff and an image.\n\n' + B.layout + '\n\nI recommend side by side: on a desktop the buttons stay in view whatever the evidence is, and phones keep today\'s stacked layout. The Home thread waits on this, and the Northwind demo in week 3 uses it.\n\nAsk layout: side by side or stacked?',
  ] },
  { key: 'homelayout', kind: 'chat', title: 'Home with the new ask layout', project: 'amp', space: 'build', hours: 1.4, status: 'Waiting on the ask layout choice', turns: [
    'Move Home to the new ask layout once it is chosen.',
    'The Home changes are ready for either layout. I am holding until the ask layout is chosen, because the two need different spacing on Home.',
  ] },
  { key: 'theme', kind: 'chat', title: 'Dark themes miss form fields', project: 'amp', space: 'build', hours: 5, unread: true, tier: 2, commits: 1, status: 'Fixed form fields in dark themes', ask: { topic: 'Theme Fix', question: 'Theme fix: merge it or hold it?', summary: 'Work recommends: merge it. Form fields and scrollbars now follow the dark themes, and **all 214 tests pass**.\nMerge it: ships with the next build\nHold it: waits for the review this afternoon', show: B.theme }, turns: [
    'In the dark themes, text fields and scrollbars still show light. Fix it.',
    'The page set its theme but never told the browser the color scheme, so built-in controls stayed light. The fix sets it with the theme:\n\n' + B.theme + '\n\nChecked in all six themes; all 214 tests pass. It is on the `theme-scheme` branch. The review is this afternoon, but the change is small, so I recommend merging it now.\n\nTheme fix: merge it or hold it?',
  ] },
  { key: 'latency', kind: 'chat', title: 'Measure voice reply delay', project: 'amp', space: 'build', hours: 0.1, state: 'running_tools', model: 'deep', status: 'Timing 40 calls on build 217', turns: [
    'Measure the reply delay on build 217 with both voice models, 40 calls each.',
  ] },
  { key: 'mouth', kind: 'chat', title: 'Puck\'s mouth follows his reply', project: 'amp', space: 'build', hours: 9, commits: 3, status: 'Puck\'s lips follow the sound of his reply', ask: { topic: 'Mouth Contrast', question: 'Puck\'s lips: raise the contrast or keep it soft?', summary: 'The lips now follow the reply audio. In two themes they read faintly against the face.', turn: 1, settled: SETTLED_REPLY }, turns: [
    'Make Puck\'s mouth follow the sound of his reply.',
    'The lips now open with the reply\'s loudness and shape with its pitch. In the Paper and Dusk themes they read faintly against the face.\n\nPuck\'s lips: raise the contrast or keep it soft?',
    'Keep the softer contrast. Merge it.',
    'Merged. 3 commits on main.',
  ] },
  { key: 'voice', kind: 'chat', title: 'Faster voice model', project: 'amp', hours: 26, tier: 2, status: 'Compared two voice models over five builds', ask: { topic: 'Faster Voice Model', question: 'Voice model: ship the faster one or keep the current one?', summary: 'Work recommends: ship the faster one. Reply delay drops by **about a third** over five builds, with the same word accuracy.\nShip the faster one: about 0.4 seconds quicker each turn; a 300 MB larger download\nKeep the current one: smaller download; slower replies', show: B.chart }, turns: [
    'Compare the faster voice model with the current one over the last few builds.',
    'Reply delay, from the end of your speech to Puck\'s first sound, median of 40 calls per build:\n\n' + B.chart + '\n\n' + B.voice + '\n\nWord accuracy is the same for both (96%). The faster model adds 300 MB to the first download. I recommend shipping the faster one: replies come about a third sooner.\n\nVoice model: ship the faster one or keep the current one?',
  ] },
  { key: 'talkfix', kind: 'chat', title: 'Calls end twice on a hang-up', project: 'amp', hours: 4, tier: 3, commits: 1, status: 'Fixed the double hang-up', ask: { topic: 'Talk Fix Timing', question: 'Talk fix: after the review or now?', summary: 'Work recommends: after the review. The fix changes how calls end, and the review is this afternoon.\nAfter the review: a second look at call endings first\nNow: the double hang-up is gone today' }, turns: [
    'Hanging up sometimes ends the call twice and shows an error. Find out why.',
    'The page and the voice process both ended the call when you hung up, so the second end found nothing and showed an error. Now only the page ends it. The fix is one commit on `talk-hangup`.\n\nIt changes how every call ends, and the review is this afternoon, so I recommend pushing it after the review.\n\nTalk fix: after the review or now?',
  ] },
  { key: 'notes', kind: 'chat', title: 'Release notes for build 217', project: 'amp', hours: 7, tier: 3, status: 'Drafted five release notes', ask: { topic: 'Release Notes', question: 'Release notes: approve all five or trim them?', summary: 'Work recommends: approve all five. Each is a change people will notice, and none names an internal tool.\nApprove all five: the notes go out with build 217\nTrim them: shorter; the Details change is the least visible', show: B.notes }, turns: [
    'Draft the release notes for build 217 from what merged this week.',
    'Five changes merged that people will notice:\n\n' + B.notes + '\n\nNone names an internal tool. I recommend approving all five; if you want it shorter, the Details change is the least visible.\n\nRelease notes: approve all five or trim them?',
  ] },
  { key: 'install', kind: 'chat', title: 'Mac install test', project: 'amp', hours: 30, tier: 3, waiting: true, status: 'Run the Mac install test now?', ask: { topic: 'Mac Install Test', question: 'Mac install test: now or after the release?', summary: 'The install script changed. The test installs a throwaway copy and leaves the everyday app alone; it takes about 4 minutes on your Mac.\nNow: catches an install problem before the release\nAfter the release: no wait today', show: B.install }, turns: [
    'Check that the install still works after the script change.',
    'The install script changed for the new bundle ID. The test needs your Mac; it installs a throwaway copy, leaves the app you use alone, and takes about 4 minutes:\n\n' + B.install + '\n\nMac install test: now or after the release?',
  ] },
  { key: 'menubar', kind: 'chat', title: 'Mac app menu bar icon', project: 'amp', hours: 50, tier: 2, status: 'Checked how the menu bar icon is used', ask: { topic: 'Menu Bar Icon', question: 'Menu bar icon: remove it or keep it?', summary: 'Work recommends: remove it. The keyboard shortcut and the Dock do the same things, and nobody opened the icon\'s menu in two weeks of logs.\nRemove it: one less thing in the menu bar\nKeep it: a visible way back to Cue when its window is closed', parked: 1 }, turns: [
    'Do we still need the menu bar icon in the Mac app?',
    'Its menu has three items: Show Cue, Talk and Quit. The shortcut and the Dock cover all three, and the local logs show the menu was not opened in two weeks. I recommend removing it.\n\nMenu bar icon: remove it or keep it?',
  ] },
  { key: 'contrast', kind: 'chat', title: 'Secondary text contrast', project: 'amp', hours: 70, gap: 3, status: 'Raised secondary text contrast', ask: { topic: 'Secondary Text Contrast', question: 'Raise secondary text to pass AA?', summary: 'Secondary text measured 3.9:1 in the dark themes, below the 4.5:1 minimum.', turn: 1, settled: SETTLED_REPLY }, turns: [
    'Check the contrast of secondary text in the dark themes.',
    'Secondary text measures 3.9:1 in the dark themes, below the 4.5:1 AA minimum. Raising it to 4.6:1 passes.\n\nRaise secondary text to pass AA?',
    'Yes, raise it.',
    'Raised in all three dark themes; every pair now passes AA.',
  ] },

  // Consulting: business development, with the Northwind proposal and a Space that scans for leads.
  { key: 'scope', kind: 'chat', title: 'Northwind proposal', project: 'consult', hours: 0.7, unread: true, tier: 1, status: 'Drafted two Northwind scopes', ask: { topic: 'Northwind Scope', question: 'Northwind proposal: 6-week pilot or 12-week engagement?', summary: 'Work recommends: 6-week pilot. Northwind wants proof before a long commitment, and **the engagement overlaps the Felt prototype for 4 weeks**.\n6-week pilot: voice demo and one workflow; about 16 hours a week\n12-week engagement: demo, three workflows and a handover; about 20 hours a week', due: 2 }, turns: [
    'Draft the Northwind proposal from the discovery notes. Give me two scopes to choose from.',
    'Both scopes are drafted in `proposals/northwind.md`, built on the three concerns from the discovery call: proof before commitment, their team\'s time, and a clear handover.\n\n' + B.scope + '\n\nI recommend the pilot. Northwind asked for proof first, and it ends before the Felt prototype starts. They need the scope by {due}.\n\nNorthwind proposal: 6-week pilot or 12-week engagement?',
  ] },
  { key: 'fee', kind: 'chat', title: 'Northwind pricing', project: 'consult', hours: 6, tier: 2, status: 'Compared three ways to price the pilot', ask: { topic: 'Northwind Pricing', question: 'Northwind pilot pricing: fixed fee, capped day rate or day rate?', summary: 'Work recommends: fixed fee. Northwind asked for a set budget, and the pilot is small enough to price.\nFixed fee: what they asked for; **scope growth comes out of your time**\nCapped day rate: a budget with a ceiling; timesheets every month\nDay rate: safest if the scope grows; the least like what they asked for', show: B.fee }, turns: [
    'How should we price the Northwind pilot?',
    'Northwind asked for a set budget in the discovery call. Three ways compare like this:\n\n' + B.fee + '\n\nThe pilot is small enough to price, so I recommend a fixed fee. A capped day rate is the fallback if they want room to grow.\n\nNorthwind pilot pricing: fixed fee, capped day rate or day rate?',
  ] },
  { key: 'casestudy', kind: 'chat', title: 'Northwind proposal attachments', project: 'consult', hours: 8, tier: 3, status: 'Checked what to send with the proposal', ask: { topic: 'Proposal Attachments', question: 'Northwind proposal: send it alone or with the case study?', summary: 'Work recommends: send it alone. The case study is about a larger engagement and may pull the talk toward the 12-week scope.\nSend it alone: keeps the pilot in focus\nWith the case study: shows a past result; invites a bigger scope' }, turns: [
    'Should the case study go with the Northwind proposal?',
    'The case study describes a five-month engagement with three teams. It shows a strong result, but it sets the scale of the talk before Northwind has seen the pilot, so I recommend sending the proposal alone.\n\nNorthwind proposal: send it alone or with the case study?',
  ] },
  { key: 'larkreply', kind: 'chat', title: 'Reply to Larkspur', project: 'consult', hours: 4.5, unread: true, tier: 2, status: 'Drafted a reply to Larkspur', ask: { topic: 'Larkspur Reply', question: 'Larkspur reply: today or after the Northwind decision?', summary: 'Work recommends: today. Larkspur asked for a time this week, and the reply only proposes a call.\nToday: keeps the lead warm; the call may land in the Northwind kickoff week\nAfter the Northwind decision: you know your weeks first; Larkspur waits two more days' }, turns: [
    'Draft a reply to Larkspur Studio. They want to talk about a prototyping partnership.',
    'The reply is drafted: it thanks them for the intro and offers two times for a 30-minute call. Larkspur asked to talk this week, and one of the times falls in the Northwind kickoff week if you choose the pilot. Larkspur builds small hardware runs, so they could also prototype the Felt frame.\n\nThe reply only proposes a call, so I recommend sending it today.\n\nLarkspur reply: today or after the Northwind decision?',
  ] },
  { key: 'discovery', kind: 'chat', title: 'Northwind discovery notes', project: 'consult', hours: 20, unread: true, status: 'Summarized the Northwind discovery call', turns: [
    'Summarize the Northwind discovery call notes.',
    'Northwind runs a 12-person support team that handles customer escalations by hand. Their three concerns:\n\n- **Proof first.** They were burned by a long engagement that never shipped.\n- **Their team\'s time.** At most two hours a week from their leads.\n- **A clear handover.** Their own team must run it after.\n\nThey liked the idea of a voice front end for their agents, and asked for a demo of the Amp client.',
  ] },
  { key: 'packages', kind: 'chat', title: 'Consulting packages', project: 'consult', hours: 14, unread: true, commits: 1, status: 'Drafted three consulting packages', turns: [
    'Draft three consulting packages: small, medium and large.',
    'The three packages are in `packages.md`:\n\n- **Audit:** two weeks, a written map of where agents would help\n- **Pilot:** six weeks, one working workflow and a demo\n- **Engagement:** twelve weeks, three workflows and a handover\n\nEach names what the client provides and what they own at the end.',
  ] },
  { key: 'leadsroundup', kind: 'space', title: 'Leads Roundup', project: 'consult', hours: 1, gap: 30, unread: true, status: 'Posted four new leads', readThrough: 26, turns: [
    'Every Monday, scan for consulting leads that fit the packages, and post what is new.',
    'This week\'s scan found four leads; [New leads this week](https://ampcode.com/threads/{t:leads}) has them in a table, and one needs your call. [Skip on-site roles](https://ampcode.com/threads/{t:onsite}) asks about the filter.',
  ] },
  { key: 'leads', kind: 'chat', title: 'New leads this week', project: 'consult', space: 'leadsroundup', hours: 1.1, unread: true, tier: 2, status: 'Found four new leads', ask: { topic: 'New Leads', question: 'Next lead to follow up: Harbor or Ostrander?', summary: 'Work recommends: Harbor. It fits the pilot package and **starts in February, after the Northwind pilot**.\nHarbor: voice front end for a support team; 8 weeks from February\nOstrander: agent workflow design; starts in January, beside Northwind\nNote: Larkspur already has a reply drafted.', show: B.leads }, turns: [
    'Scan this week\'s leads and rank them against the packages.',
    'Four new leads this week:\n\n' + B.leads + '\n\nLarkspur already has a reply drafted, so it is in hand. Fieldgate is an on-site role, so I left it out. Of the other two, Harbor Works fits the pilot package and starts in February, after the Northwind pilot would end; Ostrander starts in January, beside Northwind. I recommend Harbor.\n\nNext lead to follow up: Harbor or Ostrander?',
  ] },
  { key: 'onsite', kind: 'chat', title: 'Skip on-site roles', project: 'consult', space: 'leadsroundup', hours: 1.2, tier: 2, waiting: true, status: 'Skip on-site roles from now on?', turns: [
    'Why does the scan keep finding full-time on-site roles?',
    'The scan matches on skills, so on-site product roles score high. Three of the last ten leads needed someone in an office, and none fit a package.\n\nSkip roles that need on-site work from now on?',
  ] },

  // Felt: a frame and a phone app that play short threads of photos from a library.
  { key: 'felttest', kind: 'space', title: 'Felt library test', project: 'felt', hours: 2, gap: 20, status: 'Preparing the six-home test', readThrough: 22, turns: [
    'Run a library test in six homes: do people stop for threads? Keep the test moving and tell me what needs a decision.',
    'The test needs three decisions before it starts:\n\n- [Test screen](https://ampcode.com/threads/{t:screen}): tablet or E Ink\n- [Where Felt looks](https://ampcode.com/threads/{t:route}): on the device or in the cloud\n- [When the test starts](https://ampcode.com/threads/{t:hold}): it lands in the Northwind kickoff week\n\n[The test plan](https://ampcode.com/threads/{t:plan}) is being written.',
  ] },
  { key: 'screen', kind: 'chat', title: 'Test screen', project: 'felt', space: 'felttest', hours: 1.3, unread: true, tier: 1, status: 'Compared two screens for the test', ask: { topic: 'Test Screen', question: 'Felt test screen: tablet on a stand or E Ink?', summary: 'Work recommends: tablet on a stand. The test asks whether people step through a thread, and **E Ink takes over 2 minutes** to show one.\nTablet on a stand: a thread of 8 photos plays in 16 seconds; it glows at night\nE Ink: looks like a print; each change takes about 20 seconds', blocking: 'the Felt test setup', show: B.screen }, turns: [
    'Compare a tablet on a stand with the 31.5 inch E Ink frame for the library test. The test is about whether people step through a thread.',
    'Played the same thread of 8 photos on both, about 2 seconds looking at each:\n\n' + B.screen + '\n\nE Ink looks far more like a framed print, but the test is about stepping through threads, and on E Ink one thread takes over 2 minutes, so I recommend the tablet. The frame setup waits on this.\n\nFelt test screen: tablet on a stand or E Ink?',
  ] },
  { key: 'route', kind: 'chat', title: 'Where Felt looks at photos', project: 'felt', space: 'felttest', hours: 5, tier: 3, status: 'Compared the device and cloud routes', ask: { topic: 'Where Felt Looks', question: 'Felt photo analysis: on the device or in the cloud?', summary: 'Work recommends: on the device. All 6 test homes use iCloud, and **photos never leave the home**.\nOn the device: runs overnight on a Mac; iCloud only; weaker models\nIn the cloud: about an hour for 3,000 photos; photos leave the home, then are deleted' }, turns: [
    'For the test, should Felt look at photos on the device or in the cloud?',
    'Ran both routes on a 3,000-photo test library:\n\n' + B.route + '\n\nThe cloud threads were a little better at grouping places; the device threads were as good at people over time, which is what the test is about. The device route runs overnight on a Mac. All 6 test homes use iCloud, so I recommend the device: photos never leave the home.\n\nFelt photo analysis: on the device or in the cloud?',
  ] },
  { key: 'hold', kind: 'chat', title: 'When the library test starts', project: 'felt', space: 'felttest', hours: 6, tier: 2, status: 'Checked the test start against other work', ask: { topic: 'Library Test Start', question: 'Felt library test: hold a week or start Tuesday?', summary: 'Work recommends: hold a week. Starting Tuesday books **44 hours in week 1** against 32, because the Northwind kickoff lands the same week.\nHold a week: the test starts next Monday; week 1 stays at 32 hours\nStart Tuesday: on time; Amp Client work and the Larkspur call move to week 2', show: B.hold }, turns: [
    'Can the library test start on Tuesday?',
    'Tuesday lands in the Northwind kickoff week. Planned hours for that week:\n\n' + B.hold + '\n\nHolding a week keeps both on track. If Felt matters most this week, starting Tuesday works once Amp Client work and the Larkspur call move to week 2.\n\nFelt library test: hold a week or start Tuesday?',
  ] },
  { key: 'line', kind: 'chat', title: 'Thread line on the frame', project: 'felt', hours: 20, tier: 2, status: 'Mocked the frame with and without the line', ask: { topic: 'Thread Line on the Frame', question: 'Thread line on the frame: on open or at thread start?', summary: 'Work recommends: on open. A frame in a room reads as a picture first, and the line is one tap away.\nOn open: the photo stands alone until someone asks\nAt thread start: says why it is showing; every visitor reads it', show: B.line }, turns: [
    'Should the frame show a thread\'s line when the thread starts, or only when someone opens it?',
    'Here is the same frame both ways, with the line \"The same step, each September\":\n\n' + B.line + '\n\nWith the line, the frame explains itself, but every visitor reads it too. A frame in a room reads as a picture first, and the line is one tap away, so I recommend showing it only on open.\n\nThread line on the frame: on open or at thread start?',
  ] },
  { key: 'checklist', kind: 'chat', title: 'Library test readiness', project: 'felt', space: 'felttest', hours: 10, tier: 3, status: 'Checked what the test still needs', ask: { topic: 'Library Test Readiness', question: 'Library test: start all 6 together or start 4 now?', summary: 'Work recommends: start all 6 together. The privacy filter keeps private photos off a frame in a living room, and **it is not checked yet**.\nStart all 6 together: about 3 days later, with the filter checked\nStart 4 now: 2 homes join next week', show: B.checklist }, turns: [
    'What does the library test still need before it starts?',
    'Three of five items are done:\n\n' + B.checklist + '\n\nThe privacy filter keeps private photos off a frame in a living room, and checking it takes about 3 days. I recommend starting all 6 homes together then; otherwise 4 start now and 2 join next week.\n\nLibrary test: start all 6 together or start 4 now?',
  ] },
  { key: 'unnamed', kind: 'chat', title: 'Product name in the test', project: 'felt', space: 'felttest', hours: 28, tier: 2, status: 'Checked how the name appears in the test', ask: { topic: 'Name in the Test', question: 'Felt library test: test it unnamed or keep the name?', summary: 'Work recommends: test it unnamed. A name shapes what people expect, and the test asks how the frame feels on its own.\nTest it unnamed: cleaner reactions; the setup notes need rewording\nKeep the name: easier to explain; reactions may follow the name' }, turns: [
    'Does the name show anywhere in the test?',
    'The name shows on the setup notes and on the phone app\'s first screen. Both can say \"the frame\" instead. A name shapes what people expect, so I recommend testing it unnamed.\n\nFelt library test: test it unnamed or keep the name?',
  ] },
  { key: 'google', kind: 'chat', title: 'Google Photos import', project: 'felt', hours: 46, tier: 3, status: 'Paused at the export step', ask: { topic: 'Google Import Work', question: 'Google import: pause it or keep going?', summary: 'Work recommends: pause it. All 6 test homes use iCloud, so the import is not needed yet.\nPause it: frees about 6 hours this week\nKeep going: ready sooner for homes on Google' }, turns: [
    'Keep building the Google Photos import from an export.',
    'The import reads an export the person starts; the next step is matching people across the export\'s folders, about 6 more hours. None of the test homes use Google, so I recommend pausing it until after the test; that frees about 6 hours this week.\n\nGoogle import: pause it or keep going?',
  ] },
  { key: 'threadbuild', kind: 'chat', title: 'Build threads from the test library', project: 'felt', space: 'felttest', hours: 2.2, tier: 2, state: 'error', status: 'Stopped: the iCloud export timed out after 1,840 of 3,000 photos', ask: { question: 'It stopped with an error. Retry it, or give it new direction?', summary: 'Stopped: the iCloud export timed out after 1,840 of 3,000 photos' }, turns: [
    'Build threads from the first test library, on the device route, and post the ten strongest.',
    'Exporting the test library from iCloud: 1,840 of 3,000 photos so far.',
  ] },
  { key: 'plan', kind: 'chat', title: 'Six-home test plan', project: 'felt', space: 'felttest', hours: 0.05, state: 'streaming', status: 'Writing the six-home test plan', turns: [
    'Write the test plan: what each home gets, what we ask, and what counts as people stopping for threads.',
  ] },
  { key: 'privacy', kind: 'chat', title: 'Privacy rules for a frame in a room', project: 'felt', hours: 9, unread: true, status: 'Wrote what a frame never shows', turns: [
    'A frame sits in a living room. Write down what it must never show.',
    'The rules are in `docs/privacy.md`. A frame never shows photos that are private by what they show, such as documents, screenshots or swimwear, and when unsure it leaves the photo off. Setup asks one question: show people on the frame straight away, or check faces first.',
  ] },
  { key: 'mounts', kind: 'chat', title: 'Frame mount options', project: 'felt', hours: 300, archived: true, status: 'Compared three wall mounts', turns: [
    'Compare wall mounts for a 31.5 inch frame.',
    'A French cleat holds best and hides the cable channel. Parked until the screen is chosen.',
  ] },

  // No project.
  { key: 'weekly', kind: 'space', title: 'Weekly review', project: null, hours: 98, status: null, readThrough: 98, turns: [
    'Every Friday, write up what moved in each lane and what is next.',
    'Posted the review in [Weekly review notes](https://ampcode.com/threads/{t:weeklynotes}).',
  ] },
  { key: 'weeklynotes', kind: 'chat', title: 'Weekly review notes', project: null, space: 'weekly', hours: 98, status: 'Wrote this week\'s review', turns: [
    'Write this week\'s review from the threads that changed.',
    '**Amp Client:** Puck\'s mouth is in progress; the ask layout is next.\n\n**Consulting:** the Northwind discovery call went well; the proposal is due next week.\n\n**Felt:** the test plan is started; the screen and route are open.',
  ] },
];

const PUCK = [
  { key: 'p-week', title: 'What matters this week', hours: 0.5, pinned: true, turns: [
    'What should I focus on this week?',
    'Consulting first: the Northwind scope is due in two days, and choosing the pilot also settles when the Felt test can start. Then the test screen, which the Felt setup waits on, and the ask layout, which the Northwind demo needs by week 3.',
  ] },
  { key: 'p-morning', title: 'Morning check-in', hours: 0.9, turns: [
    'Anything new overnight?',
    'Leads Roundup posted four leads, and the theme fix is ready to merge. The latency run on build 217 is still going.',
  ] },
  { key: 'p-northwind', title: 'Is the Northwind pilot worth it?', hours: 0.6, turns: [
    'Is the Northwind pilot worth the time with Felt going on?',
    'Yes, if it stays a pilot. It is six weeks at about 16 hours, it proves the Amp client to a paying team, and it ends before the Felt prototype starts.',
  ] },
  { key: 'p-felt', title: 'Should Felt wait until January?', hours: 120, turns: [
    'Should I park Felt until January?',
    'Not entirely. The library test answers the one question that matters, whether people stop for threads, and it needs only a few hours a week once it starts.',
  ] },
];

const fill = (s: string) => s
  .replace(/\{t:([\w-]+)\}/g, (_, k) => tid(k))
  .replace(/\{sample\}/g, () => `${location.origin}${BASE}sample/`)
  .replace(/\{dueDay\}/g, () => dayFrom(ROWS.find(r => r.key === 'scope')!.ask!.due!).toLocaleDateString(undefined, { weekday: 'long' }));
/** A row's text, with its due date written as the reply states it (YYYY-MM-DD). */
const text = (r: Row, s: string) => fill(s).replace(/\{due\}/g, () => ymd(dayFrom(r.ask?.due ?? 0)));
const rows = (level: SampleLevel) => ROWS.filter(r => (r.tier ?? 0) <= LEVEL[level]);
/** When each turn was written: the last `hours` ago, earlier ones `gap` hours apart. */
const turnAt = (r: { hours: number; gap?: number; turns: string[] }, i: number) => Date.now() - (r.hours + (r.turns.length - 1 - i) * (r.gap ?? 0.4)) * HOUR;
const turnId = (key: string, i: number) => mid(`${key}:${i}`);
const lastIndex = (r: Row, role: 'user' | 'assistant') => { for (let i = r.turns.length - 1; i >= 0; i--) if ((i % 2 ? 'assistant' : 'user') === role) return i; return -1; };

/** A row as Work lists it (server/sidebar.ts, Item). */
function item(r: Row, spaceName?: string) {
  const user = lastIndex(r, 'user'), reply = lastIndex(r, 'assistant');
  const idle = !r.state;
  // As Amp's list gives it (server/sidebar.ts): work that stopped with an error has finished too, with no finished reply.
  const finishedAt = (idle || r.state === 'error') && reply >= 0 ? iso(turnAt(r, reply)) : null;
  return {
    id: tid(r.key), kind: r.kind, title: fill(r.title), updatedAt: iso(turnAt(r, r.turns.length - 1)),
    unread: Boolean(r.unread), state: r.state ?? 'idle', pinned: Boolean(r.pinned),
    projectId: r.project && projectId(r.project), projectName: r.project && PROJECTS[r.project].name,
    repo: r.project && r.kind === 'chat' ? PROJECTS[r.project].repo : null, model: r.kind === 'space' ? null : r.model ?? 'smart',
    status: r.status && fill(r.status), waitingOnInput: r.status ? Boolean(r.waiting) : null, asking: r.waiting && r.status ? fill(r.status) : null,
    answeredAt: user >= 0 ? iso(turnAt(r, user)) : null, finishedAt, finished: idle && finishedAt ? turnId(r.key, reply) : null, archived: Boolean(r.archived),
    commits: r.commits ?? 0, startedBy: r.under ? tid(r.under) : r.space ? tid(r.space) : null,
    ...(spaceName ? { spaceName } : {}),
  };
}
const spaceTitle = (r: Row) => r.space ? ROWS.find(s => s.key === r.space)!.title : undefined;

function sidebar(level: SampleLevel) {
  const live = rows(level).filter(r => !r.archived);
  const items = live.map(r => item(r));
  const byTime = (a: { updatedAt: string }, b: { updatedAt: string }) => b.updatedAt.localeCompare(a.updatedAt);
  const loose = live.filter(r => !r.pinned && r.kind === 'chat' && !r.space).map(r => item(r));
  const spaces = live.filter(r => !r.pinned && r.kind === 'space').map(r => item(r));
  const projects = (Object.keys(PROJECTS) as ProjectKey[]).map(k => ({
    id: projectId(k), name: PROJECTS[k].name, namespace: NS, repo: PROJECTS[k].repo,
    spaces: spaces.filter(i => i.projectId === projectId(k)).sort(byTime), chats: loose.filter(i => i.projectId === projectId(k)).sort(byTime),
  }));
  const last = (p: { spaces: { updatedAt: string }[]; chats: { updatedAt: string }[] }) => [...p.spaces, ...p.chats].map(i => i.updatedAt).sort().at(-1) ?? '';
  projects.sort((a, b) => last(b).localeCompare(last(a)) || a.name.localeCompare(b.name));
  return {
    work: items, coverage: { loaded: items.length, limit: 200, complete: false },
    pinned: live.filter(r => r.pinned).map(r => item(r, spaceTitle(r))).sort(byTime),
    projects, spaces: spaces.filter(i => !i.projectId).sort(byTime), recent: loose.filter(i => !i.projectId).sort(byTime),
  };
}

/** A Space's threads (server/sidebar.ts, spaceThreads): newest first, archived last, each under the thread that started it. */
function spaceThreads(space: string, level: SampleLevel) {
  const kids = rows(level).filter(r => r.space === space).map(r => ({ r, i: item(r) }))
    .sort((a, b) => Number(a.i.archived) - Number(b.i.archived) || b.i.updatedAt.localeCompare(a.i.updatedAt));
  const out: any[] = [];
  for (const k of kids.filter(k => !k.r.under || !kids.some(p => p.r.key === k.r.under && p.r.archived === k.r.archived))) {
    out.push({ ...k.i, depth: 0 });
    for (const c of kids.filter(c => c.r.under === k.r.key && c.r.archived === k.r.archived)) out.push({ ...c.i, depth: 1 });
  }
  return out;
}

/** A lane the person named as this week's priority, as a Priority demo state sets it (Home ranks its asks first). */
export type SampleFocus = keyof typeof PROJECTS;
/** Cue's record for this level: every ask from the rows here, oldest first, as catch-up writes them, with the priority if one is named. */
export function sampleCue(level: SampleLevel, focus?: SampleFocus) {
  const subjects: CueRecord['subjects'] = [], asks: CueRecord['asks'] = [];
  const mine = rows(level).filter(r => r.waiting || r.ask)
    .map(r => ({ r, turn: r.ask?.turn ?? lastIndex(r, 'assistant') }))
    .sort((a, b) => turnAt(a.r, a.turn) - turnAt(b.r, b.turn));
  for (const { r, turn } of mine) {
    const a = r.ask ?? {}, reply = text(r, r.turns[turn]);
    const paragraphs = reply.split(/\n\s*\n/);
    const plain = (p: string) => p.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    // Flagged: the reply's closing question and first paragraph, the thread's title as subject, nothing blocked.
    const question = a.question ? fill(a.question) : paragraphs.at(-1)!.split(/(?<=[.!?])\s+/).at(-1)!;
    const subject = `s-${tid(r.key)}`, message = turnId(r.key, turn);
    subjects.push({ id: subject, title: a.topic ?? fill(r.title).slice(0, 80), project: r.project ? { id: projectId(r.project), name: PROJECTS[r.project].name } : null });
    const openedAt = turnAt(r, turn) + 60_000;
    const settledAt = a.settled ? (turn + 1 < r.turns.length ? turnAt(r, turn + 1) : turnAt(r, turn) + 24 * HOUR) + 120_000 : null;
    const parkedUntil = a.parked == null ? null : dayFrom(a.parked).setHours(9, 0, 0, 0);
    asks.push({
      id: `a-${hex(`${tid(r.key)}\n${message}`, 24)}`, subject,
      state: a.settled ? 'resolved' : a.parked !== undefined ? 'parked' : 'open', returnAt: parkedUntil,
      openedAt, updatedAt: settledAt ?? (a.parked !== undefined ? openedAt + 2 * HOUR : openedAt), outcome: a.settled ?? null, pending: null,
      question, summary: a.summary ? fill(a.summary) : plain(paragraphs[0]), blocking: a.blocking ?? null,
      dueAt: a.due === undefined ? null : Date.parse(`${ymd(dayFrom(a.due))}T23:59:59Z`),
      sources: [{ thread: tid(r.key), message, hash: hex(`hash:${r.key}:${turn}`, 64) }],
      ...(a.show ? { show: fill(a.show) } : {}),
    });
  }
  const record: CueRecord = { revision: subjects.length + asks.length + (focus ? 1 : 0), subjects, asks, priorities: focus ? [{ id: `p-${focus}`, text: `${PROJECTS[focus].name} first this week`, origin: 'user', projects: [projectId(focus)], expiresAt: null, retiredAt: null }] : [], visits: [], directions: [] };
  const now = Date.now(), pins = new Set(rows(level).filter(r => r.pinned && !r.archived).map(r => tid(r.key)));
  const deck = cueOpenAsks(record, now, pins).map(a => ({ id: a.id, urgent: cuePressing(a, now) }));
  return { generation: 'sample', record, deck, staleSources: [], unavailable: { asks: [], visits: [], subjects: [] } };
}

/** Puck conversations as Amp's Puck list gives them: pinned first, then newest. */
const puck = () => PUCK.map(p => ({ id: tid(p.key), title: p.title, updatedAt: iso(turnAt(p, p.turns.length - 1)), pinned: Boolean(p.pinned) }))
  .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));

/** Amp's schedules (`listAutomations`, as /api/automations returns them), on rows in this level. */
function schedules(level: SampleLevel) {
  const at = (days: number, hour: number) => dayFrom(days).setHours(hour, 0, 0, 0);
  /** The next time a schedule on these weekdays (0 Sunday) at this hour runs; its last run is found per thread below. */
  const runs = (days: number[], hour: number) => {
    let next = 0;
    for (let d = 0; d <= 7 && !next; d++) if (days.includes(dayFrom(d).getDay()) && at(d, hour) > Date.now()) next = at(d, hour);
    return { nextRunAt: iso(next), days, hour };
  };
  /** A run posts in its thread, so the last run is the latest slot no later than the thread's last activity. */
  const lastRun = (days: number[], hour: number, before: number) => {
    for (let d = 0; d >= -14; d--) if (days.includes(dayFrom(d).getDay()) && at(d, hour) <= before) return iso(at(d, hour));
    return null;
  };
  // The reminder ran just before the person asked for the proposal in its thread.
  const once = Math.floor(turnAt(ROWS.find(r => r.key === 'scope')!, 0) / HOUR) * HOUR - HOUR;
  const list = [
    { key: 'build-check', title: 'Amp Client check-in', schedule: 'Weekdays, 8:00 AM', target: 'build', ...runs([1, 2, 3, 4, 5], 8),
      prompt: 'Check each thread in this Space. Post one line for each thread that changed since yesterday, and say which ones need a decision from me.' },
    { key: 'leads-scan', title: 'Weekly leads scan', schedule: 'Mondays, 8:00 AM', target: 'leadsroundup', ...runs([1], 8),
      prompt: 'Scan for consulting leads that fit the three packages. Post what is new in a table, ranked by fit.' },
    { key: 'test-check', title: 'Felt test check', schedule: 'Every day, 7:00 AM', target: 'felttest', ...runs([0, 1, 2, 3, 4, 5, 6], 7), lastRunError: 'The run stopped before it finished.',
      prompt: 'Check the library test threads and post what is still open before the test starts.' },
    { key: 'weekly', title: 'Weekly review', schedule: 'Fridays, 4:00 PM', target: 'weeklynotes', ...runs([5], 16),
      prompt: 'Write this week\'s review from the threads that changed: what moved in each lane, and what is next.' },
    { key: 'latency', title: 'Nightly latency run', schedule: 'Every day, 2:00 AM', target: 'latency', ...runs([0, 1, 2, 3, 4, 5, 6], 2), enabled: false, disabledReason: 'user-paused', nextRunAt: null,
      prompt: 'Time 40 calls on the newest build with each voice model and post the median reply delay.' },
    { key: 'proposal-reminder', title: 'Start the Northwind proposal', schedule: `Once, ${new Date(once).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, target: 'scope', days: [], hour: 9, nextRunAt: null, lastRunAt: iso(once), enabled: false, disabledReason: 'schedule-exhausted',
      prompt: 'Remind me to draft the Northwind proposal from the discovery notes.' },
  ];
  const here = rows(level);
  return list.flatMap(({ key, target, days, hour, ...s }) => {
    const t = here.find(r => r.key === target && !r.archived);
    // A schedule on a thread in a Space carries the Space; one on the Space itself has none (server/sidebar.ts, spaceIds).
    return t ? [{ id: uuid(`schedule:${key}`), enabled: true, disabledReason: null as string | null, lastRunError: null as string | null,
      lastRunAt: lastRun(days, hour, turnAt(t, t.turns.length - 1)), ...s,
      threadId: tid(t.key), threadTitle: fill(t.title), spaceId: t.space ? tid(t.space) : null }] : [];
  });
}

/** Unknown reads stay local too: new helper endpoints may contain personal data. */
export function sampleAnswer(path: string, level: SampleLevel = 'normal'): { status: number; body: unknown } {
  const ok = (body: unknown) => ({ status: 200, body });
  const missing = (error: string) => ({ status: 404, body: { error } });
  if (path === 'signed-in') return ok({ ok: true });
  if (path === 'account') return ok({ name: 'Sample Owner', email: 'sample@example.com', picture: null });
  if (path === 'settings') return ok({ theme: null, updates: 'ask', checkEverySecs: 0, applyAfterSecs: 60 });
  if (path === 'composer-settings') return ok({ sendBehavior: 'steer', enterKey: 'send', suggestedReplies: false });
  if (path === 'models') return ok({ models: [] });
  if (path === 'puck/settings') return ok({ avatar: { image: '', thumbnail: '' }, model: { model: 'sample' }, pinned: true, fast: false });
  if (/^cue\/discussion(?:\?|$)/.test(path)) return ok([]);
  if (path === 'sidebar') return ok(sidebar(level));
  if (path === 'coordinator') { const w = sidebar(level).work; return ok({ scope: { kind: 'personal', ownerId: 'sample' }, helperId: 'sample', work: w, conversations: puck(), coverage: { loaded: w.length, limit: 200, complete: false }, observedAt: new Date().toISOString() }); }
  if (path === 'cue') return ok(sampleCue(level));
  if (path === 'cue/catch-up') return ok({ first: false });
  if (path === 'cue/directions') return ok({ enabled: false, directions: [] });
  if (path === 'puck') return ok(puck());
  if (path === 'projects') return ok((Object.keys(PROJECTS) as ProjectKey[]).map(k => ({ id: projectId(k), name: PROJECTS[k].name, namespace: NS })));
  if (path === 'projects/archived') return ok([{ id: uuid('project:frame-v0'), name: 'Frame Prototype v0', namespace: NS, archived: true }]);
  if (path === 'archived') return ok(ROWS.filter(r => r.archived).map(r => item(r)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  if (path === 'automations') return ok(schedules(level));
  if (path.startsWith('automations/')) { const s = schedules(level).find(a => path === `automations/${a.id}`); return s ? ok(s) : missing('Schedule not found'); }
  if (path === 'boxes') return ok([{ id: uuid('box:felt-test'), name: 'felt-test', namespace: NS }, { id: uuid('box:proposals'), name: 'proposals', namespace: NS }]);
  if (path === 'runner/dirs') return ok(['/Users/sample/Code/amp-client', '/Users/sample/Code/consulting', '/Users/sample/Code/felt']);
  if (path === 'titles') return ok(Object.fromEntries([
    ...ROWS.map(r => { const i = item(r); return [i.id, { title: i.title, space: r.kind === 'space', archived: i.archived, state: i.state, status: i.status, commits: null, updatedAt: i.updatedAt }]; }),
    ...puck().map(p => [p.id, { title: p.title, space: false, archived: false, state: 'idle', status: null, commits: null, updatedAt: p.updatedAt }]),
  ]));
  const topic = /^coordinator\/topics\/(T-[\w-]+)$/.exec(path);
  if (topic) { const p = puck().find(p => p.id === topic[1]); return p ? ok(p) : missing('Requested personal Puck topic is unavailable'); }
  const space = /^spaces\/(T-[\w-]+)\/(threads|catchup)$/.exec(path);
  if (space) {
    const s = ROWS.find(r => r.kind === 'space' && tid(r.key) === space[1]);
    if (space[2] === 'threads') return ok(s ? spaceThreads(s.key, level) : []);
    if (!s?.readThrough) return ok({ since: null, threads: [] });
    const since = iso(Date.now() - s.readThrough * HOUR);
    return ok({ since, threads: spaceThreads(s.key, level).filter(t => t.updatedAt > since).map(t => ({ id: t.id, title: t.title, status: t.status, state: t.state, archived: t.archived, updatedAt: t.updatedAt })) });
  }
  return missing('Not in the sample data');
}

/** A sample chat's, Space's or Puck conversation's history, as the chat reader's events; null for any other thread. */
export function sampleThread(id: string) {
  const r: Row | undefined = ROWS.find(x => tid(x.key) === id);
  const p = PUCK.find(x => tid(x.key) === id);
  const t = r ?? p;
  if (!t) return null;
  const say = (s: string) => r ? text(r, s) : fill(s);
  const messages = t.turns.map((s, i) => ({ messageId: turnId(t.key, i), role: i % 2 ? 'assistant' : 'user', createdAt: iso(turnAt(t, i)), content: [{ type: 'text', text: say(s) }], ...(i % 2 ? { state: { type: 'complete' } } : {}) }));
  return [
    { method: 'thread_title', params: { title: fill(t.title) } },
    // A Space shows its posts first, as Amp's Space view does; its agent's transcript is the same exchange.
    ...(r?.kind === 'space' ? [{ method: 'space_chat', params: { messages: messages.map(m => ({ messageId: m.messageId, author: m.role === 'user' ? { type: 'user', userId: 'sample' } : { type: 'agent' }, content: m.content, createdAt: m.createdAt })) } }] : []),
    ...messages.map(message => ({ method: 'message_added', params: { message } })),
    { method: 'agent_state', params: { state: r?.state ?? 'idle', agentMode: p ? 'puck' : r?.kind === 'space' ? 'project-puck' : r?.model ?? 'smart' } },
  ];
}
