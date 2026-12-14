import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { accountUserId, onAccountAuthStop, VERIFIED_AUTH, LOCAL_AUTH, ACCOUNT_AUTH } from './account-auth.ts';
import { BASE, PATHS, MODE, PORTAL_CHECK } from './config.ts';
import { execFile } from 'node:child_process';
import { chatGPT } from './chatgpt.ts';
import { coordinatorIdentity } from './coordinator-identity.ts';
import { ampDiscussionPuck, cueConversation } from './cue-conversation.ts';
import type { CueService } from './cue-service.ts';
import { cueSourceHash } from './cue-store.ts';
import { CueTranscript } from './cue-transcript.ts';
import { cuePreferences } from './cue-preferences.ts';
import { modelJobs } from './model-jobs.ts';

function openDiscussion(owner: string) {
  const scope = cueSourceHash(JSON.stringify([owner, 'personal', coordinatorIdentity(PATHS.state), BASE]));
  const directory = join(PATHS.state, 'cue-discussions', scope);
  const check = () => {
    if (accountUserId() !== owner) throw Object.assign(new Error('Cue scope changed'), { status: 403 });
  };
  const preferences = cuePreferences(directory);
  const provider = process.platform === 'darwin' && LOCAL_AUTH && !ACCOUNT_AUTH && !PORTAL_CHECK && MODE === 'live' ? chatGPT(directory, {
    check,
    open: url => new Promise((resolve, reject) => execFile('/usr/bin/open', [url], error => error ? reject(error) : resolve())),
    selected: role => preferences.read().models.find(m => m.role === role)?.selected ?? null,
    // A signed subject and issued client ID do not prove personal workspace membership.
    personal: () => false,
  }) : undefined;
  const conversation = cueConversation({ directory, check, puck: ampDiscussionPuck(check, owner), preferences: preferences.read, agent: provider?.agent });
  // Older helpers saved only the IDs still awaiting archive. Transfer each binding before dropping the list.
  const legacy = join(PATHS.state, `cue-producer-${owner}-readings.json`);
  if (existsSync(legacy)) {
    try {
      const ids = JSON.parse(readFileSync(legacy, 'utf8'));
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^T-[\w-]+$/.test(id))) throw Error();
      for (const id of ids) if (!conversation.excluded(id)) {
        conversation.bindReading(id);
        void conversation.finishReading(id);
      }
      unlinkSync(legacy);
    } catch { console.error('cue: could not migrate previous reading cleanup'); }
  }
  let current: { service: CueService; transcript: CueTranscript } | undefined;
  const stop = () => {
    provider?.close();
    current?.transcript.close();
    // Auth stop is terminal. If already revoked, the durable bindings are cleaned
    // up by the next authenticated start, never under a replacement identity.
    void conversation.close();
  };
  onAccountAuthStop(stop);
  process.once('beforeExit', stop);
  void conversation.ready.then(() => {
    const count = conversation.orphans().length;
    if (count) console.error(`cue: ${count} temporary discussion(s) still need cleanup`);
  });

  function transcript(service: CueService) {
    if (current) {
      if (current.service !== service) throw Object.assign(new Error('Cue service changed'), { status: 409 });
      return current.transcript;
    }
    const result = new CueTranscript(directory, service, conversation.discuss, (text, signal, guard) => {
      const jobs = interactiveJobs(signal);
      if (!jobs.available('speech', 'owner')) return;
      const { revision } = preferences.read();
      guard(() => preferences.read().revision === revision && jobs.available('speech', 'owner'));
      return jobs.shortenSpeech(text, 'owner');
    });
    current = { service, transcript: result };
    return result;
  }
  return { check, provider, preferences, transcript, excluded: conversation.excluded, startReading: conversation.startReading, bindReading: conversation.bindReading,
    finishReading: conversation.finishReading, orphans: conversation.orphans, end: conversation.end };
}

let active: ReturnType<typeof openDiscussion> | undefined;
function discussions() {
  if (!VERIFIED_AUTH) throw Object.assign(new Error('Cue scope is not verified'), { status: 503 });
  active ??= openDiscussion(accountUserId());
  active.check();
  return active;
}

export function cueDiscussion(service: CueService): CueTranscript {
  return discussions().transcript(service);
}

export function agentSettings(patch?: unknown) {
  const { preferences } = discussions();
  return patch === undefined ? preferences.read() : preferences.update(patch);
}

export function directProvider() {
  return discussions().provider;
}

export function directAgentAvailable() {
  const agent = directProvider()?.agent;
  return !!agent?.model && agent.toolsOff === true && agent.authorized();
}

// Only explicit personal interactions. No interim Puck reading or implicit background trigger.
export function interactiveJobs(signal?: AbortSignal) {
  return modelJobs({ signal, direct: job => directProvider()?.job(job),
    selected: job => agentSettings().models.find(m => m.role === job)?.selected ?? null });
}

export function endDiscussion(ask: string) {
  if (active) void active.end(ask);
}

export function discussionStatus() {
  return discussions().orphans().length;
}

export function bindReading(thread: string) {
  discussions().bindReading(thread);
}

export function startReading() {
  return discussions().startReading();
}

export function finishReading(thread: string) {
  return discussions().finishReading(thread);
}

/** Discovery may run before the first discussion request after a restart. */
export function excludedDiscussion(thread: string): boolean {
  return discussions().excluded(thread);
}
