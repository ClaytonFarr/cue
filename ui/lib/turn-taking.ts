/**
 * The Mac call's turn rules (voice/pipeline.py), for the browser call. Pure: the caller feeds 32 ms frames
 * (512 samples at 16 kHz) with Silero's speech probability and a loudness, and supplies the two models.
 *
 * - Speech starts after 0.2 s of frames that are speech (Silero 0.7 and the loudness gate), and stops after
 *   0.2 s without (Pipecat's VADParams defaults; vad_stop_secs 0.2).
 * - When speech stops, Smart Turn v3.2 judges the last 8 s of the turn; above 0.8 the turn ends.
 * - Otherwise the turn waits through a thinking pause: it ends after 3 s of silence, or after 0.8 s when the
 *   words so far are a short complete phrase (a greeting, "okay", a short question). Any new speech cancels it.
 */
export const FRAME = 512, RATE = 16000;
const FRAME_SECS = FRAME / RATE;
export const TURN = {
  confidence: 0.7, startSecs: 0.2, stopSecs: 0.2, threshold: 0.8, fallbackSecs: 3, shortSecs: 0.8,
  preSpeechSecs: 0.5, maxSecs: 600,
};

// voice/pipeline.py SHORT_COMPLETE, CONTINUES and short_complete, unchanged.
const SHORT_COMPLETE = new RegExp(
  "^(?:(?:uh|um|oh|ah|hey|so|okay|ok|well|yeah)[,.!]?\\s+)?" +
  "(?:hi|hello|hey there|yes|yeah|yep|no|nope|okay|ok|okay okay|sure|right|got it|cool|great|perfect" +
  "|thanks|thank you|thanks a lot|that makes sense|makes sense|sounds good|good|fine|never ?mind|forget it" +
  "|cancel that|stop|go ahead|go on|bye|goodbye|good morning|good night|mm-?hm|uh-huh" +
  "|are you there|are you still there|can you hear me|you there|still there)[.!?]*$", 'i');
const CONTINUES = new Set(('the a an to and or but so of for with in on at by from about if whether that than my your our ' +
  'their his her its this these those is are was were be been can could would should will i we you ' +
  'they he she um uh like then because what which who how when where').split(' '));

// Last words of a pause in the middle of a thought.
const HOLDS = new Set('think thinking see wait on wondering hmm'.split(' '));

export function shortComplete(text: string, maxWords = 6) {
  const t = text.split(/\s+/).filter(Boolean).join(' ').trim();
  const words = t.toLowerCase().replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > maxWords) return false;
  if (SHORT_COMPLETE.test(t)) return true;
  if (/(\.\.\.|…)$/.test(t) || (!t.endsWith('?') && HOLDS.has(words.at(-1)!))) return false; // "Let me think." or "Hold on.": he is still going
  return /[?.!]$/.test(t) && !CONTINUES.has(words.at(-1)!) && words.length >= 2;
}

export type TurnModels = {
  /** Smart Turn probability that the turn is finished, for the last 8 s of the turn. */
  smartTurn(audio: Float32Array): Promise<number>;
  transcribe(audio: Float32Array): Promise<string>;
};
export type TurnEvents = {
  /** Speech confirmed (0.2 s): the caller stops playback here (barge-in). */
  onspeech?(): void;
  onquiet?(): void;
  /** A finished turn's words; empty turns are dropped. */
  onturn(text: string): void;
  onerror?(error: unknown): void;
};

export class TurnTaker {
  private frames: Float32Array[] = [];
  private pre: Float32Array[] = [];
  private speaking = false;
  private inTurn = false;
  private run = 0;
  private quiet = 0;
  private silence = 0;
  /** Frames since this pause began; null while speaking or outside a turn. */
  private pause: number | null = null;
  private complete = false;
  /** The words up to the last stop; cleared when speech resumes. */
  private words: string | null = null;
  /** The words of the turn so far, being transcribed since the last stop. */
  private heard: Promise<string> | null = null;
  /** Counts mutes and hang-ups: a turn that ended before one is not sent. */
  private session = 0;
  /** Least loudness (dBFS) that counts as speech; the caller raises it while the agent talks (speaker echo). */
  gate = -Infinity;
  constructor(private models: TurnModels, private events: TurnEvents, private params = TURN) {}

