import Database from 'better-sqlite3';
import path from 'node:path';
import { accountUserId, LOCAL_AUTH, onAccountAuthStop } from './account-auth.ts';
import { amp, startPuck } from './amp/internal.ts';
import { threadSocket } from './amp/threadSocket.ts';
import { BASE, PATHS, PORTAL_CHECK } from './config.ts';
import { coordinatorIdentity } from './coordinator-identity.ts';
import { cueKnowledge } from './coordinator-service.ts';
import { discussionCharacter, Discussions } from './discussions.ts';
import { localModels } from './model-setup.ts';
import { readOnly, trial } from './trial.ts';

let db: Database.Database | undefined;
let account = new AbortController();

function storage(owner: string, generation: string) {
  const profile = JSON.stringify([owner, coordinatorIdentity(PATHS.state), BASE, generation]);
  if (!db) {
    db = new Database(path.join(PATHS.state, 'cue-discussions.sqlite'));
    db.prepare('ATTACH DATABASE ? AS knowledge').run(path.join(PATHS.state, 'cue-record-v1.sqlite'));
    onAccountAuthStop(() => { account.abort(); account = new AbortController(); db?.close(); db = undefined; });
  }
  return { database: db, profile };
}

export function characterSettings(value?: unknown) {
  const { database, profile } = storage(accountUserId(), cueKnowledge().generation);
  return { character: discussionCharacter(database, profile, value) };
}

/** A provider login change invalidates the binding, even when a slot is reused. */
export async function askDiscussion(ask: string, request?: AbortSignal) {
  const owner = accountUserId();
  const models = LOCAL_AUTH && !PORTAL_CHECK && !trial && !readOnly ? localModels() : null;
  const session = models?.session ?? account.signal;
  const status = models?.status();
  const selection = status?.selected ?? 'puck';
  const unselected = status && selection === 'puck' && !status.explicit;
  if (request && (unselected || status?.blocked)) {
    throw Object.assign(Error(status?.notice ?? 'Select an agent in Settings. Nothing sent.'), { status: 409 });
  }
  const provider = unselected ? 'Select an agent in Settings' : selection === 'puck' ? 'Amp/Puck' : selection === 'claude' ? 'Claude Code'
    : `Codex · ${status?.accounts.find(a => a.id === selection)?.name ?? 'ChatGPT'}`;
  // An expired login can still display its local history. Never use the saved identity for a submission.
  const boundIdentity = () => !models || unselected ? 'puck' : !request && status?.blocked ? models.selectedIdentity : models.identity;
  const identity = boundIdentity();
  if (!identity) throw Object.assign(Error('Discussion unavailable'), { status: 409 });
  const { generation, record, unavailable } = await cueKnowledge().read();
  const source = record.asks.find(a => a.id === ask);
  if (session.aborted || accountUserId() !== owner || !source || unavailable.subjects.includes(source.subject)) {
    throw Object.assign(Error('Discussion unavailable'), { status: 409 });
  }
  const { database, profile } = storage(owner, generation);
  const scope = JSON.stringify([profile, identity]);
  const current = () => !signal.aborted && accountUserId() === owner
    && (!models || (models.status().selected === selection && boundIdentity() === identity));
  const refuse = async (): Promise<never> => { throw Error('Unexpected provider or tool'); };
  const local = selection === 'puck' ? null : models!.bind(refuse);
  const chat = new Discussions(database, scope, local ? data => local(`Private discussion only. Use the supplied character and style for advice. No tools, proposals or actions.\n${data}`, refuse, signal) : {
    create: async () => {
      if (!request || !current()) throw Error('Discussion unavailable');
      const id = await startPuck();
      trial?.discussion(id);
      return id;
    },
    owned: async id => {
      // Only startPuck-created bindings, never editor chats. Avoid a first-page probe on every view.
      const { threads } = await amp.threads({ limit: 1, threadIDs: [id], includeArchived: true });
      // Leaving the page cancels presentation, not the reply to an already appended message.
      return accountUserId() === owner && threads.some(t => t.id === id && t.creatorUserID === owner && t.agentMode === 'puck' && !t.archived);
    },
    history: async (id, from) => (await amp.messagesPage(id, from, 3)).messages,
    send: (id, messageId, text) => threadSocket(id).call(socket => {
      if (!request || !current()) throw Error('Account changed');
      return socket.sendBlocks([{ type: 'text', text }], 'puck', { messageId });
    }).then(() => {}),
  }, profile, true, session, status?.explicit === true);
  const disclosure = chat.disclosureSignal(ask);
  const signal: AbortSignal = request ? AbortSignal.any([request, disclosure]) : disclosure;
  return { chat, provider, current, generation, signal };
}
