import { type RefObject, useEffect, useRef } from "react";
import commonSource from "./stage/common.glsl?raw";
import contourSource from "./stage/contour.glsl?raw";
import flowSource from "./stage/flow.glsl?raw";
import ringsSource from "./stage/rings.glsl?raw";

// The Stage's moving backgrounds: one fragment shader over the whole canvas, played by the music.
// The .glsl files are copies of apps/tv/android/app/src/main/assets/stage, so the television and
// Studio show the same pictures; change both together.

export type StageShader = "contour" | "rings" | "flow";

const sources: Record<StageShader, string> = {
  contour: contourSource,
  rings: ringsSource,
  flow: flowSource
};

const BANDS = 16;
const LOW_HZ = 45;
const HIGH_HZ = 13_000;
const MAX_WIDTH = 1280;
// How long the tap may stay silent during playback before the picture moves on its own.
const SILENT_FRAMES = 90;

interface StageShaderCanvasProps {
  shader: StageShader;
  mediaRef: RefObject<HTMLMediaElement | null>;
  isPlaying: boolean;
  /** How far the song has got, 0 to 1. */
  progress: number;
}

type CapturableMedia = HTMLMediaElement & { captureStream?: () => MediaStream };

/**
 * Listens to what a media element plays without touching how it plays: a copy of its sound goes to
 * an analyser and nowhere else. Media from another origin gives a silent copy; the caller notices
 * and animates without it.
 */
class SoundTap {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private element: HTMLMediaElement | null = null;
  private bins: Uint8Array<ArrayBuffer> | null = null;
  private failures = 0;

  /** Writes the level of each band, 0 to 1, into `out`. False when there is nothing to hear. */
  read(element: HTMLMediaElement | null, out: Float32Array): boolean {
    if (element !== this.element) {
      this.close();
      this.element = element;
      this.failures = 0;
    }
    if (!element || element.paused || element.readyState < 2) return false;
    if (!this.analyser && this.failures < 3) this.open(element as CapturableMedia);
    const analyser = this.analyser;
    const bins = this.bins;
    if (!analyser || !bins || !this.context) return false;
    analyser.getByteFrequencyData(bins);
    const perBin = this.context.sampleRate / analyser.fftSize;
    let any = false;
    for (let band = 0; band < BANDS; band += 1) {
      const from = LOW_HZ * (HIGH_HZ / LOW_HZ) ** (band / BANDS);
      const to = LOW_HZ * (HIGH_HZ / LOW_HZ) ** ((band + 1) / BANDS);
      const first = Math.max(1, Math.floor(from / perBin));
      const last = Math.min(bins.length - 1, Math.max(first, Math.ceil(to / perBin)));
      let peak = 0;
      for (let bin = first; bin <= last; bin += 1) peak = Math.max(peak, bins[bin]);
      // Music carries less the higher it goes; without the lift the treble bands sleep.
      const lifted = peak / 255 + 0.012 * band;
      out[band] = peak > 0 ? Math.min(1, Math.max(0, (lifted - 0.32) / 0.68)) : 0;
      if (peak > 0) any = true;
    }
    return any;
  }

  private open(element: CapturableMedia) {
    try {
      const stream = element.captureStream?.();
      if (!stream || stream.getAudioTracks().length === 0) {
        this.failures += 1;
        return;
      }
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.5;
      context.createMediaStreamSource(stream).connect(analyser);
      void context.resume();
      this.context = context;
      this.analyser = analyser;
      this.bins = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      this.failures += 1;
    }
  }

  close() {
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.analyser = null;
    this.bins = null;
  }
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn("Stage shader:", gl.getShaderInfoLog(shader));
  return null;
}

export function StageShaderCanvas({ shader, mediaRef, isPlaying, progress }: StageShaderCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playingRef = useRef(isPlaying);
  const progressRef = useRef(progress);
  playingRef.current = isPlaying;
  progressRef.current = progress;

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!canvas || !gl) return undefined;
    const vertex = compile(gl, gl.VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }");
    const fragment = compile(gl, gl.FRAGMENT_SHADER, commonSource + sources[shader]);
    const program = gl.createProgram();
    if (!vertex || !fragment || !program) return undefined;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "a");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
    gl.useProgram(program);
    // One triangle that covers the canvas.
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const places = {
      res: uniform("u_res"),
      time: uniform("u_time"),
      bands: uniform("u_bands[0]"),
      bass: uniform("u_bass"),
      level: uniform("u_level"),
      progress: uniform("u_progress")
    };

    const tap = new SoundTap();
    const heard = new Float32Array(BANDS);
    const shown = new Float32Array(BANDS);
    let level = 0;
    let clock = 40;
    let silent = 0;
    let last = performance.now();
    let frame = 0;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const seconds = Math.min(0.2, Math.max(0.001, (now - last) / 1000));
      last = now;
      const scale = Math.min(window.devicePixelRatio || 1, MAX_WIDTH / Math.max(1, canvas.clientWidth));
      const width = Math.max(2, Math.round(canvas.clientWidth * scale));
      const height = Math.max(2, Math.round(canvas.clientHeight * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }

      const playing = playingRef.current;
      const real = playing && tap.read(mediaRef.current, heard);
      silent = real || !playing ? 0 : silent + 1;
      if (!real) {
        if (playing && silent > SILENT_FRAMES) {
          // The sound cannot be heard from here, so the bands sway on their own.
          const t = now / 1000;
          for (let band = 0; band < BANDS; band += 1) {
            const wave = Math.sin(t * (1.3 + band * 0.21) + band * 0.63) * 0.5 + Math.cos(t * 0.71 + band) * 0.5;
            heard[band] = Math.max(0, 0.5 - band * 0.018 + wave * 0.3);
          }
        } else {
          heard.fill(0);
        }
      }
      // Rise fast, fall slowly, at the same pace whatever the frame rate.
      const frames = seconds * 60;
      const rise = 1 - Math.exp(-0.9 * frames);
      const fall = 1 - Math.exp(-0.14 * frames);
      let sum = 0;
      for (let band = 0; band < BANDS; band += 1) {
        shown[band] += (heard[band] - shown[band]) * (heard[band] > shown[band] ? rise : fall);
        sum += shown[band];
      }
      level += (sum / BANDS - level) * (1 - Math.exp(-0.3 * frames));
      // Louder music moves everything faster.
      clock = (clock + seconds * (0.5 + 2.2 * level)) % 3600;

      gl.uniform2f(places.res, width, height);
      gl.uniform1f(places.time, clock);
      gl.uniform1fv(places.bands, shown);
      gl.uniform1f(places.bass, Math.max(shown[1], shown[2], shown[3]));
      gl.uniform1f(places.level, level);
      gl.uniform1f(places.progress, Math.min(1, Math.max(0, progressRef.current)));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      tap.close();
      // The context is left alive: the canvas may be handed straight to the next effect run.
      gl.deleteProgram(program);
    };
  }, [shader, mediaRef]);

  return <canvas ref={canvasRef} className="roomStageShader" aria-hidden="true" />;
}
