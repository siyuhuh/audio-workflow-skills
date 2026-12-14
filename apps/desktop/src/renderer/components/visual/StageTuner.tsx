import { type RefObject, useEffect, useRef } from "react";
import { SoundTap } from "../../lib/soundTap";

// The Stage's barcode tuner, played by the music: the TV's StageView and Spectrum
// (apps/tv/android/.../StageView.kt, Spectrum.kt) drawn the same way, so the two stages look alike;
// change both together. Each tick is a band of the sound, bass in the middle and treble towards the
// edges; the red needle is the place in the song, sung so far bright, still to come dim. While the
// next song is still being made, a pulse runs along the ticks.

const BANDS = 48;
const LOW_HZ = 45;
const HIGH_HZ = 13_000;
/** Lift per octave above 1 kHz: music carries less the higher it goes. */
const TILT_DB = 3.5;
const FLOOR_DB = 62;
const RANGE_DB = 50;
/** The analyser reads a full-scale tone about this far under 0 dB; the TV's transform reads 0. */
const ANALYSER_FULL_SCALE_DB = -13.56;

const FIELD_LEFT = 0.14;
const FIELD_MIDDLE = 0.4;
const FIELD_REACH = 0.115;
const NEEDLE_OVER = 0.035;
const PULSE_MS = 1900;
// How long the tap may stay silent during playback before the ticks move on their own.
const SILENT_FRAMES = 90;

interface StageTunerProps {
  mediaRef: RefObject<HTMLMediaElement | null>;
  isPlaying: boolean;
  /** How far the song has got, 0 to 1. */
  progress: number;
  /** The next song is still on the way. */
  searching?: boolean;
}

/** Each band's edges, in Hz, and its lift in dB. */
const bandHz = Array.from({ length: BANDS + 1 }, (_, band) => LOW_HZ * (HIGH_HZ / LOW_HZ) ** (band / BANDS));
const bandLift = Array.from({ length: BANDS }, (_, band) => {
  const middle = (bandHz[band] + bandHz[band + 1]) / 2;
  return Math.min(14, Math.max(-6, TILT_DB * Math.log2(middle / 1000)));
});

/** The level of each band, 0 to 1, as the TV's Spectrum works it out. False when silent. */
function readBands(tap: SoundTap, element: HTMLMediaElement | null, out: Float32Array): boolean {
  const decibels = tap.readDecibels(element);
  const perBin = tap.binHz;
  if (!decibels || !perBin) return false;
  const magnitude = (place: number) => {
    const bin = Math.min(decibels.length - 2, Math.max(0, Math.floor(place)));
    const part = Math.min(1, Math.max(0, place - bin));
    const a = 10 ** (decibels[bin] / 20);
    const b = 10 ** (decibels[bin + 1] / 20);
    return a * (1 - part) + b * part;
  };
  let any = false;
  for (let band = 0; band < BANDS; band += 1) {
    const low = bandHz[band] / perBin;
    const high = bandHz[band + 1] / perBin;
    let peak = Math.max(magnitude(low), magnitude((low + high) / 2), magnitude(high));
    for (let bin = Math.floor(low) + 1; bin < high && bin < decibels.length; bin += 1) {
      peak = Math.max(peak, 10 ** (decibels[bin] / 20));
    }
    const db = 20 * Math.log10(peak + 1e-9) - ANALYSER_FULL_SCALE_DB + bandLift[band];
    out[band] = Math.min(1, Math.max(0, (db + FLOOR_DB) / RANGE_DB));
    if (out[band] > 0) any = true;
  }
  return any;
}

/** Eases in and out, so the pulse slows at both ends of its run. */
function glide(t: number): number {
  return t * t * (3 - 2 * t);
}

