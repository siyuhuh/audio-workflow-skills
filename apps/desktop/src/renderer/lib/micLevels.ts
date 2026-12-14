/**
 * The Room's levels, the song (backing), the microphone monitor and its reverb, kept for each microphone.
 * A wireless clip-on such as a DJI Mic sends a quiet, processed voice and wants the song loud and
 * the monitor low; a wired microphone into an interface is far louder and sits at about half and
 * half. So the levels follow the microphone in use: plugging one in brings back what was last set
 * for it, and a microphone never used here starts from the levels its kind needs.
 */

export interface MicLevels {
  /** The song's volume, 0–1. */
  backing: number;
  /** The microphone monitor's gain, 0–1.5. */
  monitor: number;
  /** How much reverb the monitor adds, 0–1. */
  reverb: number;
}

/** Reverb a microphone starts with: a KTV room is never dry. */
export const DEFAULT_REVERB = 0.2;

interface AudioInput {
  deviceId: string;
  label: string;
}

const STORAGE_KEY = "vocalflow:mic-levels";
const LIMIT = 24;
// Names of wireless clip-on systems. Their receivers are what the computer sees.
const WIRELESS = /\bdji\b|wireless|无线|hollyland|\blark\b|saramonic|\bmoma\b|\bmic mini\b/i;

/** Levels for a microphone used for the first time. */
export function defaultMicLevels(name: string): MicLevels {
  // The Room's first levels were set with a DJI Mic; a wired microphone sits at half and half.
  return WIRELESS.test(name)
    ? { backing: 1, monitor: 0.35, reverb: DEFAULT_REVERB }
    : { backing: 0.5, monitor: 0.5, reverb: DEFAULT_REVERB };
}

/**
 * The name of the microphone in use: the chosen one, or the system's default input (which the
 * browser lists as "Default - <name>"). Empty while the inputs are not known yet.
 */
export function activeMicName(devices: AudioInput[], selectedDeviceId: string): string {
  const chosen = selectedDeviceId ? devices.find((device) => device.deviceId === selectedDeviceId) : undefined;
  const label = chosen?.label ?? devices.find((device) => device.deviceId === "default")?.label ?? devices[0]?.label ?? "";
  return label.replace(/^(default|默认|預設|预设)\s*[-–—:：]\s*/i, "").trim();
}

function comparable(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

function load(): Record<string, MicLevels & { at: number }> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, MicLevels & { at: number }>) : {};
  } catch {
    return {};
  }
}

function clamp(value: unknown, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback;
}

/** What was last set for this microphone, or the levels its kind starts from. */
export function micLevelsFor(name: string): MicLevels {
  const fallback = defaultMicLevels(name);
  const kept = load()[comparable(name)];
  if (!kept) {
    return fallback;
  }
  return {
    backing: clamp(kept.backing, 1, fallback.backing),
    monitor: clamp(kept.monitor, 1.5, fallback.monitor),
    // Kept before the Room had reverb: the default.
    reverb: clamp(kept.reverb, 1, fallback.reverb)
  };
}

export function saveMicLevels(name: string, levels: MicLevels): void {
  if (!name) {
    return;
  }
  try {
    const all = load();
    all[comparable(name)] = {
      backing: clamp(levels.backing, 1, 1),
      monitor: clamp(levels.monitor, 1.5, 0.35),
      reverb: clamp(levels.reverb, 1, DEFAULT_REVERB),
      at: Date.now()
    };
    const kept = Object.entries(all)
      .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
      .slice(0, LIMIT);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // The levels still apply until the Room is closed.
  }
}
