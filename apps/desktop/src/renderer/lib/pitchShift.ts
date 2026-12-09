import type { StretchNode } from "../vendor/signalsmith-stretch.mjs";

/**
 * Key change for the Room: the song's media element plays through Signalsmith Stretch, which
 * moves the pitch and leaves the tempo, so lyrics and video stay where they are.
 *
 * Nothing is built until a key other than the original is first asked for; until then the element
 * plays as it always did. Once an element is routed here it stays routed (the browser allows that
 * once per element), and the original key goes through a plain delay as long as the shifter's own,
 * so changing key never makes the song jump.
 */

export const KEY_RANGE = 6;

const CONFIG = { blockMs: 160, intervalMs: 40, splitComputation: true };
const FADE_SEC = 0.015;

interface Chain {
  context: AudioContext;
  input: GainNode;
  dry: GainNode;
  wet: GainNode;
  stretch: StretchNode;
  latency: number;
  shifting: boolean;
  idle: number | undefined;
}

let chain: Promise<Chain> | null = null;
let routed: MediaElementAudioSourceNode | null = null;
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
let queue: Promise<unknown> = Promise.resolve();

async function build(): Promise<Chain> {
  const { default: SignalsmithStretch } = await import("../vendor/signalsmith-stretch.mjs");
  const context = new AudioContext({ latencyHint: "playback" });
  const stretch = await SignalsmithStretch(context);
  await stretch.configure(CONFIG);
  const latency = await stretch.latency();
  const input = context.createGain();
  const delay = context.createDelay(1);
  const dry = context.createGain();
  const wet = context.createGain();
  delay.delayTime.value = latency;
  wet.gain.value = 0;
  input.connect(delay).connect(dry).connect(context.destination);
  input.connect(stretch).connect(wet).connect(context.destination);
  return { context, input, dry, wet, stretch, latency, shifting: false, idle: undefined };
}

/**
 * Whether a page may hand this media address to Web Audio: the app's own media scheme answers
 * cross-origin reads, and so does the local API for the dev renderer. An element that asks for
 * such a read from a server that does not allow it would not play at all, so ask only when sure.
 */
export function mediaIsReadable(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("vocalflow-media:")) return true;
  try {
    const origin = new URL(url, window.location.href).origin;
    return origin === window.location.origin || window.location.origin === "http://127.0.0.1:5174";
  } catch {
    return false;
  }
}

async function apply(element: HTMLMediaElement, semitones: number): Promise<void> {
  if (semitones === 0 && !sources.has(element)) return;
  chain ??= build();
  let built: Chain;
  try {
    built = await chain;
  } catch (error) {
    chain = null;
    throw error;
  }
  const { context, input, dry, wet, stretch, latency } = built;
  let source = sources.get(element);
  if (!source) {
    source = context.createMediaElementSource(element);
    sources.set(element, source);
  }
  if (routed !== source) {
    routed?.disconnect();
    source.connect(input);
    routed = source;
  }
  if (context.state !== "running") await context.resume();

  window.clearTimeout(built.idle);
  if (semitones !== 0) {
    // A shifter that has been resting still holds the sound it last worked on.
    if (!built.shifting) await stretch.configure(CONFIG);
    await stretch.schedule({ semitones, active: true });
    built.shifting = true;
  } else if (built.shifting) {
    // Let the fade back to the plain path finish before the shifter rests.
    built.idle = window.setTimeout(() => {
      void stretch.stop();
      built.shifting = false;
    }, (latency + 0.12) * 1000);
  }
  const when = context.currentTime + (semitones === 0 ? 0 : latency);
  for (const [node, level] of [[dry, semitones === 0 ? 1 : 0], [wet, semitones === 0 ? 0 : 1]] as const) {
    node.gain.cancelScheduledValues(context.currentTime);
    node.gain.setTargetAtTime(level, when, FADE_SEC);
  }
}

/** Plays [element] [semitones] above its recorded key. Calls are applied one after another. */
export function setPitch(element: HTMLMediaElement, semitones: number): Promise<void> {
  const next = queue.then(() => apply(element, semitones));
  queue = next.catch(() => undefined);
  return next;
}
