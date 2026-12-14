import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findVoicePauses, VOICE_RATE, type VoicePauses } from "../../shared/voicePauses.js";

/** Raise when `findVoicePauses` changes, so pauses kept from before are measured again. */
const RULE_VERSION = 1;
const DECODE_TIMEOUT_MS = 120_000;

const running = new Map<string, Promise<VoicePauses | null>>();

/** A track as mono 16-bit samples at VOICE_RATE, through ffmpeg. */
function decode(ffmpeg: string, file: string): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-v", "error", "-nostdin", "-i", file, "-ac", "1", "-ar", String(VOICE_RATE), "-f", "s16le", "-"], {
      stdio: ["ignore", "pipe", "ignore"]
    });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), DECODE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`ffmpeg ended with ${code}`));
        return;
      }
      const buffer = Buffer.concat(chunks);
      const bytes = buffer.byteLength - (buffer.byteLength % 2);
      // Copied into an ArrayBuffer of its own: a Buffer's offset need not be even. Little-endian
      // samples, read in the machine's order (every Mac and PC Studio runs on is little-endian).
      resolve(new Int16Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytes)));
    });
  });
}

/**
 * The song's pauses (`findVoicePauses`) from its original and backing track, measured once (about a
 * second for a song) and kept in `cacheDir` until either file changes. Null when a file cannot be
 * read or decoded.
 */
export async function voicePausesFor(
  ffmpeg: string,
  originalPath: string,
  backingPath: string,
  cacheDir: string
): Promise<VoicePauses | null> {
  let key: string;
  try {
    const original = statSync(originalPath);
    const backing = statSync(backingPath);
    key = createHash("sha1")
      .update(JSON.stringify([RULE_VERSION, originalPath, original.size, original.mtimeMs, backingPath, backing.size, backing.mtimeMs]))
      .digest("hex");
  } catch {
    return null;
  }
  const kept = path.join(cacheDir, `${key}.json`);
  try {
    return JSON.parse(readFileSync(kept, "utf8")) as VoicePauses;
  } catch {
    // Not measured yet.
  }
  const pending = running.get(key);
  if (pending) {
    return pending;
  }
  const work = (async () => {
    try {
      const [original, backing] = await Promise.all([decode(ffmpeg, originalPath), decode(ffmpeg, backingPath)]);
      const voice = findVoicePauses(original, backing);
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(kept, JSON.stringify(voice));
      return voice;
    } catch {
      return null;
    } finally {
      running.delete(key);
    }
  })();
  running.set(key, work);
  return work;
}
