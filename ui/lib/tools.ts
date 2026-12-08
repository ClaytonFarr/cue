import type { Block } from './thread.svelte.ts';

/**
 * How tool calls read in a transcript, as in Amp: one verb per tool on its own line ("Ran", "Viewed"), and a summary
 * for a run of them ("Ran 2 commands, explored 1 media file"). Unknown tools keep their name.
 */
type Kind = { verb: string; one: string; many: string; did: string };
const KINDS: Record<string, Kind> = {
  command: { verb: 'Ran', one: 'command', many: 'commands', did: 'ran' },
  media: { verb: 'Viewed', one: 'media file', many: 'media files', did: 'explored' },
  read: { verb: 'Read', one: 'file', many: 'files', did: 'read' },
  edit: { verb: 'Edited', one: 'file', many: 'files', did: 'edited' },
  create: { verb: 'Created', one: 'file', many: 'files', did: 'created' },
  search: { verb: 'Searched', one: 'search', many: 'searches', did: 'ran' },
  web: { verb: 'Read', one: 'web page', many: 'web pages', did: 'read' },
  thread: { verb: 'Messaged', one: 'thread', many: 'threads', did: 'messaged' },
};
const BY_TOOL: Record<string, keyof typeof KINDS> = {
  shell_command: 'command', Bash: 'command', bash: 'command', mac_shell: 'command',
  view_media: 'media',
  Read: 'read', read_file: 'read', mac_read_file: 'read',
  edit_file: 'edit', Edit: 'edit', MultiEdit: 'edit',
  create_file: 'create', Write: 'create', mac_write_file: 'create',
  Grep: 'search', Glob: 'search', grep: 'search', glob: 'search', finder: 'search', web_search: 'search', WebSearch: 'search',
  read_web_page: 'web', WebFetch: 'web',
  send_thread_message: 'thread',
};

export const isStatus = (b: Block) => b.type === 'tool_use' && b.name === 'set_thread_status' && typeof b.input?.status === 'string';

/** The line label for one tool call: Amp's verb, or the tool's name. */
export function toolVerb(name = '') {
  const k = BY_TOOL[name];
  return k ? KINDS[k].verb : name.replace(/_/g, ' ');
}

/** "Ran 2 commands, explored 1 media file, used 1 other tool"; thinking alone reads "Thought". */
export function groupSummary(blocks: Block[]) {
  const counts = new Map<string, number>();
  let other = 0;
  for (const b of blocks) {
    if (b.type !== 'tool_use') continue;
    const k = BY_TOOL[b.name ?? ''];
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    else other++;
  }
  const parts = [...counts].map(([k, n]) => `${KINDS[k].did} ${n} ${n === 1 ? KINDS[k].one : KINDS[k].many}`);
  if (other) parts.push(`used ${other} ${counts.size ? 'other ' : ''}tool${other === 1 ? '' : 's'}`);
  const s = parts.join(', ') || 'thought';
  return s.charAt(0).toUpperCase() + s.slice(1);
}
