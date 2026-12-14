import { evidenceBlocks, type EvidenceBlock } from './cue-evidence.ts';
import { sessionDeck, type DeckChoice } from '../../server/cue-ranking.ts';
import type { CueService } from '../../server/cue-service.ts';

export type ScreenReport = { text: string; message: string; revision?: string };
export type ScreenMove = {
  action: 'show' | 'details' | 'scroll' | 'focus' | 'highlight' | 'clear';
  blockId: string;
  revision: string;
  part?: string;
  words?: string;
};
export type StageChoice = {
  id: string | null;
  move?: ScreenMove;
  hidden?: Record<string, boolean>;
  expanded?: Record<string, boolean>;
};

/** Local only. When there is no saved revision, compare the exact source, not
 * an offset, length or excerpt. Never send this index to an agent. */
export function screenIndex({ text, message, revision }: ScreenReport) {
  return { blocks: evidenceBlocks(text, message), revision: revision || text };
}

/** Literal, case-sensitive words. Don't mark `12` in `120` or `paid` in `unpaid`. */
export function exactWords(text: string, words: string, from = 0) {
  if (!words.trim()) return -1;
  const word = /[\p{L}\p{M}\p{N}_]/u;
  for (let at = text.indexOf(words, from); at >= 0; at = text.indexOf(words, at + 1)) {
    if (word.test(words[0]) && word.test(text[at - 1] ?? '')) continue;
    if (word.test(words.at(-1)!) && word.test(text[at + words.length] ?? '')) continue;
    return at;
  }
  return -1;
}

/** The only addressable objects. Keep these names in step with CueEvidence's
 * data-part attributes. Neither markup nor controls are part of this list. */
function* parts(block: EvidenceBlock): Generator<[string, string]> {
  switch (block.kind) {
    case 'table':
      for (const [i, value] of block.columns.entries()) yield [`header-${i + 1}`, value];
      for (const [i, row] of block.rows.entries()) {
        yield [`row-${i + 1}`, ''];
        for (const [j, value] of row.entries()) yield [`cell-${i + 1}-${j + 1}`, value];
      }
      break;
    case 'code': case 'diff':
      for (const [i, line] of block.code.split('\n').entries()) yield [`line-${i + 1}`, line];
      break;
    case 'image':
      for (const [i, image] of block.images.entries()) yield [`image-${i + 1}`, image.label];
      break;
    case 'link':
      for (const [i, link] of block.links.entries()) {
        yield [`link-${i + 1}`, link.label];
        if (link.href !== link.label) yield [`link-${i + 1}`, link.href];
      }
      break;
    default: yield ['', block.text];
  }
}

/** A direct reply has no user-selected position to resolve repeated words. */
export function citationTarget(report: ScreenReport, words: string): ScreenMove | undefined {
  const index = screenIndex(report);
  let target: ScreenMove | undefined;
  for (const block of index.blocks) {
    // Titles are visible but the renderer cannot mark them.
    const media = block.kind === 'link' ? block.links : block.kind === 'image' ? block.images : [];
    if (media.some(item => item.title && exactWords(item.title, words) >= 0)) return;
    for (const [part, value] of parts(block)) {
      const at = exactWords(value, words);
      if (at < 0) continue;
      if (target || exactWords(value, words, at + 1) >= 0) return;
      target = { action: 'highlight', blockId: block.id, revision: index.revision, words, ...(part && { part }) };
    }
  }
  return validMove(index, target);
}

function contains(block: EvidenceBlock, part?: string, words?: string) {
  if (words !== undefined && (typeof words !== 'string' || exactWords(block.text, words) < 0)) return false;
  if (part === undefined && words === undefined) return true;
  for (const [name, value] of parts(block)) {
    if (part !== undefined && (!part || name !== part)) continue;
    if (words === undefined || exactWords(value, words) >= 0) return true;
  }
  return false;
}

export function validMove(index: ReturnType<typeof screenIndex>, move?: ScreenMove): ScreenMove | undefined {
  if (!move || move.revision !== index.revision || Object.keys(move).some(key =>
    !['action', 'revision', 'blockId', 'part', 'words'].includes(key))) return;
  const target = index.blocks.find(block => block.id === move.blockId);
  if (!target || !contains(target, move.part, move.words)) return;
  switch (move.action) {
    case 'clear': if (move.part !== undefined) return; break;
    case 'show': case 'details': case 'focus': case 'scroll': break;
    case 'highlight': return move; // Without words, ring the object itself.
    default: return;
  }
  if (move.words === undefined) return move;
}

