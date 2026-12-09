import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// A song's cover is the picture its video page shows. It is fetched once, by the id in the song's
// link or file names, and kept in the app's data folder, so the library also has covers offline.

const BROWSER_HEADERS = {
  Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  Referer: "https://www.bilibili.com/",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
};
const RETRY_AFTER_MS = 10 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 8000;

/** Ids that had no picture, and when that was found out. */
const missing = new Map<string, number>();
const pending = new Map<string, Promise<Buffer | null>>();

export type CoverPlatform = "youtube" | "bilibili";

export function coverPlatformForId(mediaId: string): CoverPlatform | null {
  if (/^BV[0-9A-Za-z]{10}$/.test(mediaId)) {
    return "bilibili";
  }
  return /^[A-Za-z0-9_-]{11}$/.test(mediaId) ? "youtube" : null;
}

async function fetchImage(url: string): Promise<Buffer | null> {
  const response = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("image/")) {
    return null;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES ? bytes : null;
}

async function fetchYoutubeCover(mediaId: string): Promise<Buffer | null> {
  // Widest first. Not every video has the larger sizes; all three are 16:9 without black bars.
  for (const size of ["maxresdefault", "hq720", "mqdefault"]) {
    const bytes = await fetchImage(`https://i.ytimg.com/vi/${mediaId}/${size}.jpg`).catch(() => null);
    if (bytes) {
      return bytes;
    }
  }
  return null;
}

async function fetchBilibiliCover(mediaId: string): Promise<Buffer | null> {
  const response = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${mediaId}`, {
    headers: { ...BROWSER_HEADERS, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) {
    return null;
  }
  const body = (await response.json()) as { data?: { pic?: unknown } };
  const picture = typeof body.data?.pic === "string" ? body.data.pic.replace(/^(http:)?\/\//, "https://") : "";
  let parsed: URL;
  try {
    parsed = new URL(picture);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !/(\.|^)hdslb\.com$/i.test(parsed.hostname)) {
    return null;
  }
  // The image server resizes on request; a cover never needs more than this.
  return fetchImage(`${parsed.href}@960w_540h_1c.jpg`).then((bytes) => bytes ?? fetchImage(parsed.href));
}

/** The cover's bytes (a JPEG, or whatever the platform sent), or null when there is none to be had now. */
export function songCover(cacheDirectory: string, mediaId: string): Promise<Buffer | null> {
  const platform = coverPlatformForId(mediaId);
  if (!platform) {
    return Promise.resolve(null);
  }
  const running = pending.get(mediaId);
  if (running) {
    return running;
  }
  const file = path.join(cacheDirectory, `${mediaId}.img`);
  const work = (async () => {
    try {
      return await readFile(file);
    } catch {
      // Not fetched yet.
    }
    if (Date.now() - (missing.get(mediaId) ?? 0) < RETRY_AFTER_MS) {
      return null;
    }
    const bytes = await (platform === "youtube" ? fetchYoutubeCover(mediaId) : fetchBilibiliCover(mediaId)).catch(() => null);
    if (!bytes) {
      missing.set(mediaId, Date.now());
      return null;
    }
    missing.delete(mediaId);
    await mkdir(cacheDirectory, { recursive: true });
    await writeFile(file, bytes).catch(() => undefined);
    return bytes;
  })().finally(() => pending.delete(mediaId));
  pending.set(mediaId, work);
  return work;
}

/** The image type by its first bytes; covers are stored as the platform sent them. */
export function coverContentType(bytes: Buffer): string {
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF") {
    return "image/webp";
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    return "image/png";
  }
  return bytes.subarray(4, 12).toString("latin1").includes("avif") ? "image/avif" : "image/jpeg";
}
