/**
 * Sample Data (developer only, Demo States panel): the whole app shows made-up work instead of the person's, in this
 * tab until switched back to Live Data. The page answers the reads that carry the person's work (Work, Home's asks,
 * chats, Spaces, Puck conversations, schedules, boxes, archived chats); settings and the account stay real. Like a demo
 * state it sends nothing and keeps no drafts (ui/lib/demo-states.ts, ui/lib/api.ts), and a demo state applies on top of it.
 *
 * The world is one fictional person's week: a small studio that makes Ledger, an invoicing app, plus its iOS app,
 * website, design system, one client and some notes. Every value has the shape Cue reads from Amp (server/sidebar.ts,
 * server/api.ts) and Cue's own record (server/cue-store.ts), and asks follow the producer's rules (server/cue-producer.ts):
 * a flagged reply's ask is its closing question with the reply's first paragraph and never blocks; only a Puck reading
 * gives a short topic, blocking work, or a due date, and a due date only when the reply states it.
 */
import { BASE } from './api.ts';

const KEY = 'cue:sample';
export function sampleOn() { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setSample(on: boolean) {
  try { if (on) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); } catch { /* Storage denied: Live Data only. */ }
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

const NS = 'brightfield';
const PROJECTS = {
  ledger: { name: 'Ledger', repo: 'brightfield/ledger' },
  ios: { name: 'Ledger iOS', repo: 'brightfield/ledger-ios' },
  site: { name: 'Website', repo: 'brightfield/website' },
  tokens: { name: 'Design System', repo: 'brightfield/design-tokens' },
  bakery: { name: 'Meadow Bakery', repo: 'brightfield/meadow-bakery' },
  notes: { name: 'Notes', repo: 'brightfield/notes' },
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
  state?: 'streaming' | 'running_tools' | 'compacting';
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
const SETTLED_GONE = 'Settled: its work was archived or is no longer available.';
const SETTLED_ELSEWHERE = 'Settled: you answered it in Puck: "Bill the menu work at the hourly rate, they asked for it"';

const ROWS: Row[] = [
  // Ledger: the launch Space and its threads.
  { key: 'launch', kind: 'space', title: 'Ledger 2.0 launch', project: 'ledger', hours: 0.6, gap: 10, pinned: true, unread: true, status: 'Tracking five launch threads', readThrough: 15, turns: [
    'The 2.0 launch goes out next week. Keep the launch threads moving and tell me what needs a decision.',
    'Four threads are working on the launch:\n\n- [Stripe tax for EU invoices](https://ampcode.com/threads/{t:vat}) is ready to turn on and needs your call\n- [Migrate invoices table to new schema](https://ampcode.com/threads/{t:migrate}) is in its dry run\n- [Launch announcement email](https://ampcode.com/threads/{t:email}) has two subject lines for you\n- [Recurring invoices skip weekends](https://ampcode.com/threads/{t:recurring}) is in progress\n\nI will post here when one of them changes.',
    'Send the email after the release notes are up, not before.',
    'Done. The email thread now sends on the release day, an hour after the release notes. The backfill on staging finished overnight with three one-cent differences, all from the old rounding rule.',
  ] },
  { key: 'vat', kind: 'chat', title: 'Stripe tax for EU invoices', project: 'ledger', space: 'launch', hours: 1.5, unread: true, tier: 2, waiting: true, status: 'Charge VAT on EU invoices?', turns: [
    'Set up Stripe Tax for EU customers before the launch. Use the address fields we already collect.',
    'Stripe Tax is set up in test mode, and checkout now asks for a country and an optional VAT ID. 38 of the 412 active EU customers have no VAT ID on file, so they would pay VAT from their next invoice.\n\nThe invoice suite passes (126 tests), and the PDF shows the tax line and the reverse-charge note where it applies.\n\nTurning it on in live mode changes what those 38 customers pay. Charge VAT on EU invoices from the next billing cycle?',
  ] },
  { key: 'migrate', kind: 'chat', title: 'Migrate invoices table to new schema', project: 'ledger', space: 'launch', hours: 0.1, state: 'running_tools', model: 'deep', status: 'Running the migration dry run on staging', turns: [
    'Write the migration for the new invoices schema and dry-run it against the staging copy.',
    'The migration is written. It adds a `line_items` table, moves the totals out of JSON into columns, and keeps the old column until the backfill is checked.',
    'Looks right. Go ahead with the dry run.',
  ] },
  { key: 'backfill', kind: 'chat', title: 'Backfill invoice totals on staging', project: 'ledger', space: 'launch', under: 'migrate', hours: 9, status: 'Backfilled 12,408 invoices on staging', turns: [
    'Backfill the new total columns on staging from the line items, and list any invoice whose totals disagree.',
    'Backfilled 12,408 invoices on staging in 4 minutes. Three invoices disagree by one cent, and all three come from the old rounding rule; the new totals are correct.\n\nThe list is in `scripts/backfill-report.csv`.',
  ] },
  { key: 'email', kind: 'chat', title: 'Launch announcement email', project: 'ledger', space: 'launch', hours: 6, unread: true, tier: 2, model: 'rush', status: 'Drafted the launch email', ask: { topic: 'Launch Email Subject', question: 'Which subject line goes to the full list?', summary: 'The launch email is drafted for the release-day send. One subject line names the new invoice features; the other leads with EU tax support, which only holds if VAT goes live.', blocking: 'the launch email send', due: 2 }, turns: [
    'Draft the launch announcement for the full list. Keep it under 200 words.',
    'The email is drafted at 184 words and links to the release notes. It is set to go out on {due}, an hour after the release notes.\n\nTwo subject lines:\n\n- A: "Ledger 2.0: recurring invoices and a faster import"\n- B: "Ledger now handles EU VAT for you"\n\nB matches what customers asked for most in support, but it promises tax handling that ships only if VAT goes live. Which subject line should go to the full list?',
  ] },
  { key: 'typst', kind: 'chat', title: 'Spike: PDF invoices with Typst', project: 'ledger', space: 'launch', hours: 96, gap: 20, archived: true, status: 'Compared Typst with the current PDF renderer', ask: { topic: 'Typst PDF Spike', question: 'Replace the PDF renderer with Typst after the launch?', summary: 'Typst renders an invoice in 40 ms against 900 ms today and fixes the page-break bug, but it needs its own build step.', turn: 1, settled: SETTLED_GONE }, turns: [
    'Try Typst for invoice PDFs and compare it with what we use now.',
    'Typst renders a typical invoice in 40 ms, against 900 ms with the current renderer, and long invoices no longer split a line item across pages. It needs its own build step in the deploy.\n\nReplace the PDF renderer with Typst after the launch?',
    'Not now. Archive this and we can come back to it.',
    'Archived the branch notes in `docs/spikes/typst.md`.',
  ] },
  // Ledger: chats outside the Space.
  { key: 'recurring', kind: 'chat', title: 'Recurring invoices skip weekends', project: 'ledger', hours: 0.05, state: 'streaming', status: 'Adding the weekend rule to the scheduler', turns: [
    'Recurring invoices that fall on a weekend should go out the Friday before. Make it an option on each schedule, on by default for new ones.',
  ] },
  { key: 'csv', kind: 'chat', title: 'Fix CSV import date parsing', project: 'ledger', hours: 3, gap: 7, unread: true, commits: 2, status: 'Fixed day-first dates in the CSV import', ask: { topic: 'CSV Date Format', question: 'Treat ambiguous dates as day-first for EU accounts?', summary: 'Xero exports from EU accounts write the day first, so 1,102 imported rows landed in the wrong month.', turn: 1, settled: SETTLED_REPLY }, turns: [
    'Imports from Xero put some dates in the wrong month. Find out why.',
    'The importer reads 03/04 as March 4. Xero exports from EU accounts write the day first, so every date with a day under 13 lands in the wrong month. 1,102 imported rows are affected.\n\nI can use the account\'s region to read ambiguous dates as day-first. Treat ambiguous dates as day-first for EU accounts?',
    'Yes, day-first for EU accounts. Fix the rows already imported too.',
    'Fixed. EU accounts now read ambiguous dates day-first, and a one-time script moved the 1,102 rows to the right month. A test covers both formats.\n\nThe fix is on the `fix-csv-dates` branch, ready to merge.',
  ] },
  { key: 'deps', kind: 'chat', title: 'Dependency upgrades', project: 'ledger', hours: 76, tier: 2, waiting: true, status: 'Upgrade to Postgres 17 before launch?', turns: [
    'Check which dependencies need upgrades this month.',
    'Upgraded 23 packages with patch and minor releases, and all tests pass. Two upgrades are held for you: Postgres 15 to 17, which needs a 10-minute maintenance window, and Svelte 5.40, which changes how two forms validate.\n\nThe Svelte change can wait. The Postgres upgrade is safer before the launch traffic than after it. Upgrade to Postgres 17 before the launch?',
  ] },
  { key: 'errors', kind: 'chat', title: 'Error tracking costs', project: 'ledger', hours: 100, status: 'Compared three error tracking options', ask: { topic: 'Error Tracking Service', question: 'Move error tracking to a self-hosted service?', show: '| Option | Monthly cost | Upkeep |\n| --- | --- | --- |\n| Current plan | $89, then $179 | None |\n| Smaller hosted plan | $49 | None, but 30-day history |\n| Self-hosted | About $12 | About an hour a month |', summary: 'The current plan costs $89 a month and will about double with launch traffic. A self-hosted option costs about $12 a month plus an hour of upkeep each month.', parked: null }, turns: [
    'Our error tracking bill keeps growing. Compare the options.',
    'The current plan costs $89 a month, and at the launch traffic estimate it moves to the $179 tier. I compared it with a cheaper hosted plan and a self-hosted install:\n\n| Option | Monthly cost | Upkeep |\n| --- | --- | --- |\n| Current plan | $89, then $179 | None |\n| Smaller hosted plan | $49 | None, but 30-day history |\n| Self-hosted | About $12 | About an hour a month |\n\nMove error tracking to a self-hosted service, or stay on the hosted plan?',
  ] },
  { key: 'refunds', kind: 'chat', title: 'Partial refunds', project: 'ledger', hours: 31, tier: 3, status: 'Mapped three partial refund cases', ask: { topic: 'Partial Refund Handling', question: 'Issue a credit note or a negative invoice for partial refunds?', summary: 'Ledger handles full refunds only. Accountants in the interviews expected credit notes; a negative invoice is simpler to build but some countries do not accept it.' }, turns: [
    'Customers keep asking for partial refunds. Work out how Ledger should handle them.',
    'Ledger refunds whole invoices only. I mapped three partial cases: one line refunded, a discount after the fact, and a refund split across two payments.\n\nThere are two ways to record them. A credit note is what accountants expect, and it is required in some EU countries. A negative invoice is simpler to build but is not accepted everywhere. Should partial refunds issue a credit note or a negative invoice?',
  ] },
  // Ledger iOS.
  { key: 'testflight', kind: 'chat', title: 'TestFlight build 1.4 (212)', project: 'ios', hours: 5, unread: true, tier: 1, waiting: true, status: 'Send build 212 to external testers?', turns: [
    'Archive and upload 1.4 to TestFlight.',
    'Build 1.4 (212) is processed and installed for the internal group. The receipt scanner and the iPad split view fix both work on the three test devices, and no crashes came in over the last 4 hours.\n\nExternal testers need Beta App Review, which usually takes about a day. Send build 212 to the external testers now?',
  ] },
  { key: 'ipad', kind: 'chat', title: 'Crash on iPad split view', project: 'ios', hours: 20, gap: 5, status: 'Fixed the crash on iPad split view', ask: { topic: 'iPad Split View Fix', question: 'Ship the split view fix in 1.4 instead of 1.5?', summary: 'The receipts list crashed when the app was resized in split view. The fix is small and tested on three iPads.', turn: 1, settled: SETTLED_REPLY }, turns: [
    'The app crashes when I open it next to Safari on the iPad. Find out why.',
    'The receipts list kept a layout from the full-width size, and resizing into split view read past the end of the list. The fix recomputes the layout on resize; it is tested on three iPads in every split size.\n\nShip the split view fix in 1.4 instead of 1.5?',
    'Yes, put it in 1.4.',
    'Merged into the 1.4 branch. It is in build 212.',
  ] },
  { key: 'offline', kind: 'chat', title: 'Offline mode for receipts', project: 'ios', hours: 50, tier: 3, status: 'Wrote the offline sync plan', ask: { topic: 'Offline Receipt Photos', question: 'Keep receipt photos on the device only, or sync them too?', summary: 'Receipts can now be captured offline and sync when the phone reconnects. Syncing photos too costs about 2 MB per receipt in storage.' }, turns: [
    'Plan offline mode for receipts. People scan them in places with no signal.',
    'The plan is in `docs/offline-receipts.md`. Receipts are saved on the device first and sync when the phone reconnects; conflicts keep both copies and ask.\n\nPhotos are the open question. Syncing them lets people see receipts on the web, but it costs about 2 MB a receipt in storage. Keep receipt photos on the device only, or sync them too?',
  ] },
  { key: 'screens', kind: 'chat', title: 'App Store screenshots', project: 'ios', hours: 9, tier: 3, waiting: true, status: 'Light or dark App Store screenshots?', turns: [
    'Make new App Store screenshots for 1.4.',
    'Made two sets of six screenshots for the 6.9-inch and 13-inch sizes, one in the light theme and one in the dark theme. Both are in `fastlane/screenshots`.\n\nUse the light or the dark set for the App Store listing?',
  ] },
  // Website: a Space for the refresh.
  { key: 'refresh', kind: 'space', title: 'Website refresh', project: 'site', hours: 4, gap: 24, status: null, readThrough: 30, turns: [
    'Refresh the website for the 2.0 launch: new pricing page and screenshots, same structure.',
    'Started [Pricing page copy](https://ampcode.com/threads/{t:pricing}) and [Deploy the preview to the website box](https://ampcode.com/threads/{t:preview}). The preview is up on the website box.',
    'The pricing copy reads well. Keep the plan names as they are.',
    'Kept them. The pricing thread has one question left for you about the order of prices.',
  ] },
  { key: 'pricing', kind: 'chat', title: 'Pricing page copy', project: 'site', space: 'refresh', hours: 4, unread: true, tier: 2, waiting: true, status: 'Show annual prices first?', turns: [
    'Rewrite the pricing page copy for the three plans. Keep the plan names.',
    'The pricing copy is done for all three plans, and the comparison table now lists recurring invoices and EU tax.\n\nThe page shows monthly prices first today. Showing annual prices first, with the saving marked, tends to lift annual sign-ups, but it makes the entry price look higher. Show annual prices first on the pricing page?',
  ] },
  { key: 'preview', kind: 'chat', title: 'Deploy the preview to the website box', project: 'site', space: 'refresh', hours: 9, model: 'rush', status: 'Deployed the preview to the website box', turns: [
    'Deploy the refresh branch to the website box as a preview.',
    'Deployed the `refresh` branch to the website box. All 14 pages load, and the Lighthouse scores match the live site except the pricing page, which is 4 points lower because of the new comparison table images.',
  ] },
  { key: 'blog', kind: 'chat', title: 'Ledger turns two post', project: 'site', hours: 30, tier: 3, status: 'Drafted the Ledger turns two post', ask: { topic: 'Revenue in Anniversary Post', question: 'Publish the revenue numbers in the Ledger turns two post?', summary: 'The draft covers two years of releases and customer growth. Two paragraphs give monthly revenue, which no earlier post has shared.' }, turns: [
    'Draft a post for Ledger\'s second birthday from the changelog and the monthly notes.',
    'The draft is in `content/blog/ledger-turns-two.md`, about 900 words. It covers the four big releases, the import rewrite and the growth in customers.\n\nTwo paragraphs give monthly revenue, which no earlier post has shared. Publish the revenue numbers, or keep them out?',
  ] },
  { key: 'cookies', kind: 'chat', title: 'Cookie banner', project: 'site', hours: 52, tier: 3, status: 'Checked which cookies the site sets', ask: { topic: 'Cookie Banner', question: 'Remove the cookie banner now that analytics sets no cookies?', summary: 'Since the analytics change, the site sets only one cookie, for the session, which needs no consent banner.' }, turns: [
    'Check whether we still need the cookie banner.',
    'Since the analytics change three months ago, the site sets one cookie: the session cookie for signed-in pages. Strictly necessary cookies need no consent, so the banner no longer has anything to ask about.\n\nRemove the cookie banner from the website?',
  ] },
  // Design System.
  { key: 'tokens', kind: 'chat', title: 'Dark mode color tokens', project: 'tokens', hours: 7, pinned: true, unread: true, tier: 1, status: 'Proposed 14 dark mode tokens', ask: { topic: 'Secondary Text Contrast', question: 'Raise contrast on secondary text to pass AA?', summary: 'Secondary text in dark mode measures 3.9:1, below the 4.5:1 AA minimum. Raising it to 4.6:1 passes, but secondary text then looks closer to body text.', blocking: 'dark mode in Ledger' }, turns: [
    'Propose dark mode tokens for the design system, mapped from the light ones.',
    'Proposed 14 dark mode tokens in `tokens/dark.json`, each mapped from its light token. Ledger\'s dark mode branch is waiting on them.\n\nOne needs your call. Secondary text measures 3.9:1 against the dark background, below the 4.5:1 AA minimum. Raising it to 4.6:1 passes, but secondary text then looks closer to body text. Raise it to pass AA, or keep the softer look?',
  ] },
  { key: 'buttons', kind: 'chat', title: 'Button component audit', project: 'tokens', hours: 75, tier: 3, status: 'Listed 9 button variants to merge', ask: { topic: 'Ghost and Link Buttons', question: 'Merge the ghost and link buttons into one?', summary: 'The audit found 9 button variants across Ledger and the website. Ghost and link buttons differ only in padding.' }, turns: [
    'Audit our button components across Ledger and the website.',
    'Found 9 button variants. Five are used once and can map to the main three. Ghost and link buttons differ only in padding, and 31 places use one where the other would do.\n\nMerge the ghost and link buttons into one?',
  ] },
  // A client.
  { key: 'preorder', kind: 'chat', title: 'Custom cake preorder form', project: 'bakery', hours: 2, unread: true, tier: 1, status: 'Built the cake preorder form', ask: { topic: 'Preorder Cutoff', question: 'Close cake preorders two days or three days before pickup?', summary: 'The preorder form is built and tested. The bakery needs the cutoff by {dueDay} to print the new menu cards; two days takes more orders but leaves one day to bake.', due: 2 }, turns: [
    'Build a custom cake preorder form for the bakery site. Pickup slots, a deposit, and a cutoff before pickup.',
    'The preorder form is built and tested: 30-minute pickup slots, a 25% deposit through their Stripe account, and an email receipt. It is on the staging site.\n\nThe bakery needs the cutoff by {due} to print the new menu cards. Two days before pickup takes more orders but leaves one day to bake. Close cake preorders two days or three days before pickup?',
  ] },
  { key: 'invoice', kind: 'chat', title: '{lastMonth} invoice for Meadow Bakery', project: 'bakery', hours: 26, gap: 4, status: 'Sent the {lastMonth} invoice', ask: { topic: 'Bakery Invoice', question: 'Bill the extra menu work at the agreed hourly rate?', summary: 'The {lastMonth} invoice covers the retainer plus 6 hours of menu changes they asked for outside it.', turn: 1, settled: SETTLED_ELSEWHERE }, turns: [
    'Draft the {lastMonth} invoice for Meadow Bakery.',
    'The invoice covers the monthly retainer plus 6 hours of menu changes they asked for outside it.\n\nBill the extra menu work at the agreed hourly rate?',
    'Yes, at the agreed rate. Send it.',
    'Sent from Ledger, due in 14 days.',
  ] },
  // Notes.
  { key: 'interviews', kind: 'chat', title: 'Interview synthesis: freelancers', project: 'notes', hours: 22, tier: 3, status: 'Summarized six freelancer interviews', ask: { topic: 'Next Interview Group', question: 'Next round: small agencies or solo freelancers?', summary: 'Six interviews are summarized. Solo freelancers want faster invoicing; the two who run small agencies asked for team seats, which Ledger lacks.' }, turns: [
    'Summarize the six freelancer interviews in `interviews/`.',
    'The summary is in `interviews/summary.md`. Solo freelancers care most about how fast they can send an invoice. The two who run small agencies asked for team seats and approvals, which Ledger lacks.\n\nThe next round has room for five interviews. Next round: small agencies or solo freelancers?',
  ] },
  { key: 'reading', kind: 'chat', title: 'Reading notes: pricing small tools', project: 'notes', hours: 45, status: 'Summarized seven articles on pricing', turns: [
    'Summarize the pricing articles I saved this month.',
    'Summarized seven articles in `reading/pricing.md`. The common advice: price on the outcome, keep three plans, and raise prices for new customers first.',
  ] },
  // No project.
  { key: 'accountant', kind: 'chat', title: 'Reply to the accountant', project: null, hours: 52, tier: 3, waiting: true, status: 'Send the {quarter} estimate as it is?', turns: [
    'Draft a reply to the accountant with the {quarter} estimate from Ledger.',
    'The reply is drafted with the {quarter} estimate from Ledger\'s reports: revenue, expenses by category, and the estimated tax payment. Two invoices from this month are still unpaid, so the estimate may move.\n\nSend the {quarter} estimate as it is?',
  ] },
  { key: 'photos', kind: 'chat', title: 'Rename trip photos by date', project: null, hours: 80, model: 'rush', status: 'Renamed 214 photos by date', turns: [
    'Rename the photos in ~/Pictures/Trip by the date they were taken.',
    'Renamed 214 photos to `YYYY-MM-DD HH.MM.SS` from their camera dates. Six had no date, so they keep their names in a `no-date` folder.',
  ] },
  { key: 'desk', kind: 'chat', title: 'Compare standing desks', project: null, hours: 120, status: 'Compared four standing desks under $700', turns: [
    'Compare standing desks under $700 that fit a 140 cm wall.',
    'Four desks fit. The two with dual motors are steadier at full height; the table compares width, range, noise and warranty.',
  ] },
  { key: 'weekly', kind: 'space', title: 'Weekly review', project: null, hours: 98, status: null, readThrough: 98, turns: [
    'Every Friday, write up what shipped, what slipped and what is next.',
    'Posted the review in [Weekly review notes](https://ampcode.com/threads/{t:weeklynotes}): three things shipped, one slipped to next week.',
  ] },
  { key: 'weeklynotes', kind: 'chat', title: 'Weekly review notes', project: null, space: 'weekly', hours: 98, status: 'Wrote this week\'s review', turns: [
    'Write this week\'s review from the threads that changed.',
    '**Shipped:** the CSV import fix, the iPad split view fix, and the website preview.\n\n**Slipped:** the invoices migration moves to next week; the dry run found the old rounding rule.\n\n**Next:** EU tax, the launch email, and dark mode tokens.',
  ] },
  // Archived (Settings, Archived Chats).
  { key: 'landing', kind: 'chat', title: 'Landing page experiments', project: 'site', hours: 400, archived: true, status: 'Ran two hero layouts for two weeks', turns: [
    'Set up an A/B test for two hero layouts.',
    'The shorter hero won by 0.4 points of sign-ups, inside the noise for this traffic. Archiving the test.',
  ] },
  { key: 'bun', kind: 'chat', title: 'Try Bun for the API server', project: 'ledger', hours: 300, archived: true, status: 'Benchmarked Bun against Node', turns: [
    'Try running the API server on Bun and compare.',
    'Bun starts 3 times faster, but two native modules fail to load. Staying on Node for now.',
  ] },
];

const PUCK = [
  { key: 'p-week', title: 'Plan for this week', hours: 30, pinned: true, turns: [
    'What should I focus on this week?',
    'The launch is the week\'s center. Three things move it most: the EU tax decision, the launch email subject, and dark mode tokens, which Ledger\'s dark mode waits on.\n\nThe bakery needs its preorder cutoff by a set day, so answer that early in the week. Everything else can wait for the weekly review.',
  ] },
  { key: 'p-morning', title: 'Morning check-in', hours: 4, turns: [
    'Anything new overnight?',
    'The staging backfill finished with three one-cent differences, all expected. TestFlight build 212 is ready for external testers when you are.',
  ] },
  { key: 'p-prices', title: 'Should Ledger raise prices with 2.0?', hours: 50, turns: [
    'Should Ledger raise prices with 2.0?',
    'Probably for new customers only. 2.0 adds recurring invoices and EU tax, which the reading notes say justify a price change, and keeping current customers on their price avoids most of the churn risk.',
  ] },
  { key: 'p-client', title: 'Taking on another client next quarter', hours: 140, turns: [
    'I have an offer for a second client project next quarter. Can I fit it in?',
    'Only if the Ledger work after the launch stays small. The bakery takes about a day a week; a second client of that size would leave about three days for Ledger.',
  ] },
];

const fill = (s: string) => s
  .replace(/\{t:([\w-]+)\}/g, (_, k) => tid(k))
  .replace(/\{dueDay\}/g, () => dayFrom(ROWS.find(r => r.key === 'preorder')!.ask!.due!).toLocaleDateString(undefined, { weekday: 'long' }))
  .replace(/\{quarter\}/g, () => `Q${Math.floor(new Date().getMonth() / 3) + 1}`)
  .replace(/\{lastMonth\}/g, () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toLocaleDateString(undefined, { month: 'long' }); });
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
  const finishedAt = idle && reply >= 0 ? iso(turnAt(r, reply)) : null;
  return {
    id: tid(r.key), kind: r.kind, title: fill(r.title), updatedAt: iso(turnAt(r, r.turns.length - 1)),
    unread: Boolean(r.unread), state: r.state ?? 'idle', pinned: Boolean(r.pinned),
    projectId: r.project && projectId(r.project), projectName: r.project && PROJECTS[r.project].name,
    repo: r.project && r.kind === 'chat' ? PROJECTS[r.project].repo : null, model: r.kind === 'space' ? null : r.model ?? 'smart',
    status: r.status && fill(r.status), waitingOnInput: r.status ? Boolean(r.waiting) : null, asking: r.waiting && r.status ? fill(r.status) : null,
    answeredAt: user >= 0 ? iso(turnAt(r, user)) : null, finishedAt, finished: finishedAt && turnId(r.key, reply), archived: Boolean(r.archived),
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

/** Cue's record for this level: every ask from the rows here, oldest first, as catch-up writes them. */
export function sampleCue(level: SampleLevel) {
  const subjects: any[] = [], asks: any[] = [];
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
  return { generation: 'sample', record: { revision: subjects.length + asks.length, subjects, asks, priorities: [], visits: [], directions: [] }, staleSources: [], unavailable: { asks: [], visits: [], subjects: [] } };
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
  // The reminder ran just before the person asked for the invoice in its thread.
  const once = Math.floor(turnAt(ROWS.find(r => r.key === 'invoice')!, 0) / HOUR) * HOUR - HOUR;
  const list = [
    { key: 'launch-check', title: 'Launch thread check-in', schedule: 'Weekdays, 8:00 AM', target: 'launch', ...runs([1, 2, 3, 4, 5], 8),
      prompt: 'Check each thread in this Space. Post one line for each thread that changed since yesterday, and say which ones need a decision from me.' },
    { key: 'crash-check', title: 'TestFlight crash check', schedule: 'Every day, 9:00 AM', target: 'testflight', ...runs([0, 1, 2, 3, 4, 5, 6], 9),
      prompt: 'Read the TestFlight crash reports for the newest build. If there are new crashes, group them by cause and say which build they started in.' },
    { key: 'uptime', title: 'Website preview check', schedule: 'Every day, 7:00 AM', target: 'preview', ...runs([0, 1, 2, 3, 4, 5, 6], 7), lastRunError: 'The run stopped before it finished.',
      prompt: 'Load every page of the preview on the website box and report any page that fails or loads slower than yesterday.' },
    { key: 'weekly', title: 'Weekly review', schedule: 'Fridays, 4:00 PM', target: 'weeklynotes', ...runs([5], 16),
      prompt: 'Write this week\'s review from the threads that changed: what shipped, what slipped, and what is next.' },
    { key: 'deps', title: 'Weekly dependency check', schedule: 'Mondays, 9:00 AM', target: 'deps', ...runs([1], 9), enabled: false, disabledReason: 'user-paused', nextRunAt: null,
      prompt: 'Check which dependencies have new releases. Upgrade patch and minor releases if the tests pass, and hold major ones for me.' },
    { key: 'invoice-reminder', title: 'Send the bakery invoice', schedule: `Once, ${new Date(once).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, target: 'invoice', days: [], hour: 9, nextRunAt: null, lastRunAt: iso(once), enabled: false, disabledReason: 'schedule-exhausted',
      prompt: fill('Remind me to send the {lastMonth} invoice to Meadow Bakery.') },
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

/** The page's answer for one read in Sample Data, or undefined to let the helper answer (settings, account, models). */
export function sampleAnswer(path: string, level: SampleLevel = 'normal'): { status: number; body: unknown } | undefined {
  const ok = (body: unknown) => ({ status: 200, body });
  const missing = (error: string) => ({ status: 404, body: { error } });
  if (path === 'sidebar') return ok(sidebar(level));
  if (path === 'coordinator') { const w = sidebar(level).work; return ok({ scope: { kind: 'personal', ownerId: 'sample' }, helperId: 'sample', work: w, conversations: puck(), coverage: { loaded: w.length, limit: 200, complete: false }, observedAt: new Date().toISOString() }); }
  if (path === 'cue') return ok(sampleCue(level));
  if (path === 'cue/catch-up') return ok({ first: false });
  // Sending direction is off on real accounts for now (server/cue-direction.ts), so the sample has none either.
  if (path === 'cue/directions') return ok({ enabled: false, directions: [] });
  if (path === 'puck') return ok(puck());
  if (path === 'projects') return ok((Object.keys(PROJECTS) as ProjectKey[]).map(k => ({ id: projectId(k), name: PROJECTS[k].name, namespace: NS })));
  if (path === 'projects/archived') return ok([{ id: uuid('project:v1'), name: 'Ledger v1', namespace: NS, archived: true }]);
  if (path === 'archived') return ok(ROWS.filter(r => r.archived).map(r => item(r)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  if (path === 'automations') return ok(schedules(level));
  if (path.startsWith('automations/')) { const s = schedules(level).find(a => path === `automations/${a.id}`); return s ? ok(s) : missing('Schedule not found'); }
  if (path === 'boxes') return ok([{ id: uuid('box:website'), name: 'website', namespace: NS }, { id: uuid('box:staging'), name: 'ledger-staging', namespace: NS }]);
  if (path === 'runner/dirs') return ok(['/Users/studio/Code/ledger', '/Users/studio/Code/ledger-ios', '/Users/studio/Code/website']);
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
  if (/^chats\//.test(path)) return missing('Not in the sample data');
  return undefined;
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
