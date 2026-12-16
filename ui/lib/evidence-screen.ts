// A turn is a one-use reply callback. Only the engine holds the actions and DOM nodes.
type Deck = { ids: string[]; open: (id: string) => boolean };
let deck: Deck | undefined;
let figure: HTMLElement | undefined;
let revision = 0, turn = 0;

export function indexAsks(ids: string[], open: Deck['open']) {
  const entry = { ids, open };
  deck = entry;
  revision++;
  return () => { if (deck === entry) { deck = undefined; revision++; } };
}

export function indexFigure(node: HTMLElement, key: string | null) {
  function remove() {
    node.querySelector('[data-pointed]')?.removeAttribute('data-pointed');
    if (figure === node) { figure = undefined; revision++; }
  }
  function update(next: string | null) {
    remove();
    if (next) { figure = node; revision++; }
  }
  update(key);
  return { update, destroy: remove };
}

const textOf = (node: HTMLElement) => node instanceof HTMLImageElement ? node.alt : node.textContent ?? '';
export function beginEvidenceTurn() {
  // An outgoing Talk figure stays mounted (inert) during its fade. It is no longer on the index.
  const current = ++turn, screen = revision, root = figure?.closest('[inert], [hidden]') ? undefined : figure;
  root?.querySelector('[data-pointed]')?.removeAttribute('data-pointed');
  const nodes = root ? [...root.querySelectorAll<HTMLElement>('th, td, li, pre, img')] : [];
  const parts = Object.freeze(nodes.map(node => Object.freeze({ id: crypto.randomUUID(), text: textOf(node) })));
  const asks = Object.freeze((deck?.ids ?? []).map(ask => Object.freeze({ id: crypto.randomUUID(), ask })));
  const block = root ? crypto.randomUUID() : null;
  const html = root?.innerHTML;
  function reply(id: string | null): boolean {
    if (turn !== current) return false;
    turn++; // Cancellation, refusal and success all close the turn.
    if (!id || revision !== screen || document.hidden || document.querySelector('dialog[open]')) return false;
    if (root && (!root.isConnected || root.closest('[inert], [hidden]') || root.innerHTML !== html)) return false;
    const ask = asks.find(a => a.id === id);
    if (ask) return deck?.open(ask.ask) ?? false;
    if (!root) return false;
    const target = id === block ? root : nodes[parts.findIndex(p => p.id === id)];
    if (!target || !root.contains(target) || !target.getClientRects().length) return false;
    if (target !== root) target.setAttribute('data-pointed', '');
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  return { asks, block, parts, reply };
}
