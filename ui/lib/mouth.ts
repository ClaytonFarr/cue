/**
 * Puck's mouth follows the sound of his reply (Clayton, 2026-12-10: "let's try the mouth thing", after Amp's car
 * mode). No model and no text timing: each frame reads the reply's spectrum and turns it into three values.
 * - open (0 to 1): how loud he is, relative to his recent peak, and how open the vowel sounds (a high first formant,
 *   as in "ah", opens wider than "ee").
 * - wide (-1 round to 1 spread): where the second formant sits ("ee" spreads, "oo" rounds).
 * - press (0 to 1): a hum with little else (m, b, p) presses the lips together.
 * Hiss (s, sh) closes the mouth to a narrow slit. A spring per value keeps the motion smooth, and it shuts faster
 * than it opens so syllables read crisply.
 */
export type MouthShape = { open: number; wide: number; press: number };
export const SHUT: MouthShape = { open: 0, wide: 0, press: 0 };

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** Reads the spectrum the analyser holds now: power (linear) per band and the two formant centroids. */
export function spectrum(db: Float32Array, rate: number) {
  const hz = rate / 2 / db.length;
  const band = (lo: number, hi: number) => {
    let p = 0;
    for (let i = Math.max(1, Math.floor(lo / hz)); i < Math.min(db.length, Math.ceil(hi / hz)); i++) p += 10 ** (db[i] / 10);
    return p;
  };
  const centroid = (lo: number, hi: number, fallback: number) => {
    let p = 0, f = 0;
    for (let i = Math.max(1, Math.floor(lo / hz)); i < Math.min(db.length, Math.ceil(hi / hz)); i++) { const q = 10 ** (db[i] / 10); p += q; f += q * i * hz; }
    return p > 0 ? f / p : fallback;
  };
  const hum = band(70, 380), voice = band(380, 1100), mid = band(1100, 3200), hiss = band(3200, 9000);
  const total = hum + voice + mid + hiss;
  return { level: 10 * Math.log10(total + 1e-12), hum, voice, mid, hiss, total, f1: centroid(250, 950, 550), f2: centroid(950, 2900, 1500) };
}

/** The mouth's target from one reading. `peak` is the loudest recent level in dB; the caller keeps it. */
export function shapeOf(s: ReturnType<typeof spectrum>, peak: number): MouthShape {
  if (s.level < peak - 34 || s.level < -75) return SHUT;
  const loud = clamp((s.level - (peak - 26)) / 26);
  let open = loud ** 1.2 * (0.35 + 0.65 * clamp((s.f1 - 300) / 450));
  let wide = clamp((s.f2 - 1450) / 550, -1, 1) * 0.8;
  let press = 0;
  const hissy = s.hiss / s.total;
  if (hissy > 0.35) { const k = clamp((hissy - 0.35) / 0.3); open *= 1 - 0.85 * k; wide += (0.5 - wide) * k; }
  const hummy = s.hum / (s.hum + s.voice + s.mid);
  if (hummy > 0.7 && hissy < 0.2) { const k = clamp((hummy - 0.7) / 0.2); open *= 1 - 0.85 * k; press = k * loud; }
  return { open: clamp(open), wide, press };
}

/** A critically damped spring per value: `w` is its speed (rad/s), `close` its speed back toward shut. */
const SPRINGS = { open: { w: 32, close: 48 }, wide: { w: 18, close: 18 }, press: { w: 36, close: 36 } };

/**
 * A mouth that follows an analyser on the reply. With no analyser (it cannot be measured here) `fallback` gives a
 * loudness from 0 to 1, or null when he is silent; the mouth then only opens and shuts.
 */
export function followVoice(analyser: () => AnalyserNode | null, fallback: () => number | null) {
  const now: MouthShape = { ...SHUT }, speed: MouthShape = { ...SHUT };
  let peak = -40, last = 0, buf: Float32Array<ArrayBuffer> | null = null;
  return (): MouthShape => {
    const t = performance.now(), dt = Math.min(0.25, last ? (t - last) / 1000 : 1 / 60);
    last = t;
    peak = Math.max(-40, peak - 6 * dt);
    let goal = SHUT;
    const a = analyser();
    if (a && a.context.state === 'running') {
      if (buf?.length !== a.frequencyBinCount) buf = new Float32Array(a.frequencyBinCount);
      a.getFloatFrequencyData(buf);
      const s = spectrum(buf, a.context.sampleRate);
      peak = Math.max(peak, s.level);
      goal = shapeOf(s, peak);
    } else {
      const level = fallback();
      if (level) goal = { open: clamp((level - 0.05) / 0.6) * 0.75, wide: 0, press: 0 };
    }
    // Small steps, so a slow frame never overshoots.
    for (let left = dt; left > 0; left -= 1 / 240) {
      const h = Math.min(left, 1 / 240);
      for (const k of ['open', 'wide', 'press'] as const) {
        const w = goal[k] < now[k] ? SPRINGS[k].close : SPRINGS[k].w;
        speed[k] += (w * w * (goal[k] - now[k]) - 2 * w * speed[k]) * h;
        now[k] += speed[k] * h;
      }
    }
    now.open = clamp(now.open); now.press = clamp(now.press); now.wide = clamp(now.wide, -1, 1);
    return { ...now };
  };
}
