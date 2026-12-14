/** One call, with no chat or worker capability. Home is a real destination (null).
 * A switch invalidates even an A → B → A round trip while recognition or Discuss is pending. */
export function coordinatorCall(ask: string | null, binding: string, draft: (ask: string | null, text: string, binding: string) => void) {
  let revision = 0, turn = 0, started: number | undefined;
  let epoch = 0, quiet = false, pending = '', closed = false;
  let playedEpoch = -1;
  let offered = 0;
  let interruption = 0;
  let stillVisible: (() => boolean) | undefined;
  let playback: 'verbatim' | 'condensed' = 'verbatim', preference = 0;
  let summary: { text: string; preference: number } | undefined;
  let play: ((text: string, epoch: number, revision: number) => void) | undefined;
  let stop: ((revision: number, suspended: boolean) => void) | undefined;

  function flush() {
    if (closed || !binding || !play || !quiet || !pending || offered) return;
    if (stillVisible && !stillVisible()) {
      pending = '';
      stillVisible = undefined;
      return;
    }
    // Decide only when playback starts, not when a queued reply arrives.
    if (summary?.preference !== preference) summary = undefined;
    const reply = summary?.text ?? pending;
    // Native cue-speak accepts one bounded frame per quiet window. Browser
    // synthesis handles a whole reply and has no server epochs.
    let end = reply.length;
    if (epoch > 0) {
      playedEpoch = epoch;
      if (end > 2000) {
        end = reply.lastIndexOf(' ', 2000);
        if (end < 1000) end = /[\uD800-\uDBFF]/.test(reply[1999]) ? 1999 : 2000;
      }
    }
    const text = reply.slice(0, end);
    if (epoch > 0) offered = end;
    else { pending = ''; summary = undefined; }
    quiet = false;
    play(text, epoch, revision);
  }

  function interrupt() {
    interruption++;
    pending = '';
    stillVisible = undefined;
    summary = undefined;
    offered = 0;
    quiet = false;
  }

  function select(next: string | null, key: string) {
    if (closed || (next === ask && key === binding)) return;
    ask = next;
    binding = key;
    revision++;
    interrupt();
    started = undefined;
    stop?.(revision, !binding);
  }

  return {
    connect(speak: typeof play, interrupt: typeof stop) {
      play = speak;
      stop = interrupt;
      if (revision) stop?.(revision, !binding);
      flush();
    },
    select,
    interrupt,
    suspend() { select(ask, ''); },
    get suspended() { return !binding; },
    // The browser binds the callback when creating a TurnTaker, before any STT.
    browserDraft() {
      const captured = revision;
      return (text: string) => {
        if (!closed && binding && captured === revision && text.trim()) draft(ask, text.trim(), binding);
      };
    },
    browserQuiet(value: boolean) {
      quiet = value;
      flush();
    },
    setPlayback(mode: 'verbatim' | 'condensed') {
      if (mode !== playback) preference++;
      playback = mode;
    },
    get playback() { return playback; },
    reply(id: string | null, key: string) {
      const captured = interruption, requested = preference;
      return (text: string, spoken?: string, visible?: () => boolean) => {
        if (closed || !binding || key !== binding || captured !== interruption || id !== ask) return;
        stillVisible = visible;
        pending = text.trim();
        summary = playback === 'condensed' && typeof spoken === 'string' && spoken.trim() && spoken.length < text.length
          ? { text: spoken.trim(), preference: requested } : undefined;
        offered = 0;
        flush();
      };
    },
    message(data: { type: string; turn?: number; revision?: number; text?: string; epoch?: number; state?: string; accepted?: boolean }) {
      if (closed || !binding || !data || data.revision !== revision) return;
      if (data.type === 'cue-playback' && offered && data.epoch === playedEpoch && typeof data.accepted === 'boolean') {
        if (data.accepted) {
          pending = (summary?.text ?? pending).slice(offered).trimStart();
          summary = undefined;
        }
        offered = 0;
        flush();
      } else if (data.type === 'cue-start' && data.turn && Number.isSafeInteger(data.turn) && data.turn > turn) {
        turn = data.turn;
        started = revision;
        interrupt();
        return 'interrupted';
      } else if (data.type === 'cue-transcript' && data.turn === turn && started !== undefined) {
        const current = started === revision;
        started = undefined;
        if (current && data.text?.trim()) draft(ask, data.text.trim(), binding);
      } else if (data.type === 'cue-state' && data.epoch && data.epoch > epoch) {
        epoch = data.epoch;
        quiet = false;
        return data.state;
      } else if ((data.type === 'cue-idle' || data.type === 'cue-quiet') && data.epoch === epoch && epoch > 0 && epoch !== playedEpoch && started === undefined) {
        quiet = true;
        flush();
      }
    },
    close() { closed = true; },
  };
}
