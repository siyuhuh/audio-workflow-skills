/** Signalsmith Stretch (MIT): a pitch and time changer as an AudioWorklet node with its WASM inside. */
export interface StretchNode extends AudioWorkletNode {
  configure(config: { blockMs: number; intervalMs: number; splitComputation: boolean }): Promise<unknown>;
  /** Seconds between sound going in and coming out. */
  latency(): Promise<number>;
  schedule(change: { semitones?: number; active?: boolean }): Promise<unknown>;
  stop(): Promise<unknown>;
}
export default function SignalsmithStretch(context: AudioContext): Promise<StretchNode>;
