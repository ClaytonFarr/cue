import { api, BROWSER_SPEECH } from './api.ts';
import { availability, browserSpeechPack, installBrowserSpeech, localRecognition } from './browser-speech.svelte.ts';
import { checkParakeet, parakeet, setParakeet } from './browser-stt.svelte.ts';
import { downloadTurnModels, mb, turnModelsCached, TURN_BYTES } from './voice-models.ts';

/**
 * First use of the mic or Talk (docs/voice-input-design.md). When something they need is not on this
 * device yet, a panel opens beside the button with one choice and its size. Its download shows progress there and then
 * goes on into what was asked for. Settings › Voice is the fallback for other choices.
 */
export type Purpose = 'dictate' | 'talk';
type Phase = 'offer' | 'downloading' | 'unsupported' | 'error';

export const voiceSetup = $state({
  /** Set while the panel is open. */
  purpose: null as Purpose | null,
  anchor: null as { top: number; bottom: number; left: number; width: number } | null,
  phase: 'offer' as Phase,
  /** What gives the words: Built-In (Chrome adds English), or More Accurate (Parakeet) where Chrome cannot. Null when it is ready. */
  words: null as 'pack' | 'parakeet' | null,
  /** Talk also needs the turn-taking models. */
  turn: false,
  progress: '',
  /** 0 to 1 when the download reports its size; null while it cannot. */
  fraction: null as number | null,
  error: '',
});
let next: (() => unknown) | null = null;
let checking = 0;
/** The one download at a time, and what it is for; a click while it runs reopens its progress. */
let inflight: { purpose: Purpose; done: Promise<void> } | null = null;
/** The control that opened the panel; focus returns to it on close. */
let opener: HTMLElement | null = null;

/** What is missing for this purpose; 'unsupported' when nothing can be downloaded to make it work here. */
async function missing(purpose: Purpose): Promise<{ words: 'pack' | 'parakeet' | null; turn: boolean } | 'unsupported'> {
  const turn = purpose === 'talk' && !(await turnModelsCached());
  // Status only: loading the model here would hold up the click with no feedback; dictation and calls load it.
  if (parakeet.enabled) {
    if (parakeet.status === 'unchecked' || parakeet.status === 'checking') await checkParakeet();
    if (['ready', 'downloaded', 'loading'].includes(parakeet.status)) return { words: null, turn };
  }
  let pack = 'unsupported';
  try { pack = await availability(localRecognition().Ctor); } catch {}
  if (pack === 'available') return { words: null, turn };
  if (pack === 'downloadable' || pack === 'downloading') return { words: 'pack', turn };
  await checkParakeet();
  if (parakeet.status === 'downloadable' || parakeet.status === 'downloaded') return { words: 'parakeet', turn };
  return 'unsupported';
}

/**
 * Runs `go` now when everything is ready; otherwise opens the setup panel beside `from`, the button that was pressed,
 * else the focused control. A click does not always focus its button (Safari, a shortcut), so callers pass it.
 */
export async function requestVoice(purpose: Purpose, go: () => unknown, from?: HTMLElement | null) {
  // A shortcut pressed inside the open panel keeps its place and its opener.
  const inside = voiceSetup.purpose !== null && document.activeElement?.closest('.voice-setup');
  const focused = inside ? opener : from?.getClientRects().length ? from : document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const at = inside ? null : focused?.getBoundingClientRect();
  const anchor = inside ? voiceSetup.anchor : at ? { top: at.top, bottom: at.bottom, left: at.left, width: at.width } : null;
  if (inflight) {
    // A download is running (perhaps hidden): show its progress again; it goes on into this request if it is the same kind.
    opener = focused;
    next = inflight.purpose === purpose ? go : null;
    Object.assign(voiceSetup, { purpose: inflight.purpose, anchor, phase: 'downloading' });
    return;
  }
  const id = ++checking;
  if (!BROWSER_SPEECH) {
    // Never start recording, capture a call destination or ask for mic permission during a repair.
    const status = await api('voice/status').catch((e: Error) => ({ state: 'error', error: e.message }));
    if (id !== checking) return;
    if (['ready', 'starting', 'off'].includes(status.state)) return go();
    opener = focused;
    Object.assign(voiceSetup, { purpose, anchor, phase: 'offer', error: status.state === 'setup'
      ? 'Voice setup is in progress. Check its progress in Voice Settings.'
      : status.error || 'Set up voice in Settings before calling or dictating.' });
    return;
  }
  const need = await missing(purpose);
  if (id !== checking || inflight) return;
  if (need !== 'unsupported' && !need.words && !need.turn) return go();
  next = go;
  opener = focused;
  Object.assign(voiceSetup, {
    purpose, anchor, phase: need === 'unsupported' ? 'unsupported' : 'offer',
    words: need === 'unsupported' ? null : need.words, turn: need !== 'unsupported' && need.turn, progress: '', fraction: null, error: '',
  });
}

