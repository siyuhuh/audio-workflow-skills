import { readdir, stat, statfs } from "node:fs/promises";
import path from "node:path";
import type { StorageStatus, StorageUse } from "../../shared/types.js";

/** Where VocalFlow TV's song server listens on this Mac (`apps/tv/server`, its default port); another address for a test. */
const SONG_SERVER = process.env.VOCALFLOW_TV_SERVER?.trim() || "http://127.0.0.1:8770";
const ANSWER_WITHIN_MS = 3000;
/** The library is walked again at most this often; Settings asks every few seconds. */
const WALK_AGAIN_MS = 20_000;

let lastWalk: { folder: string; at: number; bytes: number; files: number } | null = null;

/** What a folder weighs, everything below it included. A folder that cannot be read counts as empty. */
async function weigh(folder: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return { bytes, files };
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      const inner = await weigh(full);
      bytes += inner.bytes;
      files += inner.files;
    } else if (entry.isFile()) {
      try {
        bytes += (await stat(full)).size;
        files += 1;
      } catch {
        // Gone between the listing and the look: not counted.
      }
    }
  }
  return { bytes, files };
}

function use(value: unknown): StorageUse | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { bytes, files, limitMb } = value as Record<string, unknown>;
  if (typeof bytes !== "number" || typeof files !== "number") {
    return null;
  }
  return { bytes, files, limitMb: typeof limitMb === "number" ? limitMb : null };
}

async function songServer(route: string, body?: unknown): Promise<Record<string, unknown> | null> {
  try {
    const answer = await fetch(`${SONG_SERVER}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS)
    });
    return answer.ok ? ((await answer.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * What Settings shows about space: the library folder, what the TV song server keeps besides it
 * (saved MVs and H.264 copies; `null` where that server does not answer or is an older one), and
 * what is left on the disk the library is on.
 */
export async function storageStatus(libraryFolder: string, cache?: Record<string, unknown> | null): Promise<StorageStatus> {
  if (!lastWalk || lastWalk.folder !== libraryFolder || Date.now() - lastWalk.at > WALK_AGAIN_MS) {
    lastWalk = { folder: libraryFolder, at: Date.now(), ...(await weigh(libraryFolder)) };
  }
  let freeBytes: number | null = null;
  try {
    const disk = await statfs(libraryFolder);
    freeBytes = disk.bavail * disk.bsize;
  } catch {
    freeBytes = null;
  }
  const kept = cache === undefined ? await songServer("/api/cache") : cache;
  return {
    library: { bytes: lastWalk.bytes, files: lastWalk.files, limitMb: null },
    mvCache: use(kept?.mv),
    copies: use(kept?.copies),
    freeBytes
  };
}

/** How much room saved MVs may take, in megabytes; 0 keeps none. */
export async function setMvCacheLimit(libraryFolder: string, megabytes: number): Promise<StorageStatus> {
  const wanted = Math.max(0, Math.min(20000, Math.round(Number(megabytes) || 0)));
  return storageStatus(libraryFolder, await songServer("/api/cache", { limitMb: wanted }));
}

/** Deletes the saved MVs and the H.264 copies. Both are made again when a song needs them. */
export async function clearTvCache(libraryFolder: string): Promise<StorageStatus> {
  return storageStatus(libraryFolder, await songServer("/api/cache/clear", { what: "all" }));
}