export function StageTuner({ mediaRef, isPlaying, progress, searching = false }: StageTunerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const state = useRef({ isPlaying, progress, searching });
  state.current = { isPlaying, progress, searching };

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return undefined;
    const style = getComputedStyle(canvas);
    const panel = style.getPropertyValue("--room-panel").trim() || "#a9b5a0";
    const needle = style.getPropertyValue("--room-needle").trim() || "#e5484d";
    const bright = "#f2f4ee";

    const tap = new SoundTap(2048, 0);
    const heard = new Float32Array(BANDS);
    const shown = new Float32Array(BANDS);
    let silent = 0;
    let last = performance.now();
    let drawn = "";
    let frame = 0;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const { isPlaying: playing, progress: place, searching: waiting } = state.current;
      const frames = Math.min(100, Math.max(1, now - last)) / 16.7;
      last = now;

      const real = playing && readBands(tap, mediaRef.current, heard);
      silent = real || !playing ? 0 : silent + 1;
      if (!real) {
        if (playing && silent > SILENT_FRAMES) {
          // The sound cannot be heard from here, so the ticks sway on their own.
          const t = now / 1000;
          for (let band = 0; band < BANDS; band += 1) {
            const wave = Math.sin(t * (1.3 + band * 0.07) + band * 0.41) * 0.5 + Math.cos(t * 0.71 + band * 0.3) * 0.5;
            heard[band] = Math.max(0, 0.42 - band * 0.006 + wave * 0.24);
          }
        } else {
          heard.fill(0);
        }
      }
      // Rise fast, fall slowly, at the same pace whatever the frame rate.
      const rise = 1 - Math.exp(-0.9 * frames);
      const fall = 1 - Math.exp(-0.16 * frames);
      let moving = waiting;
      for (let band = 0; band < BANDS; band += 1) {
        const step = (heard[band] - shown[band]) * (heard[band] > shown[band] ? rise : fall);
        shown[band] += step;
        if (Math.abs(step) > 0.0005) moving = true;
      }

      const scale = window.devicePixelRatio || 1;
      const width = Math.max(2, Math.round(canvas.clientWidth * scale));
      const height = Math.max(2, Math.round(canvas.clientHeight * scale));
      const fraction = Math.min(1, Math.max(0, place));
      const signature = `${width}x${height}:${fraction.toFixed(4)}`;
      // Nothing moves and nothing changed: leave the picture as it is.
      if (!moving && signature === drawn) return;
      drawn = signature;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      const w = width;
      const h = height;
      context.clearRect(0, 0, w, h);
      const left = w * FIELD_LEFT;
      const fieldWidth = w * (1 - 2 * FIELD_LEFT);
      const middle = h * FIELD_MIDDLE;
      const count = BANDS * 2;
      const step = fieldWidth / count;
      const tick = Math.max(step * 0.3, 1);
      const needleX = left + fieldWidth * fraction;
      const pulseX = waiting ? left + fieldWidth * glide((now % PULSE_MS) / PULSE_MS) : Number.NaN;
      const pulseWidth = fieldWidth * 0.055;

      context.globalAlpha = 0.2;
      context.fillStyle = bright;
      context.fillRect(left, middle - scale / 2, fieldWidth, scale);
      for (let i = 0; i < count; i += 1) {
        const band = i < BANDS ? BANDS - 1 - i : i - BANDS;
        const x = left + i * step + (step - tick) / 2;
        const level = shown[band];
        const rest = h * ((i - BANDS) % 5 === 0 ? 0.024 : 0.012);
        let reach = rest + h * FIELD_REACH * level;
        // Sung so far bright, still to come dim, as on the strip along the bottom.
        const sung = x < needleX;
        let alpha = (sung ? 0.6 : 0.3) + 0.4 * level;
        context.fillStyle = panel;
        if (waiting) {
          const near = (x - pulseX) / pulseWidth;
          const lift = Math.exp(-near * near);
          reach += h * 0.06 * lift;
          alpha = Math.max(alpha, lift);
          if (lift > 0.5) context.fillStyle = bright;
        }
        context.globalAlpha = Math.min(1, alpha);
        context.fillRect(x, middle - reach, tick, reach * 2);
      }
      const needleReach = h * (FIELD_REACH + NEEDLE_OVER);
      context.globalAlpha = 1;
      context.fillStyle = needle;
      context.fillRect(needleX - tick / 2, middle - needleReach, tick, needleReach * 2);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      tap.close();
    };
  }, [mediaRef]);

  return <canvas ref={canvasRef} className="roomStageTuner" aria-hidden="true" />;
}
