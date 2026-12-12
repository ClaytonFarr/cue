import { Lexer, type Token, type Tokens } from 'marked';

type Media = { label: string; href: string; raw: string; title?: string };
type Content =
  | { kind: 'text' | 'quote' | 'list' | 'checklist' }
  | { kind: 'table'; columns: string[]; align: Tokens.Table['align']; rows: string[][] }
  | { kind: 'code' | 'diff'; code: string }
  | { kind: 'image'; images: Media[] }
  | { kind: 'link'; links: Media[] };

export type EvidenceBlock = Content & {
  version: 1;
  messageId: string;
  start: number;
  worker?: true;
  format?: 'timeline' | 'comparison' | 'number' | 'chart' | 'map' | 'diagram';
  id: string;
  text: string;
};

// Semantic declarations reuse native Markdown, never execute a chart program,
// guess coordinates or reconstruct numbers. Keep the source kind for rendering.
function declare(block: EvidenceBlock, name: string) {
  if (block.kind === 'image' && block.images.some(image => !image.href)) return;
  if (block.kind === 'link' && block.links.some(link => !link.href)) return;
  switch (name) {
    case 'timeline': if (block.kind !== 'list' && block.kind !== 'table') return; break;
    case 'comparison': if (block.kind !== 'table' || block.columns.length < 2) return; break;
    case 'number': if (block.kind !== 'text' || !/^[-+−]?[$€£]?\d[\d,.]*(?: ?[%a-zA-Z]+)?$/.test(block.text)) return; break;
    case 'chart': case 'map': case 'diagram':
      if (block.kind !== 'image' && block.kind !== 'link') return;
      break;
    default:
      if (name === block.kind && block.kind !== 'text') block.worker = true;
      return;
  }
  block.format = name;
  block.worker = true;
}

// Keep the original spelling of a URL for display. Never turn a relative path into a request to Cue.
function media(t: Tokens.Image | Tokens.Link): Media {
  const href = /^https?:\/\//i.test(t.href) && URL.canParse(t.href) ? t.href : '';
  return { label: t.text, href, raw: t.raw, ...(t.title && { title: t.title }) };
}

// An even run of backslashes leaves the following pipe a separator. Keep
// escaped pipes intact for copying, before Marked unescapes or pads cells.
function sourceCells(line: string) {
  const values: string[] = [];
  let start = 0;
  for (const match of line.matchAll(/(?<!\\)(?:\\\\)*\|/g)) {
    const end = match.index + match[0].length - 1;
    values.push(line.slice(start, end).trim());
    start = end + 1;
  }
  values.push(line.slice(start).trim());
  if (!values[0]) values.shift();
  if (!values.at(-1)) values.pop();
  return values;
}

