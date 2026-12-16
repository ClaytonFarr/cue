import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { codexRequests } from './codex-requests.ts';
import { agentInstructions } from './model-discussion.ts';

// The available tools depend on the model as well as the app-server version.
const tested = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-6.2-astra'] as const;
type CodexModel = typeof tested[number];
export class CodexError extends Error {
  constructor(stage: string) { super(`Codex turn failed: ${stage}`); }
}

export function selectCodexModel(catalog: unknown): CodexModel {
  if (!catalog || typeof catalog !== 'object' || !('models' in catalog) || !Array.isArray(catalog.models)) {
    throw new CodexError('invalid model catalog');
  }
  const listed = catalog.models.filter(m => m?.visibility === 'list').map(m => m.slug);
  const match = tested.find(model => listed.includes(model));
  if (match) return match;
  const recognized = ['gpt-5.5'].filter(m => listed.includes(m));
  throw new CodexError(`no tested model listed (recognized: ${recognized.join(', ') || 'none'})`);
}

function providerError(info: unknown) {
  const known = ['usageLimitExceeded', 'unauthorized', 'serverOverloaded', 'badRequest', 'contextWindowExceeded',
    'httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts'];
  const code = known.find(k => k === info || (info && typeof info === 'object' && Object.hasOwn(info, k)));
  return `provider error: ${code ?? 'other'}`;
}

const provider = 'openai_chatgpt_plan';
export const proposal = {
  name: 'propose', description: 'Draft an answer or question for the user to review. Nothing is sent.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['intent', 'text'], properties: {
    intent: { type: 'string', enum: ['answer', 'ask-worker'] }, text: { type: 'string' },
  } },
};