/** The panel's one choice: download what is missing, then go on into what was asked for, if the panel is still open. */
export function acceptVoiceSetup() {
  if (!BROWSER_SPEECH) return openVoiceSettings();
  const { purpose, words, turn } = voiceSetup;
  if (!purpose || inflight) return;
  Object.assign(voiceSetup, { phase: 'downloading', error: '', fraction: null });
  const done = (async () => {
    try {
      if (words === 'pack') {
        voiceSetup.progress = 'Turning on Built-In dictation…';
        // Chrome can hang here (headless, or an install that never finishes): stop waiting after 2 minutes.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(
          'Chrome did not finish turning on English in 2 minutes. Try again, or choose More Accurate in Voice Settings.')), 120_000); });
        try { await Promise.race([installBrowserSpeech(), limit]); } finally { clearTimeout(timer); }
        if (browserSpeechPack.status !== 'available') throw new Error('Chrome could not turn on English recognition.');
      } else if (words === 'parakeet') {
        voiceSetup.progress = parakeet.status === 'downloaded' ? 'Turning on More Accurate dictation…' : 'Downloading More Accurate dictation…';
        await setParakeet(true);
        if (parakeet.status !== 'ready') throw new Error(parakeet.error || 'More Accurate dictation did not load.');
      }
      if (turn) {
        voiceSetup.fraction = 0;
        await downloadTurnModels((got, total) => {
          voiceSetup.progress = `Downloading turn-taking models · ${Math.round(got / 1_000_000)} of ${mb(total)}`;
          voiceSetup.fraction = got / total;
        });
      }
    } catch (error) {
      inflight = null;
      // Hidden: the next click checks again and offers what is still missing.
      if (voiceSetup.purpose) Object.assign(voiceSetup, { phase: 'error', error: error instanceof Error ? error.message : String(error) });
      return;
    }
    inflight = null;
    const go = voiceSetup.purpose ? next : null;
    closeVoiceSetup(false);
    await go?.();
  })();
  inflight = { purpose, done };
}

/** Not Now, Hide, Escape or a click outside. A download in progress goes on; it only does not continue afterwards. */
export function closeVoiceSetup(refocus = true) {
  checking++;
  next = null;
  voiceSetup.purpose = null;
  if (refocus && opener?.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}

/** The fallback: Settings › Voice, scrolled to its section. */
export function openVoiceSettings() {
  closeVoiceSetup(false);
  const url = new URL(location.href);
  url.searchParams.set('settings', '1');
  url.hash = 'voice-heading';
  history.pushState(null, '', url);
  dispatchEvent(new PopStateEvent('popstate'));
}

/** The panel's words: what runs here, and what the one choice downloads. */
export function setupText(s: typeof voiceSetup) {
  const talk = s.purpose === 'talk';
  if (!BROWSER_SPEECH) return { title: 'Set Up Voice', body: s.error, action: 'Voice Settings' };
  if (s.phase === 'unsupported') return { title: talk ? 'Talk Needs Chrome' : 'Dictation Needs Chrome',
    body: "This browser can't turn speech into text on this device. Open Cue in desktop Chrome." };
  // Settings' words: Built-In is turned on (Chrome adds English once); More Accurate and the turn models download.
  const what = talk ? 'Talk' : 'Dictation';
  const turnOn = s.words === 'pack' ? 'turns on Built-In dictation, which adds English to Chrome'
    : s.words === 'parakeet' && parakeet.status === 'downloaded' ? 'turns on More Accurate dictation, which is already downloaded' : '';
  const downloads = [
    s.words === 'parakeet' && parakeet.status !== 'downloaded' ? `More Accurate dictation (${mb(parakeet.bytes)})` : '',
    s.turn ? `${mb(TURN_BYTES)} to hear when you finish speaking` : '',
  ].filter(Boolean);
  const does = [turnOn, downloads.length ? `downloads ${downloads.join(' and ')}` : ''].filter(Boolean).join(', and ');
  return {
    title: talk ? 'Set Up Talk' : 'Set Up Dictation',
    body: `${what} runs on this device. The first time, it ${does}.`,
    action: `${turnOn && downloads.length ? 'Set Up' : downloads.length ? 'Download' : 'Turn On'} and ${talk ? 'Talk' : 'Dictate'}`,
  };
}
