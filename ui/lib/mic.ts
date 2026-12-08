/**
 * Microphone audio as 16 kHz mono frames of 512 samples (32 ms), for local models. The browser resamples the
 * device into a 16 kHz AudioContext; an AudioWorklet batches its 128-sample quanta.
 */
const WORKLET = `registerProcessor('frames', class extends AudioWorkletProcessor {
  buf = new Float32Array(512); n = 0;
  process(inputs) {
    const ch = inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === 512) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(512); this.n = 0; }
    }
    return true;
  }
});`;

export type Mic = { stop(): void; track: MediaStreamTrack; enabled: boolean };

/** Loudness of a frame, in dBFS (RMS). Silence is -100. */
export function dbfs(frame: Float32Array) {
  let sum = 0;
  for (const v of frame) sum += v * v;
  return sum ? Math.max(-100, 10 * Math.log10(sum / frame.length)) : -100;
}

export async function openMic(onframe: (frame: Float32Array) => void,
  options: { deviceId?: string; echoCancellation: boolean }): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: options.echoCancellation, noiseSuppression: options.echoCancellation, autoGainControl: true,
    channelCount: 1, ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
  } });
  let context: AudioContext | null = null;
  try {
    context = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const node = new AudioWorkletNode(context, 'frames', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
    const mic: Mic = { track: stream.getAudioTracks()[0], enabled: true, stop() {} };
    node.port.onmessage = ({ data }) => { if (mic.enabled) onframe(data as Float32Array); };
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
    const ctx = context;
    mic.stop = () => {
      node.port.onmessage = null;
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
    };
    return mic;
  } catch (error) {
    stream.getTracks().forEach((t) => t.stop());
    void context?.close().catch(() => {});
    throw error;
  }
}
