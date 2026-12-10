// Puck's mouth (ui/lib/mouth.ts) on made-up sounds, through a spectrum made as Web Audio's analyser makes it
// (Blackman window, dB per bin): each sound must give the lip shape it is known for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spectrum, shapeOf } from '../ui/lib/mouth.ts';

const rate = 48000, N = 1024;
function db(x: Float64Array) {
  const out = new Float32Array(N / 2);
  for (let k = 0; k < N / 2; k++) {
    let re = 0, im = 0;
    for (let n = 0; n < N; n++) {
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / N) + 0.08 * Math.cos((4 * Math.PI * n) / N);
      re += x[n] * w * Math.cos((2 * Math.PI * k * n) / N); im -= x[n] * w * Math.sin((2 * Math.PI * k * n) / N);
    }
    out[k] = 20 * Math.log10(Math.hypot(re, im) / N + 1e-12);
  }
  return out;
}
const tones = (parts: [number, number][]) => { const x = new Float64Array(N); for (const [f, a] of parts) for (let n = 0; n < N; n++) x[n] += a * Math.sin((2 * Math.PI * f * n) / rate + f); return x; };
/** A voice at 120 Hz whose harmonics peak at two formants. */
const vowel = (f1: number, f2: number, amp = 0.3) => tones(Array.from({ length: 49 }, (_, i) => (i + 1) * 120).map(f => [f, (amp / 4) * (Math.exp(-(((f - f1) / 120) ** 2)) + 0.6 * Math.exp(-(((f - f2) / 180) ** 2)) + 0.05)] as [number, number]));
const hiss = () => tones(Array.from({ length: 135 }, (_, i) => [4000 + i * 37, 0.2 / 30] as [number, number]));
const PEAK = spectrum(db(vowel(800, 1200)), rate).level;
const at = (x: Float64Array) => shapeOf(spectrum(db(x), rate), PEAK);

test('vowels open, spread and round the mouth as they sound', () => {
  const ah = at(vowel(800, 1200)), ee = at(vowel(300, 2300)), oo = at(vowel(320, 850));
  assert.ok(ah.open > 0.6, `ah opens wide: ${ah.open}`);
  assert.ok(ee.open < ah.open * 0.75 && ee.wide > 0.4, `ee opens less and spreads: ${JSON.stringify(ee)}`);
  assert.ok(oo.wide < -0.3 && oo.open < ah.open, `oo rounds: ${JSON.stringify(oo)}`);
});

test('hiss is a narrow slit, a hum presses the lips, silence shuts them', () => {
  const s = at(hiss()), m = at(tones([[120, 0.3], [240, 0.08]]));
  assert.ok(s.open < 0.2 && s.wide > 0.2, `s: ${JSON.stringify(s)}`);
  assert.ok(m.press > 0.5 && m.open < 0.15, `m: ${JSON.stringify(m)}`);
  assert.deepEqual(at(vowel(800, 1200, 0.003)), { open: 0, wide: 0, press: 0 });
  const soft = at(vowel(800, 1200, 0.06));
  assert.ok(soft.open > 0 && soft.open < at(vowel(800, 1200)).open * 0.7, `softer opens less: ${soft.open}`);
});
