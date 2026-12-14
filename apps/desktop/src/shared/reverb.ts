/**
 * The Room's reverb: the impulse response the microphone is played through, live in the Room (a
 * ConvolverNode) and in a recording's mix (ffmpeg's `afir`). One room, made from noise rather than a
 * recording: a short gap (pre-delay), then a tail that dies away by 60 dB over `seconds` and gets
 * darker as it goes, as a real room's high notes fade first. The two channels are different noise,
 * so a mono voice comes out wide.
 *
 * No Web Audio and no Node here, so the renderer and the main process share it and it can be tested
 * on its own (`scripts/test-reverb.mjs`).
 */

export interface ReverbShape {
  /** Time for the tail to fall 60 dB. */
  seconds: number;
  /** Silence before the tail; keeps the voice clear of its own echo. */
  preDelay: number;
  /** How much darker the end of the tail is than its start (0 bright, 1 very dark). */
  damping: number;
}

/** A KTV room: a long, soft tail. */
export const KTV_ROOM: ReverbShape = { seconds: 2.2, preDelay: 0.022, damping: 0.75 };

/** The reverb leaves the voice's notes below this out; they make a room boom. */
export const REVERB_LOW_CUT_HZ = 180;
/**
 * The Room's high-pass is a BiquadFilterNode with its default Q, 1 dB, which is a Q of 10^(1/20) in
 * ffmpeg's terms. It matters: with ffmpeg's own default (0.707) a sung voice's reverb came out 3 dB
 * quieter than in the Room.
 */
export const REVERB_LOW_CUT_Q = 1.122;

/**
 * Reverb at full amount, as a gain on the convolver's output. The convolver scales its impulse to
 * equal power (`convolverScale`): a sung voice (a vocal stem, rendered offline through the Room's
 * graph in Electron) came out 8.4 dB under the dry voice at gain 1. At 2.5 the full amount is about
 * as loud as the voice at 100, and the default (0.2) sits 14 dB under that.
 */
export const REVERB_WET = 2.5;

/** Small deterministic noise, so the same room sounds the same every time. */
function noise(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

export function reverbImpulse(sampleRate: number, shape: ReverbShape = KTV_ROOM): [Float32Array, Float32Array] {
  const gap = Math.round(shape.preDelay * sampleRate);
  const tail = Math.round(shape.seconds * sampleRate);
  const channels: [Float32Array, Float32Array] = [new Float32Array(gap + tail), new Float32Array(gap + tail)];
  channels.forEach((channel, index) => {
    const next = noise(0x9e3779b9 + index * 0x85ebca6b);
    let low = 0;
    for (let i = 0; i < tail; i += 1) {
      const t = i / tail;
      // -60 dB at the end: e^(-6.9) ≈ 0.001.
      const envelope = Math.exp(-6.9 * t);
      // A one-pole low-pass that closes as the tail goes on.
      const keep = Math.min(0.97, shape.damping * t);
      low = low * keep + next() * (1 - keep);
      // The first few milliseconds fade in, so the reverb does not click.
      const onset = Math.min(1, i / (0.004 * sampleRate));
      channel[gap + i] = low * envelope * onset;
    }
  });
  return channels;
}

/**
 * The factor a ConvolverNode with `normalize` on (the default) applies to its impulse, from the Web
 * Audio specification ("calculateNormalizationScale"). The Room's levels were measured through it,
 * so a recording's mix, which convolves in ffmpeg, multiplies the impulse by it to sound the same.
 */
export function convolverScale(channels: Float32Array[], sampleRate: number): number {
  const GAIN_CALIBRATION = 0.00125;
  const GAIN_CALIBRATION_SAMPLE_RATE = 44100;
  const MIN_POWER = 0.000125;
  const length = channels[0]?.length ?? 0;
  let sum = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i += 1) sum += channel[i] * channel[i];
  }
  let power = Math.sqrt(sum / Math.max(1, channels.length * length));
  if (!Number.isFinite(power) || power < MIN_POWER) power = MIN_POWER;
  let scale = (1 / power) * GAIN_CALIBRATION * (GAIN_CALIBRATION_SAMPLE_RATE / sampleRate);
  if (channels.length === 4) scale *= 0.5;
  return scale;
}

/**
 * The room as a WAV file for ffmpeg: two channels of 32-bit float, already scaled as the Room's
 * convolver scales it, so `afir=gtype=none` followed by a gain of `REVERB_WET × amount` matches the
 * Room at the same amount.
 */
export function reverbImpulseWav(sampleRate: number, shape: ReverbShape = KTV_ROOM): Uint8Array {
  const channels = reverbImpulse(sampleRate, shape);
  const scale = convolverScale(channels, sampleRate);
  const frames = channels[0].length;
  const dataBytes = frames * channels.length * 4;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true); // IEEE float
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels.length * 4, true);
  view.setUint16(32, channels.length * 4, true);
  view.setUint16(34, 32, true);
  text(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (const channel of channels) {
      view.setFloat32(offset, channel[i] * scale, true);
      offset += 4;
    }
  }
  return bytes;
}
