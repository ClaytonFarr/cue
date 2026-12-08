/**
 * Whisper-style log-mel features for Smart Turn v3, ported from Pipecat 1.17's
 * `pipecat/audio/turn/smart_turn/_whisper_features.py` (BSD-2, with Apache-2.0 portions from
 * Hugging Face Transformers). Input: 16 kHz mono; output: 80 x 800 float32, row-major.
 */
const N_FFT = 400, HOP = 160, N_MELS = 80, SR = 16000, SAMPLES = SR * 8, FRAMES = 800;
const BINS = N_FFT / 2 + 1;

const hzToMel = (f: number) => f >= 1000 ? 15 + Math.log(f / 1000) * (27 / Math.log(6.4)) : 3 * f / 200;
const melToHz = (m: number) => m >= 15 ? 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)) : 200 * m / 3;

let tables: { window: Float64Array; cos: Float64Array; sin: Float64Array; filters: Float64Array } | null = null;
function setup() {
  if (tables) return tables;
  const window = new Float64Array(N_FFT);
  // Periodic Hann, as torch.hann_window / np.hanning(n + 1)[:-1].
  for (let i = 0; i < N_FFT; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N_FFT);
  const cos = new Float64Array(BINS * N_FFT), sin = new Float64Array(BINS * N_FFT);
  for (let k = 0; k < BINS; k++) for (let n = 0; n < N_FFT; n++) {
    const a = (2 * Math.PI * ((k * n) % N_FFT)) / N_FFT;
    cos[k * N_FFT + n] = Math.cos(a); sin[k * N_FFT + n] = Math.sin(a);
  }
  // Slaney-normalized triangular filters, (BINS x N_MELS).
  const lo = hzToMel(0), hi = hzToMel(SR / 2);
  const freqs = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (N_MELS + 1)));
  const filters = new Float64Array(BINS * N_MELS);
  for (let b = 0; b < BINS; b++) {
    const f = (b * (SR / 2)) / (BINS - 1);
    for (let m = 0; m < N_MELS; m++) {
      const down = (f - freqs[m]) / (freqs[m + 1] - freqs[m]);
      const up = (freqs[m + 2] - f) / (freqs[m + 2] - freqs[m + 1]);
      filters[b * N_MELS + m] = Math.max(0, Math.min(down, up)) * (2 / (freqs[m + 2] - freqs[m]));
    }
  }
  return (tables = { window, cos, sin, filters });
}

/** Pads at the start or keeps the last 8 s, as Pipecat's analyzer does before computing features. */
export function lastEightSeconds(audio: Float32Array) {
  if (audio.length >= SAMPLES) return audio.subarray(audio.length - SAMPLES);
  const out = new Float32Array(SAMPLES);
  out.set(audio, SAMPLES - audio.length);
  return out;
}

export function whisperFeatures(audio: Float32Array): Float32Array {
  const { window, cos, sin, filters } = setup();
  const x = new Float32Array(SAMPLES);
  x.set(audio.subarray(0, SAMPLES));
  // Zero-mean unit-variance in float32, before the spectrogram.
  let mean = 0;
  for (let i = 0; i < SAMPLES; i++) mean += x[i];
  mean = Math.fround(mean / SAMPLES);
  let variance = 0;
  for (let i = 0; i < SAMPLES; i++) { const d = x[i] - mean; variance += d * d; }
  const scale = Math.fround(Math.sqrt(Math.fround(variance / SAMPLES) + 1e-7));
  for (let i = 0; i < SAMPLES; i++) x[i] = Math.fround((x[i] - mean) / scale);
  // Reflect padding by N_FFT / 2 on both sides.
  const pad = N_FFT / 2, padded = new Float64Array(SAMPLES + 2 * pad);
  for (let i = 0; i < padded.length; i++) {
    let j = i - pad;
    if (j < 0) j = -j; else if (j >= SAMPLES) j = 2 * (SAMPLES - 1) - j;
    padded[i] = x[j];
  }
  const out = new Float32Array(N_MELS * FRAMES);
  const frame = new Float64Array(N_FFT), power = new Float64Array(BINS);
  let max = -Infinity;
  for (let t = 0; t < FRAMES; t++) { // the reference drops the 801st frame
    const start = t * HOP;
    for (let n = 0; n < N_FFT; n++) frame[n] = padded[start + n] * window[n];
    for (let k = 0; k < BINS; k++) {
      let re = 0, im = 0;
      const row = k * N_FFT;
      for (let n = 0; n < N_FFT; n++) { re += frame[n] * cos[row + n]; im -= frame[n] * sin[row + n]; }
      power[k] = re * re + im * im;
    }
    for (let m = 0; m < N_MELS; m++) {
      let sum = 0;
      for (let k = 0; k < BINS; k++) sum += filters[k * N_MELS + m] * power[k];
      const v = Math.log10(Math.max(1e-10, sum));
      out[m * FRAMES + t] = v;
      if (v > max) max = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], max - 8) + 4) / 4;
  return out;
}
