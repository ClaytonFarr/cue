const terminal = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'];
const codes = new Set([...terminal, 'invalid_client', 'access_denied', 'invalid_token', 'unsupported_country_region_territory',
  'subscription_sharing_user_not_eligible', 'subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable',
  'subscription_sharing_unsupported_capability', 'subscription_sharing_route_not_supported', 'subscription_sharing_invalid_user',
  'chatpass_v2_scope_not_authorized', 'chatpass_v2_invalid_authorization_context', 'subscription_sharing_user_unavailable']);

/** Provider messages, arbitrary codes and fetch errors may contain credentials. */
export class PlanError extends Error {
  readonly code?: string;
  constructor(readonly status: number, value?: unknown) {
    const code = typeof value === 'string' && codes.has(value) ? value : undefined;
    const reason = code === 'subscription_sharing_user_not_eligible' ? 'This account or workspace is not eligible.'
      : code === 'unsupported_country_region_territory' ? 'ChatGPT is unavailable in this region.'
      : code && terminal.includes(code) ? 'Sign in to ChatGPT again.'
      : status === 401 ? 'Check your ChatGPT account and permissions.'
      : status === 403 ? 'Check ChatGPT permissions and region.'
      : status === 429 ? 'Check ChatGPT usage limits.'
      : status === 503 ? 'ChatGPT routing is unavailable. Try later.' : 'ChatGPT request failed.';
    super([reason, status || '', code].filter(Boolean).join(' '));
    this.code = code;
  }
  get refreshExpired() { return !!this.code && terminal.includes(this.code); }
}

export async function request(transport: typeof fetch, url: string, options: RequestInit = {}) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 30_000);
  const signal = options.signal ? AbortSignal.any([deadline.signal, options.signal]) : deadline.signal;
  try {
    const r = await transport(url, { ...options, signal, redirect: 'error' });
    if (!r.ok) {
      const body = await r.json().catch(() => null);
      throw new PlanError(r.status, body?.error?.code ?? body?.error ?? body?.code);
    }
    if (url.endsWith('/responses') || !r.body) return r;
    return new Response(await r.arrayBuffer(), { status: r.status });
  } catch (e) {
    if (e instanceof PlanError) throw e;
    throw new PlanError(0);
  } finally { clearTimeout(timer); }
}

/** Only a completed event counts. Stop reading immediately, even if the server keeps the socket open. */
export async function completed(r: Response, signal: AbortSignal) {
  if (!r.body) throw new PlanError(r.status);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  const deadline = setTimeout(stop, 300_000);
  signal.addEventListener('abort', stop, { once: true });
  let pending = '', size = 0;
  try {
    while (!signal.aborted) {
      const timer = setTimeout(stop, 120_000);
      const { done, value } = await reader.read().finally(() => clearTimeout(timer));
      if (done || signal.aborted || (size += value.length) > 8_000_000) break;
      const lines = (pending + value).split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        if (line.slice(5).trim() === '[DONE]') throw new PlanError(r.status);
        const event = JSON.parse(line.slice(5));
        if (event.type === 'response.completed' && event.response.status === 'completed' && Array.isArray(event.response.output)) return event.response.output as any[];
        if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) throw new PlanError(r.status, event.response?.error?.code ?? event.error?.code ?? event.code);
      }
    }
  } catch (e) { if (e instanceof PlanError) throw e; }
  finally { clearTimeout(deadline); signal.removeEventListener('abort', stop); stop(); }
  throw new PlanError(r.status);
}
