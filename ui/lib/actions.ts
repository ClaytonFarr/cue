import { api } from './api.ts';
import { confirmAction, showError } from './dialog.svelte.ts';
import { hideThread } from './optimistic.svelte.ts';

/** Chat actions shared by the sidebar menu and the chat header (modeled on the Codex app's chat menu). */
/** `hint` is one quiet line under the label that says what the item opens. */
export type MenuItem = { label: string; run: () => unknown; danger?: boolean; separator?: boolean; hint?: string };

export const ampUrl = (id: string) => `https://ampcode.com/threads/${id}`;

export function chatMenu(c: { id: string; title: string; pinned: boolean; kind?: string }, o: { onrename: () => void; onchange: () => void; onremoved?: () => void }): MenuItem[] {
  const done = (p: Promise<unknown>) => p.then(o.onchange, (e) => showError(e.message));
  const what = c.kind === 'space' ? 'Space' : 'Chat';
  return [
    { label: c.pinned ? 'Unpin' : 'Pin', run: () => done(api(`chats/${c.id}/pin`, { pinned: !c.pinned })) },
    // Amp refuses a Space rename through the token (updateThread and updateSpace); ask the Space's agent instead.
    ...(c.kind === 'space' ? [] : [{ label: 'Rename', run: o.onrename }]),
    { label: 'Mark as Unread', run: () => done(api(`chats/${c.id}/unread`, {})) },
    { label: 'Copy Link', run: () => navigator.clipboard.writeText(ampUrl(c.id)), separator: true },
    { label: 'Open in Amp', run: () => window.open(ampUrl(c.id), '_blank', 'noreferrer') },
    {
      label: 'Archive',
      separator: true,
      // Shown at once; the CLI call takes about 0.4 s, and a refusal brings the chat back with a message.
      run: () => {
        const archived = hideThread(c.id, () => api(`chats/${c.id}/archive`, {}), `Couldn't archive “${c.title}”. It's back where it was.`);
        o.onremoved?.();
        return archived.then(o.onchange);
      },
    },
    {
      label: 'Delete',
      danger: true,
      run: async () => {
        const ok = await confirmAction({ title: `Delete ${what}?`, body: `“${c.title}” will be deleted. This cannot be undone.`, action: 'Delete', danger: true });
        if (!ok) return;
        // Shown at once, like Archive; a refusal brings it back with a message.
        const deleted = hideThread(c.id, () => api(`chats/${c.id}/delete`, {}), `Couldn't delete “${c.title}”. It's back where it was.`);
        o.onremoved?.();
        await deleted.then(o.onchange);
      },
    },
  ];
}

/** Project actions for the sidebar's project rows, in the same order as the chat menu. Deleting stays on Amp's settings page. */
export const projectUrl = (p: { namespace: string; name: string }) => `https://ampcode.com/@${p.namespace}/${p.name}`;

export function projectMenu(p: { id: string; name: string; namespace: string }, o: { onnew: () => void; onrename: () => void; onchange: () => void }): MenuItem[] {
  const url = projectUrl(p);
  return [
    { label: 'New Chat', run: o.onnew },
    { label: 'Rename', run: o.onrename },
    { label: 'Copy Link', run: () => navigator.clipboard.writeText(url), separator: true },
    { label: 'Open in Amp', run: () => window.open(url, '_blank', 'noreferrer') },
    { label: 'Project Settings', run: () => window.open(`${url}/settings`, '_blank', 'noreferrer') },
    {
      label: 'Archive',
      separator: true,
      run: async () => {
        const ok = await confirmAction({
          title: 'Archive Project?',
          body: `“${p.name}” and its chats will be archived. Nobody can start or continue a chat in it until you unarchive it in Settings.`,
          action: 'Archive',
        });
        if (ok) await api(`projects/${p.id}/archive`, {}).then(o.onchange, (e) => showError(e.message));
      },
    },
  ];
}