  get active() { return this.inTurn; }

  /** One 32 ms frame. Returns once the frame is accounted for; model work continues in the background. */
  push(samples: Float32Array, probability: number, loudness: number) {
    const voiced = probability >= this.params.confidence && loudness >= this.gate;
    const startFrames = Math.round(this.params.startSecs / FRAME_SECS);
    const stopFrames = Math.round(this.params.stopSecs / FRAME_SECS);
    if (this.inTurn) {
      this.frames.push(samples);
      if (this.frames.length * FRAME_SECS >= this.params.maxSecs) return void this.end();
    } else {
      this.pre.push(samples);
      if (this.pre.length > Math.round(this.params.preSpeechSecs / FRAME_SECS) + startFrames) this.pre.shift();
    }
    if (voiced) {
      this.quiet = 0;
      if (!this.speaking && ++this.run >= startFrames) this.started();
    } else {
      this.run = 0;
      if (this.speaking && ++this.quiet >= stopFrames) this.stopped();
    }
    if (this.pause !== null) {
      this.pause++;
      const secs = this.pause * FRAME_SECS;
      if (this.complete && this.words !== null) return void this.end();
      if (secs >= this.params.fallbackSecs) return void this.end();
      if (secs >= this.params.shortSecs && this.words !== null && shortComplete(this.words)) return void this.end();
    }
  }

  /** Drop the current turn, and one that is ending (mute, hang-up). */
  reset() { this.clear(); this.session++; }

  private clear() {
    this.frames = []; this.pre = []; this.speaking = this.inTurn = this.complete = false;
    this.pause = null; this.words = null; this.heard = null; this.run = this.quiet = 0;
    this.token++; // pending model results are dropped
  }

  private token = 0;
  private started() {
    this.speaking = true;
    this.pause = null; this.complete = false; this.words = null; this.heard = null;
    this.token++;
    if (!this.inTurn) { this.inTurn = true; this.frames = this.pre; this.pre = []; }
    this.events.onspeech?.();
  }

  private stopped() {
    this.speaking = false;
    this.quiet = 0;
    // The pause began stopFrames ago; count from there, as Pipecat does.
    this.pause = Math.round(this.params.stopSecs / FRAME_SECS);
    this.events.onquiet?.();
    const token = ++this.token;
    const audio = this.audio();
    // Judge and transcribe at once: a finished turn then needs no second wait for its words.
    this.models.smartTurn(audio.subarray(Math.max(0, audio.length - RATE * 8))).then((p) => {
      if (token === this.token && p > this.params.threshold) this.complete = true;
    }, (e) => token === this.token && this.events.onerror?.(e));
    const heard = this.heard = this.models.transcribe(audio);
    heard.then((text) => {
      if (token !== this.token) return;
      this.words = text;
    }, (e) => {
      // end() transcribes afresh, and reports a second failure itself.
      if (token === this.token) this.heard = null;
    });
  }

  private audio() {
    const out = new Float32Array(this.frames.length * FRAME);
    this.frames.forEach((f, i) => out.set(f, i * FRAME));
    return out;
  }

  /**
   * Ends the turn at once, so the next frames start a new one. Its words are those already transcribed, the
   * transcription still running for this pause, or (at the time limit, mid-speech) a transcription of the whole turn.
   */
  private end() {
    const session = this.session;
    const words = this.words !== null ? Promise.resolve(this.words)
      : this.pause !== null && this.heard ? this.heard : this.models.transcribe(this.audio());
    this.clear();
    words.then((text) => { if (session === this.session && text.trim()) this.events.onturn(text.trim()); },
      (e) => { if (session === this.session) this.events.onerror?.(e); });
  }
}
