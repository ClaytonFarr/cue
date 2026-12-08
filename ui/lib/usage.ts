/**
 * Amp's out-of-usage banners, in its words (docs/capability-map.md, Threads, "Model picker by account"). Amp sends the
 * chat's active error as `error_set {seq, error}` on the thread socket and `error_cleared` when it ends; the texts and
 * actions follow its web app's banner code. The client does not know the user's plan or free hourly grant (a web-only
 * read), so it shows the variants without them.
 */
export type ActiveError = { code?: string; message?: string; details?: { kind?: string; plan?: string; planName?: string; workspaceCapped?: boolean }; creditFallbackModel?: unknown };
export type Action = 'upgrade' | 'add-credits' | 'retry';
export type Banner = { title: string; body: string; actions: Action[] };

const CHATGPT = 'Your ChatGPT plan only covers supported OpenAI models in Amp.';

export function usageBanner(e: ActiveError | null): Banner | null {
  if (!e) return null;
  const msg = e.message ?? '';
  const d = e.details;
  if (d?.kind === 'subscription-no-usage' || e.code === 'subscription-no-usage') {
    const mw = d?.plan !== 'gigawatt';
    const plan = d?.planName ?? (mw ? 'Megawatt' : 'Gigawatt');
    if (d?.workspaceCapped)
      return {
        title: 'No Usage Available',
        body: `Your included ${plan} usage is at its monthly limit, and your workspace caps members at their Amp tier usage. ` +
          (mw ? 'Upgrade to Megawatt 50 for more included usage, or wait for your tier to reset.' : 'Wait for your tier to reset or ask a workspace admin to adjust this limit.'),
        actions: mw ? ['upgrade', 'retry'] : ['retry'],
      };
    return {
      title: 'No Usage Available',
      body: `Your included ${plan} usage is at its monthly limit, and no paid credits are available. ` +
        (mw ? 'Upgrade to Megawatt 50 for more included usage, or add paid credits to continue now.' : 'Add paid credits to continue now.'),
      actions: mw ? ['upgrade', 'add-credits', 'retry'] : ['add-credits', 'retry'],
    };
  }
  if (msg.includes('Your Amp credit balance is low.')) return { title: 'Low Credit Balance', body: msg, actions: ['add-credits', 'retry'] };
  const notEnough = msg.includes('in available credits to start this request');
  if (msg.includes('Out of credits') || e.code === 'insufficient-credits' || notEnough || msg.includes("You've reached your free usage limit")) {
    // When Amp says how much a request needs, its words come first, as in Amp.
    const lead = notEnough ? `${msg.replace(CHATGPT, '').trim().replace(/\.?\s*$/, '')}. ` : '';
    return { title: 'Out of Credits', body: `${lead}Add credits to keep using Amp.${msg.includes(CHATGPT) ? ` ${CHATGPT}` : ''}`, actions: ['add-credits', 'retry'] };
  }
  return null;
}

export const LINKS = { upgrade: 'https://ampcode.com/pricing', 'add-credits': 'https://ampcode.com/pay' } as const;
export const LABELS: Record<Action, string> = { upgrade: 'Upgrade to Megawatt 50', 'add-credits': 'Add Paid Credits', retry: 'Retry' };

/** The model Amp names as the credit fallback, when it sends one: its shape is not documented, so accept an ID or an object with one. */
export function fallbackId(e: ActiveError | null): string | null {
  const f: any = e?.creditFallbackModel;
  return typeof f === 'string' ? f : (f?.agentMode ?? f?.modelID ?? f?.id ?? f?.key ?? null);
}
