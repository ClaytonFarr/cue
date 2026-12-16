import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createSdkMcpServer, query, resolveSettings, tool, type SDKSystemMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { agentInstructions, ClaudeUnavailable } from './model-discussion.ts';

// Claude Code 2.1.332's builtin registry (Vo). Never override security or HIPAA policy.
const optionalPlugins = [
  'cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring',
  'cc-plugin-mods-guide', 'cc-plugin-tips', 'cc-plugin-mermaid', 'cc-plugin-responsive-mode',
  'cc-plugin-diff', 'cc-plugin-promos', 'cc-plugin-you-should-know', 'cc-plugin-easel', 'claude-platform',
];
const publicPlugins = [...optionalPlugins, 'cc-plugin-sec-default', 'cc-plugin-hipaa-default'];
const builtinAgents = ['claude', 'Explore', 'general-purpose', 'Plan', 'statusline-setup', 'comment-thread-analyst'];

// Print only counts and known public names. Local plugin and skill names can contain private data.
function initFailure(event: SDKSystemMessage) {
  if (event.apiKeySource !== 'none') return 'init billing';
  if (event.permissionMode !== 'dontAsk') return 'init permissions';
  if (!Array.isArray(event.plugins)) return 'init plugins';
  if (event.plugins.length) {
    const names = publicPlugins.filter(name => event.plugins.some(p => p?.name === name));
    return `init plugins (${[event.plugins.length, ...names].join(', ')})`;
  }
  if (!Array.isArray(event.skills)) return 'init skills';
  if (event.skills.length) {
    const names = ['design', 'doctor', 'plugin-authoring'].filter(name => event.skills.includes(name));
    return `init skills (${[event.skills.length, ...names].join(', ')})`;
  }
  if (event.slash_commands?.length !== 0) return 'init commands';
  if (event.tools?.length !== 1 || event.tools[0] !== 'mcp__cue__propose') return 'init tools';
  if (event.mcp_servers?.length !== 1 || event.mcp_servers[0]?.name !== 'cue'
    || event.mcp_servers[0].status !== 'connected') return 'init servers';
}

/** Claude Code owns sign-in. Never accept a token, substitute the SDK's bundled CLI or silently drop a billing override. */
async function installed(cwd: string) {
  if ('ANTHROPIC_API_KEY' in process.env) return 'api-key';
  if (Object.keys(process.env).some(k => /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)$/.test(k))) return 'cloud';
  if (Object.keys(process.env).some(k => /^(ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CONFIG_DIR|CLAUDE_CODE_USE_)/.test(k))) return 'unknown';
  const paths = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local/bin')];
  const binary = paths.filter(p => path.isAbsolute(p) && !p.includes('node_modules')).map(p => path.join(p, 'claude')).find(p => fs.existsSync(p));
  if (!binary) return 'missing';
  try {
    // The installed Mac CLI reports no login without USER, even with the right HOME.
    const env = { HOME: os.homedir(), PATH: process.env.PATH, USER: os.userInfo().username };
    // Managed hooks and environment overrides can survive an empty settingSources list.
    const settings = await resolveSettings({ cwd, settingSources: [] });
    if (settings.machinePolicy?.didNotLoad !== false || settings.sources.some(s => s.source === 'managed')) return 'unknown';
    const result = await promisify(execFile)(binary, ['auth', 'status', '--json'], { cwd, env, timeout: 10_000, maxBuffer: 32_768 })
      .catch(e => { if (e.code === 1) return { stdout: e.stdout, stderr: e.stderr, failed: true }; throw e; });
    const status = JSON.parse(result.stdout);
    if (status.error || status.errors?.length) return 'unknown';
    if (status.apiProvider && status.apiProvider !== 'firstParty') return 'cloud';
    if (status.authMethod === 'api_key' || (status.apiKeySource && status.apiKeySource !== 'none')) return 'api-key';
    if ('failed' in result) {
      return !result.stderr && status.loggedIn === false && status.authMethod === 'none' && status.apiProvider === 'firstParty'
        ? 'signed-out' : 'unknown';
    }
    if (status.loggedIn !== true) return 'unknown';
    if (status.authMethod !== 'claude.ai' || status.apiProvider !== 'firstParty') return 'unknown';
    if (typeof status.email !== 'string' || status.email.length > 254 || !/^[^\s\p{C}@]+@[^\s\p{C}@]+$/u.test(status.email)) return 'unknown';
    const identity = 'claude:' + createHash('sha256').update(JSON.stringify([status.email, status.orgId])).digest('hex');
    return { binary, env, email: status.email, identity };
  } catch { return 'unknown'; }
}

export async function claudeLogin() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-status-'));
  try {
    const result = await installed(cwd);
    return typeof result === 'string' ? result : { email: result.email as string, identity: result.identity };
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}

export async function claudeStatus() {
  const login = await claudeLogin();
  return typeof login === 'string' ? login : 'claude.ai';
}

