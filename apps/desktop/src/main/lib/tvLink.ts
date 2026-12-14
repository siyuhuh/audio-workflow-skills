import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { TvLinkStatus } from "../../shared/types.js";

/** Where VocalFlow TV's song server listens on this Mac (`apps/tv/server`, its default port); another address for a test. */
const SONG_SERVER = process.env.VOCALFLOW_TV_SERVER?.trim() || "http://127.0.0.1:8770";

/** The LaunchAgent that keeps the song server running. It exists only where someone set the TV up. */
const SONG_SERVER_AGENT = path.join(
  homedir(),
  "Library",
  "LaunchAgents",
  "com.gottaegbert.vocalflow.tv-server.plist"
);

const ANSWER_WITHIN_MS = 1500;

/**
 * What Settings shows about the TV: whether the song server answers on this Mac and whether the
 * TV has asked it for anything lately. The TV asks every 25 s while its app is open, so "not heard
 * for a while" means the app is closed, the TV is off, or it is on another network.
 */
export async function tvLinkStatus(): Promise<Omit<TvLinkStatus, "openAtLogin">> {
  const startsByItself = existsSync(SONG_SERVER_AGENT);
  let room: Record<string, unknown> | null = null;
  try {
    const answer = await fetch(`${SONG_SERVER}/api/room`, { signal: AbortSignal.timeout(ANSWER_WITHIN_MS) });
    if (answer.ok) {
      room = (await answer.json()) as Record<string, unknown>;
    }
  } catch {
    room = null;
  }
  if (!room) {
    return {
      installed: startsByItself,
      startsByItself,
      server: false,
      tv: false,
      tvSeenSecondsAgo: null,
      remoteUrl: null
    };
  }
  const seen = room.tvSeen;
  return {
    installed: true,
    startsByItself,
    server: true,
    tv: room.tv === true,
    tvSeenSecondsAgo: typeof seen === "number" && Number.isFinite(seen) ? Math.max(0, Math.round(seen)) : null,
    remoteUrl: typeof room.remoteUrl === "string" ? room.remoteUrl : null
  };
}

/**
 * Whether a song's MV shows its own lyrics, as the song server judges it by reading some of its
 * pictures (`apps/tv/server`, `MvText`). The first question about a song starts that check, which
 * can take a minute when the MV still has to be found, so this waits for it. `null` when there is
 * no song server here, the song has no MV, or the pictures could not be read.
 */
export async function mvLyrics(mediaId: string): Promise<boolean | null> {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(mediaId)) {
    return null;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const answer = await fetch(`${SONG_SERVER}/api/songs/${mediaId}/mv-lyrics?wait=25`, {
        signal: AbortSignal.timeout(30_000)
      });
      if (!answer.ok) {
        return null;
      }
      const body = (await answer.json()) as { captions?: unknown; checking?: unknown };
      if (typeof body.captions === "boolean") {
        return body.captions;
      }
      if (body.checking !== true) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Where the Room can play a song's MV through the song server on this Mac: the MV it saved
 * (`~/Library/Caches/vocalflow-tv/mv`), or the platform's stream passed on through it. The song
 * server looks a song up once for the TV, Studio and its lyrics check together, saves what it
 * found within its limit, and rests a platform that turns this network away, so asking it first
 * means one lookup a song, and none for a song it has saved. A lookup there takes 1–2 s on
 * Bilibili and 7–12 s on YouTube, and this waits for it. `null` when there is no song server
 * here, it does not know the song, or it found no MV.
 */
export async function songServerMv(mediaId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(mediaId)) {
    return null;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const answer = await fetch(`${SONG_SERVER}/api/songs/${mediaId}/mv?wait=20`, {
        signal: AbortSignal.timeout(25_000)
      });
      if (!answer.ok) {
        return null;
      }
      const body = (await answer.json()) as { status?: unknown; url?: unknown };
      if (body.status === "ready" && typeof body.url === "string" && body.url.startsWith("/media/")) {
        return `${SONG_SERVER}${body.url}`;
      }
      if (body.status !== "pending") {
        return null;
      }
    } catch {
      return null;
    }
  }
  return null;
}