function binary() {
  if (!['darwin', 'linux'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch)) throw Error('Unsupported Codex platform');
  const resolve = createRequire(createRequire(import.meta.url).resolve('@openai/codex/package.json')).resolve;
  const root = path.dirname(resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`));
  const target = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-${process.platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl'}`;
  return path.join(root, 'vendor', target, 'bin', 'codex');
}

export function codexAvailable() {
  try {
    const file = binary();
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

// Codex can emit even item/tool/call before replying to turn/start. Hold those
// events until the RPC supplies the authoritative turn ID, never trust the call's ID.
export async function* orderedMessages(lines: AsyncIterable<string>) {
  let pending: ReturnType<typeof JSON.parse>[] | undefined;
  for await (const line of lines) {
    const message = JSON.parse(line);
    if (message.error || message.method === 'error') { yield message; return; }
    if (pending) {
      if (message.method || message.id !== 3) {
        if (pending.length >= 128) return;
        pending.push(message);
        continue;
      }
      yield message;
      yield* pending;
      pending = undefined;
    } else {
      yield message;
      if (!message.method && message.id === 2) pending = [];
    }
  }
}

/** One ephemeral turn per child. Never inherit the user's Codex home, project, providers or shell environment. */
export async function codexTurn(auth: { access: string } | { port: number }, model: CodexModel, text: string,
  propose: (args: unknown) => Promise<string>, signal: AbortSignal) {
  signal.throwIfAborted();
  let executable: string;
  try { executable = binary(); } catch { throw new CodexError('Codex start'); }
  const settings = [`model_provider="${provider}"`, ...['name="ChatGPT plan"', 'env_key="ACCESS_TOKEN"',
    'wire_api="responses"', 'requires_openai_auth=false', 'supports_websockets=false', 'request_max_retries=0', 'stream_max_retries=0']
    .map(s => `model_providers.${provider}.${s}`), 'web_search="disabled"', 'analytics.enabled=false', 'check_for_update_on_startup=false',
    ...['incremental_tools', 'incremental_tools_legacy', 'goals', 'shell_tool', 'unified_exec', 'multi_agent', 'hooks', 'apps',
      'view_image', 'shell_snapshot', 'sleep_tool', 'tool_suggest'].map(k => `features.${k}=false`)];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-codex-'));
  // The bundled Sol catalog enables execution and delegation even with shell_tool off.
  // Configure only the selected account model and use direct namespaced tools.
  const catalog = path.join(home, 'models.json');
  let child, requests;
  try {
    requests = await codexRequests(auth, model, signal);
    signal.throwIfAborted();
    settings.push(`model_providers.${provider}.base_url="${requests.base}"`);
    fs.writeFileSync(catalog, JSON.stringify({ models: [{
      slug: model, display_name: model, visibility: 'list', priority: 0, supported_in_api: true,
      base_instructions: agentInstructions,
      tool_mode: 'direct', shell_type: 'disabled', node_repl_disabled: true, experimental_supported_tools: [],
      supported_reasoning_levels: [], support_verbosity: false, truncation_policy: { mode: 'tokens', limit: 10000 },
    }] }));
    settings.push(`model_catalog_json=${JSON.stringify(catalog)}`);
    child = spawn(executable, ['app-server', '--listen', 'stdio://', '--strict-config', ...settings.flatMap(s => ['-c', s])], {
      cwd: home, stdio: ['pipe', 'pipe', 'ignore'], env: { HOME: home, CODEX_HOME: home, PATH: '/usr/bin:/bin',
        ACCESS_TOKEN: requests.token },
    });
  } catch {
    requests?.close();
    fs.rmSync(home, { recursive: true, force: true });
    throw new CodexError('Codex start');
  }
  const closed = once(child, 'close').catch(() => {});
  const stop = () => { child.kill('SIGKILL'); };
  let stage = 'Codex start';
  child.once('spawn', () => { stage = 'Codex initialize'; });
  const timer = setTimeout(() => { stage = 'timeout'; stop(); }, 180_000);
  signal.addEventListener('abort', stop, { once: true });
  child.stdin.on('error', stop);
  const send = (value: object) => child.stdin.write(JSON.stringify(value) + '\n');
  let thread = '', turn = '', answer = '', proposed = false, proposalId = '';
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'Cue', title: 'Cue', version: '1.0' }, capabilities: { experimentalApi: true } } });
    for await (const { id, method, params, result, error } of orderedMessages(createInterface({ input: child.stdout }))) {
      signal.throwIfAborted();
      if (error) break;
      if (method === 'error') { stage = providerError(params.error?.codexErrorInfo); break; }
      if (method && id !== undefined) {
        // No approvals, user-input prompts, permissions or other server requests.
        stage = proposed ? 'duplicate proposal' : 'unexpected tool';
        if (method !== 'item/tool/call' || proposed || !turn || params.threadId !== thread || params.turnId !== turn
          || params.namespace !== 'cue' || params.tool !== proposal.name || !params.callId) break;
        proposed = true;
        stage = 'invalid proposal';
        const output = await propose(params.arguments);
        stage = 'tool result';
        signal.throwIfAborted();
        requests.allowResult(params.callId, output);
        send({ id, result: { success: true, contentItems: [{ type: 'inputText', text: output }] } });
      } else if (id === 1) {
        stage = 'thread settings';
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'thread/start', params: { cwd: home, model, modelProvider: provider, ephemeral: true,
          sandbox: 'read-only', environments: [], approvalPolicy: 'never', allowProviderModelFallback: false, experimentalRawEvents: true,
          baseInstructions: agentInstructions,
          dynamicTools: [{ type: 'namespace', name: 'cue', description: 'Cue drafts', tools: [{ type: 'function', ...proposal }] }] } });
      } else if (id === 2) {
        if (!result.thread.ephemeral || result.model !== model || result.modelProvider !== provider || result.approvalPolicy !== 'never'
          || result.sandbox.type !== 'readOnly' || result.sandbox.networkAccess !== false || result.instructionSources.length) break;
        thread = result.thread.id;
        stage = 'turn start';
        send({ id: 3, method: 'turn/start', params: { threadId: thread, input: [{ type: 'text', text, text_elements: [] }] } });
      } else if (id === 3) { turn = result.turn.id; stage = 'turn stream'; }
      else if (method === 'rawResponseItem/completed') {
        const item = params.item;
        if (item.type === 'message' || item.type === 'reasoning') continue;
        if (item.type === 'function_call' && item.namespace === 'cue' && item.name === proposal.name && item.call_id) {
          if (proposalId) { stage = 'duplicate proposal'; break; }
          proposalId = item.call_id;
          continue;
        }
        // Codex also emits our own tool result as a raw item before the final answer.
        if (item.type === 'function_call_output' && proposed && proposalId && item.call_id === proposalId) continue;
        stage = item.namespace === 'message_user' && item.name === 'request_user_input' ? 'unexpected tool: request_user_input' : 'unexpected tool';
        break;
      }
      else if (method === 'item/completed' && params.threadId === thread && params.turnId === turn) {
        const item = params.item;
        if (!['userMessage', 'agentMessage', 'reasoning', 'dynamicToolCall'].includes(item.type)) { stage = 'unexpected item'; break; }
        if (item.type === 'agentMessage') answer = item.text;
      } else if (method === 'turn/completed') {
        if (turn && params.threadId === thread && params.turn.id === turn && params.turn.status === 'completed' && answer.trim()) return answer;
        stage = params.turn.error ? providerError(params.turn.error.codexErrorInfo) : 'incomplete answer';
        break;
      }
    }
  } catch { /* Never propagate child output, credentials or provider diagnostics. */ }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    requests.close();
    stop();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  }
  throw new CodexError(signal.aborted ? 'cancelled or timed out' : stage);
}