type Drawer = 'evidence' | 'overview';
export function resolveDrawerRequest(text: string, available: readonly Drawer[]): Drawer | undefined {
  const match = /^(?:open|show)(?: me)? (?:the )?(details|what['’]s in play)(?: drawer)?$/i.exec(text.trim());
  if (!match) return;
  const drawer = /^details$/i.test(match[1]) ? 'evidence' : 'overview';
  if (available.includes(drawer)) return drawer;
}

const targetRequest = /^(show|focus|details|highlight|scroll)(?: me| on| to)? (?:the )?(?:"([^"\r\n]+)"(?: in (?=\w)|$))?(?:(row|cell|header|line|image|link)[ -]([1-9]\d*(?:[ -][1-9]\d*)?)(?: in (?=\w)|$))?(?:block ([1-9]\d*)|([a-z]+))?$/i;
const nextRequest = /^(?:next|show (?:me )?(?:the )?next ask)$/i;
const waitingRequest = /^what( else)?(?: is|['’]s) waiting(?: on me| for me)?\??$/i;
export function navigationRequest(text: string) {
  return waitingRequest.test(text) || nextRequest.test(text) || /^show me$/i.test(text) || !!resolveDrawerRequest(text, ['overview', 'evidence']);
}

type View = Awaited<ReturnType<CueService['read']>> & { deck: { id: string; urgent: boolean }[] };
export function navigation(view: View, ask: string | null, text: string, choice: DeckChoice | null) {
  const subjects = new Map(view.record.subjects.flatMap(s => 'unavailable' in s ? [] : [[s.id, s] as const]));
  const current = view.record.asks.find(a => a.id === ask);
  if (ask !== null && (!current || !subjects.has(current.subject))) return;
  const waiting = waitingRequest.exec(text);
  if (waiting) return { action: 'drawer' as const, drawer: 'overview' as const, ask, waiting: waiting[1] && ask ? 'others' as const : 'all' as const };
  const drawer = resolveDrawerRequest(text, current ? ['overview', 'evidence'] : ['overview']);
  if (drawer) return { action: 'drawer' as const, drawer, ask };
  if (/^show me$/i.test(text) && current) return { action: 'ask' as const, ask: current.id };
  if (!nextRequest.test(text) && !/^show me$/i.test(text)) return;
  const rows = view.deck.flatMap(row => {
    const item = view.record.asks.find(a => a.id === row.id);
    const subject = item && subjects.get(item.subject);
    return subject ? [{ ...row, project: subject.project?.id ?? subject.project?.name ?? '' }] : [];
  });
  const deck = sessionDeck(rows, choice, row => row.project, row => row.urgent);
  const index = deck.findIndex(row => row.id === ask);
  if (deck.length && (index < 0 || deck.length > 1)) return { action: 'ask' as const, ask: deck[(index + 1) % deck.length].id };
}

export const readQuote = (text: string) => /^read ("[^"\r\n]+"(?: in block [1-9]\d*)?)$/i.exec(text)?.[1];
export function screenCommand(text: string) {
  return !!readQuote(text) || navigationRequest(text) || targetRequest.test(text) ||
    /^(?:clear(?: highlights?)?|(?:show (?:me )?(?:the )?)?(?:details|source report))$/i.test(text);
}

/** Explicit user/engine commands only, never a discussion reply. One-based,
 * in source order. Ambiguous targets and compound instructions fail closed. */
export function resolveScreenRequest(report: ScreenReport, text: string): ScreenMove | undefined {
  const { blocks, revision } = screenIndex(report);
  if (!blocks.length) return;
  const request = text.trim();
  if (/^clear(?: highlights?)?$/i.test(request)) return { action: 'clear', blockId: blocks[0].id, revision };
  if (/^(?:show (?:me )?(?:the )?)?(?:details|source report)$/i.test(request)) return { action: 'details', blockId: blocks[0].id, revision };
  const quote = readQuote(request);
  const command = targetRequest.exec(quote ? `highlight ${quote}` : request);
  if (!command) return;
  const [, verb, words, object, position, number, kind] = command;
  const action = verb.toLowerCase() as ScreenMove['action'];
  if ((!words && !object && !number && !kind) || (words && action !== 'highlight')) return;
  const part = object && `${object.toLowerCase()}-${position.replace(' ', '-')}`;
  const matches = blocks.filter((block, i) => (!number || i + 1 === Number(number)) &&
    (!kind || block.kind === kind.toLowerCase() || block.format === kind.toLowerCase()) && contains(block, part, words));
  if (matches.length !== 1) return;
  return { action, blockId: matches[0].id, revision, ...(words && { words }), ...(part && { part }) };
}
