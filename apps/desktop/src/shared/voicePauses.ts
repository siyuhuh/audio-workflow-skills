/**
 * Where a song has no singing, and where each lyric line ends.
 *
 * An LRC file gives only the moment each line begins, so a line used to last until the next one:
 * the line before an interlude swept on through the whole interlude (Siyu, 2026-12-12: "歌有很长间奏的
 * 时候 会让最后一句特别久"), and the Room's interlude skip and count-in never saw the gap. The voice
 * is the original less the backing track, sample by sample; measured against the backing, it sits
 * at a steady floor (what the backing's encoding leaves) wherever nobody sings and well above it
 * where someone does, in studio recordings and concerts alike.
 *
 * One rule in two places: here (Studio's Room) and `find_voice_pauses` / `line_ends` in
 * apps/tv/server/vocalflow_tv_server.py (the TV gets its line ends from the song server). Change both
 * together; `scripts/test-voice-pauses.mjs` and `test_voice.py` hold the same cases.
 */

/** Samples a second the two tracks are compared at (mono, 16-bit). */
export const VOICE_RATE = 8000;
/** One measurement every 50 ms. */
export const VOICE_FRAME_SEC = 0.05;
/** A measurement is the average (in dB) over this many frames either side, so a breath is not a pause. */
const SMOOTH_FRAMES = 5;
/** Voice shorter than this between two quiet stretches is a blip of the backing (a lead instrument), not singing. */
const BLIP_MAX_SEC = 0.3;
/** The floor is this share of the song's measurements from the bottom (the quietest tenth). */
const FLOOR_SHARE = 0.1;
/** Within this many dB of the floor there is no voice. */
export const PAUSE_ABOVE_FLOOR_DB = 5;
/** Below this, measured against the loudest moment of the original, the song itself is silent. */
const SILENT_BELOW_PEAK_DB = 50;
/** A stretch without voice counts as a pause from this length on. */
export const PAUSE_MIN_SEC = 2.5;

/** A line is cut at a pause only when at least this much of its time is left after the pause begins. */
export const LINE_LEFT_MIN_SEC = 4;
/** A line ends this long after its pause begins (the last note fades). */
export const LINE_TAIL_SEC = 0.3;
/** No line lasts longer than this (a lead instrument in an interlude can hide the pause). */
export const LINE_MAX_SEC = 12;
/** Without the two tracks, the last line lasts this long. */
export const LAST_LINE_SEC = 6;

export interface VoicePauses {
  /** Length of the original in seconds. */
  duration: number;
  /** Stretches without voice, [from, to] in seconds, in order. */
  pauses: Array<[number, number]>;
}

function decibels(power: number): number {
  return 10 * Math.log10(power + 1e-9);
}

/**
 * The pauses of a song, from its original and its backing track as mono 16-bit samples at the same
 * rate, both starting at the song's start.
 */
export function findVoicePauses(original: Int16Array, backing: Int16Array, rate = VOICE_RATE): VoicePauses {
  const step = Math.max(1, Math.round(rate * VOICE_FRAME_SEC));
  const count = Math.floor(Math.min(original.length, backing.length) / step);
  const voice = new Float64Array(count);
  const level = new Float64Array(count);
  for (let frame = 0; frame < count; frame += 1) {
    let difference = 0;
    let mix = 0;
    let music = 0;
    for (let index = frame * step; index < (frame + 1) * step; index += 1) {
      const a = original[index];
      const b = backing[index];
      difference += (a - b) * (a - b);
      mix += a * a;
      music += b * b;
    }
    voice[frame] = decibels(difference / step) - decibels(music / step);
    level[frame] = decibels(mix / step);
  }
  const duration = original.length / rate;
  if (count === 0) {
    return { duration, pauses: [] };
  }

  const sums = new Float64Array(count + 1);
  for (let frame = 0; frame < count; frame += 1) {
    sums[frame + 1] = sums[frame] + voice[frame];
  }
  const smoothed = new Float64Array(count);
  for (let frame = 0; frame < count; frame += 1) {
    const from = Math.max(0, frame - SMOOTH_FRAMES);
    const to = Math.min(count, frame + SMOOTH_FRAMES + 1);
    smoothed[frame] = (sums[to] - sums[from]) / (to - from);
  }
  let peak = -Infinity;
  for (const value of level) {
    peak = Math.max(peak, value);
  }
  const silent = (frame: number) => level[frame] < peak - SILENT_BELOW_PEAK_DB;
  const heard = Array.from(smoothed).filter((_, frame) => !silent(frame)).sort((a, b) => a - b);
  const floor = heard.length > 0 ? heard[Math.floor(heard.length * FLOOR_SHARE)] : 0;
  const quiet = Array.from({ length: count }, (_, frame) => silent(frame) || smoothed[frame] < floor + PAUSE_ABOVE_FLOOR_DB);
  const blipFrames = Math.ceil(BLIP_MAX_SEC / VOICE_FRAME_SEC);
  for (let frame = 0; frame < count; ) {
    if (quiet[frame]) {
      frame += 1;
      continue;
    }
    let after = frame;
    while (after < count && !quiet[after]) {
      after += 1;
    }
    if (frame > 0 && after < count && after - frame < blipFrames) {
      quiet.fill(true, frame, after);
    }
    frame = after;
  }

  const pauses: Array<[number, number]> = [];
  const minFrames = Math.ceil(PAUSE_MIN_SEC / VOICE_FRAME_SEC);
  let from = -1;
  for (let frame = 0; frame <= count; frame += 1) {
    if (frame < count && quiet[frame]) {
      if (from < 0) {
        from = frame;
      }
      continue;
    }
    if (from >= 0 && frame - from >= minFrames) {
      pauses.push([round2(from * VOICE_FRAME_SEC), round2(frame * VOICE_FRAME_SEC)]);
    }
    from = -1;
  }
  return { duration: round2(duration), pauses };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * When each line ends, from when each line begins (in order) and the song's pauses. A line ends at
 * the first pause after its singing has begun, when enough of its time is left after that pause;
 * otherwise where the next line begins. A line whose time holds no singing at all (a credit or a
 * stray line before the singing) lasts until the next line. No line lasts longer than `LINE_MAX_SEC`.
 */
export function lineEnds(starts: number[], voice: VoicePauses | null): number[] {
  return starts.map((start, index) => {
    const following = index + 1 < starts.length ? starts[index + 1] : null;
    if (!voice) {
      return following === null ? start + LAST_LINE_SEC : Math.min(following, start + LINE_MAX_SEC);
    }
    const next = following ?? Math.max(voice.duration, start + LAST_LINE_SEC);
    // A line timed inside a pause is sung from the end of that pause.
    const inside = voice.pauses.find(([from, to]) => from <= start && start < to);
    const sungFrom = inside ? inside[1] : start;
    if (sungFrom >= next - 1) {
      return Math.min(next, start + LINE_MAX_SEC);
    }
    const pause = voice.pauses.find(([from]) => from >= sungFrom + 0.5 && from <= next - LINE_LEFT_MIN_SEC);
    return Math.min(pause ? Math.max(start + 0.5, pause[0] + LINE_TAIL_SEC) : next, start + LINE_MAX_SEC);
  });
}
