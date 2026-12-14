type CapturableMedia = HTMLMediaElement & { captureStream?: () => MediaStream };

/**
 * Listens to what a media element plays without touching how it plays: a copy of its sound goes to
 * an analyser and nowhere else. Media from another origin gives a silent copy; the caller notices
 * and animates without it. Used by the Stage's shaders and its barcode tuner.
 */
export class SoundTap {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private element: HTMLMediaElement | null = null;
  private bytes: Uint8Array<ArrayBuffer> | null = null;
  private decibels: Float32Array<ArrayBuffer> | null = null;
  private failures = 0;

  constructor(
    private readonly fftSize = 2048,
    private readonly smoothing = 0.5
  ) {}

  /** The analyser for `element` while it plays, or null when there is nothing to hear. */
  private listen(element: HTMLMediaElement | null): AnalyserNode | null {
    if (element !== this.element) {
      this.close();
      this.element = element;
      this.failures = 0;
    }
    if (!element || element.paused || element.readyState < 2) return null;
    if (!this.analyser && this.failures < 3) this.open(element as CapturableMedia);
    return this.analyser;
  }

  /** Frequencies wide of each analyser bin. */
  get binHz(): number {
    return this.context && this.analyser ? this.context.sampleRate / this.analyser.fftSize : 0;
  }

  /** The analyser's levels as bytes (0–255 over its default 70 dB), or null. */
  readBytes(element: HTMLMediaElement | null): Uint8Array<ArrayBuffer> | null {
    const analyser = this.listen(element);
    if (!analyser) return null;
    this.bytes ??= new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(this.bytes);
    return this.bytes;
  }

  /** The analyser's levels in dB, or null. A full-scale tone reads about −13.6 dB (Blackman window). */
  readDecibels(element: HTMLMediaElement | null): Float32Array<ArrayBuffer> | null {
    const analyser = this.listen(element);
    if (!analyser) return null;
    this.decibels ??= new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(this.decibels);
    return this.decibels;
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
      analyser.fftSize = this.fftSize;
      analyser.smoothingTimeConstant = this.smoothing;
      context.createMediaStreamSource(stream).connect(analyser);
      void context.resume();
      this.context = context;
      this.analyser = analyser;
    } catch {
      this.failures += 1;
    }
  }

  close() {
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.analyser = null;
    this.bytes = null;
    this.decibels = null;
  }
}
