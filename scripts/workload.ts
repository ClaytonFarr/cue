export function controlMatches(messages: any[], text: string, id: string) {
  return messages.filter(m => m.role === 'user' && ((m.protocolMessageID ?? m.messageId) === id ||
    m.content?.some((b: any) => b.text?.includes(text)))).length;
}

export function compare(row: any) {
  const wait = row.mine && row.active && row.flagged && (row.user === null || row.set > row.user);
  const current = row.asks.filter((a: any) => !a.stop && (!row.turn || a.source === row.turn));
  const stops = row.asks.filter((a: any) => a.stop && row.state === 'error' && row.active);
  const match = wait && current.length > 0;
  const miss = !wait || match ? null : !row.listed ? 'outside list' : row.space ? 'Space' : !row.words ? 'empty flag' :
    row.excluded ? 'excluded label' : row.skipped ? 'unavailable source' : row.state !== 'idle' ? 'not idle' :
    row.user > row.finished && row.finished !== null ? 'later input' : row.asks.length ? 'different turn' : row.sourcePresent === false ? 'missing turn' : 'inspect';
  const extra = row.asks.length - Number(match) - Math.min(stops.length, 1);
  const stale = row.asks.filter((a: any) => !row.active || (row.turn && row.turn !== a.source) ||
    (a.stop ? row.state !== 'error' : row.flagged && row.user !== null && row.user >= row.set)).length;
  const origin = row.starter ? row.starterMode ?? 'unknown' : row.firstUser ? 'direct' : 'unknown';
  return { wait, match, miss, extra, stale, origin };
}