/** Copy the original Markdown (or code body), never rendered HTML or a UI placeholder. */
export function evidenceCopy(block: EvidenceBlock, part?: string): string | undefined {
  if (!part) {
    if (!('code' in block)) return block.text;
    const body = /^(`{3,}|~{3,})[^\r\n]*(?:\r\n?|\n)([\s\S]*?)(?:\r\n?|\n)\1[ \t]*$/.exec(block.text)?.[2];
    return body ?? block.code;
  }
  const match = /^(header|row|cell|line|image|link)-([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
  if (!match || (match[1] === 'cell') !== !!match[3]) return;
  const kind = match[1], i = Number(match[2]) - 1;
  if (block.kind === 'table') {
    const lines = block.text.split(/\r\n?|\n/);
    if (kind === 'header') return sourceCells(lines[0])[i];
    if (!block.rows[i]) return;
    if (kind === 'row') return lines[i + 2];
    if (kind === 'cell') return sourceCells(lines[i + 2])[Number(match[3]) - 1];
  }
  if ('code' in block && kind === 'line') return block.code.split('\n')[i];
  if (block.kind === 'image' && kind === 'image') return block.images[i]?.raw;
  if (block.kind === 'link' && kind === 'link') return block.links[i]?.raw;
}

function content(t: Token): Content {
  switch (t.type) {
    case 'table': {
      const { header, rows, align } = t as Tokens.Table;
      // GFM silently discards surplus cells. Keep malformed rows readable as source instead.
      if (t.raw.trimEnd().split('\n').slice(2).some(line => sourceCells(line).length > header.length)) return { kind: 'text' };
      const cells = (row: Tokens.TableCell[]) => row.map(c => c.text);
      return { kind: 'table', columns: cells(header), align, rows: rows.map(cells) };
    }
    case 'blockquote': return { kind: 'quote' };
    case 'list': return { kind: (t as Tokens.List).items.some(i => i.task) ? 'checklist' : 'list' };
    case 'code': return { kind: t.lang === 'diff' ? 'diff' : 'code', code: t.text };
    default: return { kind: 'text' };
  }
}

/** Absolute offsets are in the original message, including CRLF. Marked normalizes line endings. */
export function evidenceBlocks(text: string, messageId: string): EvidenceBlock[] {
  if (!text?.trim() || !messageId?.trim()) return [];
  const source = text.replace(/\r\n?/g, '\n');
  const blocks: EvidenceBlock[] = [];
  let cursor = 0, offset = 0;
  function original(at: number) {
    while (cursor < at) {
      if (text.startsWith('\r\n', offset)) offset++;
      offset++; cursor++;
    }
    return offset;
  }
  function add(start: number, end: number, data: Content) {
    if (start >= end) return;
    const from = original(start), to = original(end);
    const previous = blocks.at(-1);
    if (data.kind === 'image' && previous?.kind === 'image') {
      const begin = previous.start;
      if (!text.slice(begin + previous.text.length, from).trim()) {
        previous.images.push(...data.images);
        previous.text = text.slice(begin, to);
        return;
      }
    }
    blocks.push({ version: 1, messageId, start: from, id: `${messageId}:${from}`, text: text.slice(from, to), ...data });
  }

  function extract(body: string, base: number, worker = true) {
    let pos = 0;
    for (const token of Lexer.lex(body)) {
      const at = body.indexOf(token.raw, pos);
      if (at < 0) { add(base + pos, base + body.length, { kind: 'text' }); break; }
      pos = at + token.raw.length;
      if (token.type === 'space') continue;
      const raw = token.raw.replace(/\n+$/, '');
      const start = base + at;
      // Strip only complete answer controls, never examples inside inline code.
      if (token.type !== 'code' && raw.includes('<suggested-replies>')) {
        let suggestions = 0;
        for (const item of Lexer.lexInline(raw)) {
          if (item.type === 'html' && item.raw === '<suggested-replies>') break;
          suggestions += item.raw.length;
        }
        const close = body.indexOf('</suggested-replies>', at + suggestions);
        if (suggestions < raw.length && close >= 0) {
          extract(raw.slice(0, suggestions), start, worker);
          const tail = close + '</suggested-replies>'.length;
          extract(body.slice(tail), base + tail, worker);
          break;
        }
      }
      // A worker fence declares a kind, never a payload to trust. A bad declaration
      // falls through to ordinary extraction of its body, including any other blocks.
      if (worker && token.type === 'code' && /^cue-/.test(token.lang ?? '')) {
        const fence = /^(`{3,}|~{3,})cue-([\w-]+) *\n([\s\S]*?)\n\1 *$/.exec(raw);
        if (fence) {
          const before = blocks.length;
          extract(fence[3], start + raw.indexOf('\n') + 1, false);
          if (blocks.length === before + 1) declare(blocks[before], fence[2]);
          continue;
        }
      }
      if (token.type === 'paragraph') {
        let lineAt = start, prose = start;
        for (const line of raw.split('\n')) {
          const inline = Lexer.lexInline(line).filter(t => t.raw.trim());
          const images = inline.filter((t): t is Tokens.Image => t.type === 'image');
          const links = inline.filter((t): t is Tokens.Link => t.type === 'link');
          const marker = /^:::(?:gallery(?: (?:side-by-side|grid|carousel))?)?\s*$/.test(line);
          if (marker || (inline.length && (images.length === inline.length || links.length === inline.length))) {
            add(prose, lineAt - 1, { kind: 'text' });
            if (!marker) add(lineAt, lineAt + line.length, images.length ? { kind: 'image', images: images.map(media) } : { kind: 'link', links: links.map(media) });
            prose = lineAt + line.length + 1;
          }
          lineAt += line.length + 1;
        }
        add(prose, start + raw.length, { kind: 'text' });
      } else add(start, start + raw.length, content(token));
    }
  }
  extract(source, 0);
  return blocks;
}

/** IDs are local to a report revision (thread, message, source hash), just as
 * in screenIndex. Half-open UTF-16 ranges address the unmodified saved text.
 * Index before any arrangement, clipping or other display selection. */
export function evidenceIndex(text: string, messageId: string) {
  return {
    version: 1 as const,
    blocks: evidenceBlocks(text, messageId).map(({ id, start, text }) => ({ id, start, end: start + text.length })),
  };
}

/** A model can order source blocks, never supply replacement words, URLs or markup. */
export function arrangeEvidence(blocks: EvidenceBlock[], picks: { id: string; text: string }[]) {
  const remaining = new Map(blocks.map(b => [b.id, b]));
  const result: EvidenceBlock[] = [];
  for (const pick of picks) {
    const block = remaining.get(pick?.id);
    if (block && block.text === pick.text) {
      result.push(block);
      remaining.delete(block.id);
    }
  }
  return result;
}
