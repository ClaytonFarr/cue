import { amp as cli } from './cli.ts';

/**
 * Who pays for each model (docs/capability-map.md, Threads, "Model picker by account"). Amp's app reads `billing` from
 * a web-only route the token cannot call, so the client derives it from the CLI's connection list, as Amp routes:
 * personal connections by priority, then the workspace's, then Amp. Types, labels and the name rule follow Amp's web
 * code; only connection types with a known provider are mapped, so other types (gateways, custom URLs) count as Amp.
 */
export type Connection = { type: string; name: string; active: boolean; priority: number; target: 'user' | 'workspace' };
export type Billing = { kind: 'amp' } | { kind: 'connection'; type: string; served: string };

// type: [label, model ID prefix it serves, key noun]
const TYPES: Record<string, [string, string, string]> = {
  model_provider_claude_sub: ['Claude Subscription', 'anthropic', 'subscription'],
  model_provider_anthropic: ['Anthropic', 'anthropic', 'API key'],
  model_provider_openai_chatgpt: ['ChatGPT Subscription (Legacy)', 'openai', 'subscription'],
  model_provider_chatgpt: ['ChatGPT', 'openai', 'subscription'],
  model_provider_openai: ['OpenAI', 'openai', 'API key'],
  model_provider_xai_grok: ['𝕏 Premium+/SuperGrok', 'xai', 'subscription'],
  model_provider_xai: ['SpaceXAI', 'xai', 'API key'],
  model_provider_meta: ['Meta AI', 'meta', 'API key'],
};

/** Amp's wording: "your personal Claude Subscription", "your personal \"x's subscription\" ChatGPT Subscription (Legacy)". */
export function servedBy(c: Connection) {
  const [label, , noun] = TYPES[c.type];
  // A Claude connection named "Subscription" shows as the type's label, so its name is left out.
  const name = c.type === 'model_provider_claude_sub' && c.name === 'Subscription' ? label : c.name;
  const kind = label.toLowerCase().includes(noun.toLowerCase()) ? label : `${label} ${noun}`;
  return `your ${c.target === 'user' ? 'personal' : "workspace's"} ${name && name !== label ? `"${name}" ` : ''}${kind}`;
}

export function whoPays(modelId: string, connections: Connection[]): Billing {
  const provider = modelId.split('/')[0];
  const c = connections.find((c) => c.active && TYPES[c.type]?.[1] === provider);
  return c ? { kind: 'connection', type: c.type, served: servedBy(c) } : { kind: 'amp' };
}

/**
 * Personal connections by priority, then the workspace's. Null when the CLI cannot list them (no badges then, as in
 * Amp). Kept 10 minutes, and the CLI gets 8 s, so a slow CLI does not hold up the model list.
 */
let cached: { at: number; v: Connection[] } | null = null;
export async function connections(): Promise<Connection[] | null> {
  if (cached && Date.now() - cached.at < 600_000) return cached.v;
  const list = async (target: 'user' | 'workspace') => {
    const raw = JSON.parse(await cli(['config', 'model-providers', 'list', '--json', ...(target === 'workspace' ? ['--workspace'] : [])], { timeoutMs: 8_000 }));
    // Another shape means the CLI changed: unknown, not "no connections".
    if (!Array.isArray(raw)) throw new Error('model-providers list: not a list');
    return raw
      .map((c: any): Connection => ({ type: c.type, name: c.name ?? '', active: c.active !== false, priority: c.priority ?? 0, target }))
      .sort((a: Connection, b: Connection) => a.priority - b.priority);
  };
  try {
    const [mine, team] = await Promise.all([list('user'), list('workspace').catch(() => [])]);
    cached = { at: Date.now(), v: [...mine, ...team] };
    return cached.v;
  } catch {
    return cached?.v ?? null;
  }
}