export async function claudeTurn(text: string, propose: (args: unknown) => Promise<string>, signal: AbortSignal,
  stage?: (name: string) => void, expectedIdentity?: string) {
  stage?.('login preflight');
  signal.throwIfAborted();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-claude-'));
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, 180_000);
  let session: ReturnType<typeof query> | undefined;
  let release!: (ok: boolean) => void;
  const ready = new Promise<boolean>(resolve => release = resolve);
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    if (await ready && !controller.signal.aborted) yield { type: 'user', session_id: '', parent_tool_use_id: null, message: { role: 'user', content: text } };
  }
  try {
    const login = await installed(cwd);
    if (typeof login === 'string') throw new ClaudeUnavailable(login);
    if (expectedIdentity !== undefined && login.identity !== expectedIdentity) throw new ClaudeUnavailable('unknown');
    controller.signal.throwIfAborted();
    let used = false, initialized = false;
    const cue = createSdkMcpServer({ name: 'cue', tools: [tool('propose', 'Draft for review only. Nothing is sent.', {
      intent: z.enum(['answer', 'ask-worker']), text: z.string().min(1).max(16000),
    }, async args => {
      if (!initialized || used || controller.signal.aborted) { stop(); throw Error(); }
      used = true;
      return { content: [{ type: 'text', text: await propose(args) }] };
    })] });
    stage?.('SDK initialization');
    session = query({ prompt: prompt(), options: {
      cwd, pathToClaudeCodeExecutable: login.binary, abortController: controller,
      env: {
        ...login.env, CLAUDE_CODE_DISABLE_WEB_FETCH: '1',
        CLAUDE_CODE_MAX_RETRIES: '0', CLAUDE_CODE_NONSTREAMING_TIMEOUT_RETRIES: '0',
        CLAUDE_CODE_NO_MODEL_FALLBACK: '1', CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1',
        CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
        CLAUDE_CODE_DISABLE_REFUSAL_RETRY: '1',
      },
      tools: [], skills: [], settingSources: [], strictMcpConfig: true, mcpServers: { cue }, allowedTools: ['mcp__cue__propose'],
      extraArgs: { 'disable-slash-commands': null },
      settings: {
        disableAllHooks: true, autoMemoryEnabled: false, disableBundledSkills: true, disableSkillShellExecution: true,
        syncClaudeAiPlugins: false, syncClaudeAiSkills: false,
        enabledPlugins: Object.fromEntries(optionalPlugins.map(name => [`${name}@builtin`, false])),
      },
      permissionMode: 'dontAsk', persistSession: false, maxTurns: 2,
      systemPrompt: agentInstructions,
    } });
    const { account, commands, agents, claude_code_version } = await session.initializationResult();
    stage?.('account and billing check');
    if (!account || account.email !== login.email || account.apiProvider !== 'firstParty'
      || typeof account.subscriptionType !== 'string' || !account.subscriptionType.trim()
      || (account.apiKeySource !== undefined && account.apiKeySource !== 'none')
      || (account.tokenSource !== undefined && account.tokenSource !== 'claude.ai')) throw new ClaudeUnavailable('unknown');
    stage?.('preflight commands');
    if (commands.length) throw Error();
    // Initialize has no loaded-plugin inventory. reloadPlugins would change the session.
    stage?.('preflight agents (plugins unavailable)');
    const other = agents.filter(agent => !builtinAgents.includes(agent.name)).length;
    if (other) {
      stage?.(`preflight agents (${other} other; plugins unavailable)`);
      throw Error();
    }
    // Names can collide. In 2.1.332 the local summary lists every non-built-in active
    // agent, including zero-token rows. Full detail would make token-count requests.
    stage?.('preflight agent origin (plugins unavailable)');
    if (claude_code_version !== '2.1.332' || new Set(agents.map(a => a.name)).size !== agents.length) throw Error();
    const summary = await session.getContextUsage({ detail: 'summary' });
    if (!Array.isArray(summary.agents) || summary.agents.length) throw Error();
    // mcp_servers_applied covers serialized servers, not the in-process SDK server.
    stage?.('proposal server check');
    const servers = await session.mcpServerStatus();
    if (servers.length !== 1 || servers[0].name !== 'cue' || servers[0].status !== 'connected'
      || servers[0].tools?.length !== 1 || servers[0].tools[0].name !== 'propose') throw Error();
    stage?.('stream before init');
    release(true);
    for await (const event of session) {
      controller.signal.throwIfAborted();
      if (event.type === 'system' && event.subtype === 'init') {
        const failure = initFailure(event);
        if (failure) { stage?.(failure); break; }
        initialized = true;
        stage?.('proposal');
      }
      if (event.type !== 'result') continue;
      if (!initialized) { stage?.('result before init'); break; }
      stage?.('result');
      if (event.subtype !== 'success' || event.is_error || event.permission_denials.length || !event.result.trim()) break;
      return event.result;
    }
  } catch (error) {
    // CLI diagnostics and SDK errors can include account details.
    if (error instanceof ClaudeUnavailable) throw error;
  } finally {
    release(false);
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    session?.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  throw Error('Claude Code turn failed. Check your login and billing method.');
}
