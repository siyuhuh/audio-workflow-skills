/**
 * How a recording is mixed: the take (the microphone as recorded, mono, 48 kHz), the song's music
 * track and the Room's reverb, as one ffmpeg filter. No Electron and no Node here, so
 * `scripts/test-recording-mix.mjs` can test it on its own.
 *
 * Levels. A take comes in at whatever level the microphone gave (a wired microphone on a sound card
 * was about 20 dB under the music), so before the sliders the take is lifted to sit with the music:
 * 1.00× means "as loud against the music as the voice in a song". The lift is measured (integrated
 * loudness, EBU R128, of the take and of the music file) and kept with the mix as `vocalLevelDb`.
 * The two are then added as they are (`amix` with `normalize=0`; by default it halves each input),
 * the sum is turned down so the mix is about as loud as the music file, and a limiter catches peaks.
 */

import { REVERB_LOW_CUT_HZ, REVERB_LOW_CUT_Q, REVERB_WET } from "../../shared/reverb.js";

/**
 * A take at 1.00× sits this far over the music in loudness, as the voice does in a song: in 12 songs
 * of the library, the voice (the original less the backing track) was a median 2.6 dB over the
 * backing.
 */
export const VOICE_OVER_MUSIC_DB = 2;
/** The most a take is turned down or raised to meet the music. */
export const LIFT_MIN_DB = -12;
export const LIFT_MAX_DB = 24;
/** Takes are 48 kHz, and the impulse is made at this rate; the music is resampled to it. */
export const MIX_SAMPLE_RATE = 48000;
/** Peaks stop at -1 dBFS: AAC and MP3 overshoot the samples they were given a little. */
const PEAK_LIMIT = 0.891;
/**
 * The take is measured as the mono file it is, and played in both channels, where EBU R128 counts it
 * twice: 3 dB louder.
 */
const BOTH_CHANNELS_DB = 10 * Math.log10(2);
/** Below this a measurement is silence (EBU R128's absolute gate is -70 LUFS). */
const SILENT_LUFS = -69;

export interface RecordingMixLevels {
  /** 0..2, on top of the lift: 1 is the take as loud against the music as a song's voice. */
  vocalGain: number;
  /** 0..2 on the music file as it is. */
  musicGain: number;
  /** 0..1, the Room's reverb amount. */
  reverb: number;
  /** Positive advances a late vocal, negative delays an early one. */
  vocalOffsetMs: number;
  /** The measured lift of the take, `vocalLiftDb`. */
  liftDb: number;
}

const clamp = (value: number, low: number, high: number): number =>
  Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : low;

/** The integrated loudness in ffmpeg's `ebur128` summary, or null for silence or no summary. */
export function loudnessFromEbur128(output: string): number | null {
  const found = [...output.matchAll(/^\s*I:\s+(-?[\d.]+|-inf)\s+LUFS/gm)];
  const value = Number(found.at(-1)?.[1]);
  return Number.isFinite(value) && value > SILENT_LUFS ? value : null;
}

/**
 * How much the (mono) take is raised or lowered to meet the music; 0 when either was not measured.
 */
export function vocalLiftDb(takeLufs: number | null, musicLufs: number | null): number {
  if (takeLufs === null || musicLufs === null) {
    return 0;
  }
  const lift = musicLufs + VOICE_OVER_MUSIC_DB - (takeLufs + BOTH_CHANNELS_DB);
  return Math.round(clamp(lift, LIFT_MIN_DB, LIFT_MAX_DB) * 10) / 10;
}

/**
 * The gain on the sum: the music and the voice add up (at 1.00× each, about 4 dB over the music
 * alone), so the sum is brought back to about the music file's loudness. A mix of music alone is not
 * raised.
 */
export function mixMasterGain(vocalGain: number, musicGain: number): number {
  const voice = vocalGain * 10 ** (VOICE_OVER_MUSIC_DB / 20);
  return 1 / Math.sqrt(Math.max(1, musicGain * musicGain + voice * voice));
}

function alignment(vocalOffsetMs: number): string {
  if (vocalOffsetMs > 0) {
    return `atrim=start=${(vocalOffsetMs / 1000).toFixed(3)},asetpts=PTS-STARTPTS`;
  }
  if (vocalOffsetMs < 0) {
    return `adelay=delays=${Math.abs(vocalOffsetMs)}:all=1`;
  }
  return "anull";
}

/**
 * The `-filter_complex` for inputs 0 (music), 1 (take) and, when the reverb is on, 2 (the impulse,
 * `reverbImpulseWav` at `MIX_SAMPLE_RATE`). The reverb is that of the Room at the same amount: the
 * same high-pass before it and the same gain after it; here it follows the voice's level, because a
 * recording always has the voice in it.
 */
export function recordingMixFilter(levels: RecordingMixLevels): { filter: string; usesImpulse: boolean } {
  const vocalGain = clamp(levels.vocalGain, 0, 2);
  const musicGain = clamp(levels.musicGain, 0, 2);
  const reverb = clamp(levels.reverb, 0, 1);
  const lift = clamp(levels.liftDb, LIFT_MIN_DB, LIFT_MAX_DB);
  const voice = vocalGain * 10 ** (lift / 20);
  const master = mixMasterGain(vocalGain, musicGain);
  const usesImpulse = reverb > 0 && vocalGain > 0;
  const take = `aresample=${MIX_SAMPLE_RATE},${alignment(levels.vocalOffsetMs)},volume=${voice.toFixed(4)},pan=stereo|c0=c0|c1=c0`;
  const parts = [`[0:a]aresample=${MIX_SAMPLE_RATE},aformat=channel_layouts=stereo,volume=${musicGain.toFixed(4)}[music]`];
  if (usesImpulse) {
    parts.push(
      `[1:a]${take},asplit=2[voice][send]`,
      `[send]highpass=f=${REVERB_LOW_CUT_HZ}:t=q:w=${REVERB_LOW_CUT_Q}[low]`,
      `[low][2:a]afir=gtype=none:irfmt=input,volume=${(reverb * REVERB_WET).toFixed(4)}[wet]`,
      `[music][voice][wet]amix=inputs=3:duration=longest:dropout_transition=0:normalize=0,volume=${master.toFixed(4)},alimiter=limit=${PEAK_LIMIT}:level=0[mix]`
    );
  } else {
    parts.push(
      `[1:a]${take}[voice]`,
      `[music][voice]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,volume=${master.toFixed(4)},alimiter=limit=${PEAK_LIMIT}:level=0[mix]`
    );
  }
  return { filter: parts.join(";"), usesImpulse };
}
