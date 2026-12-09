import { MEDIA_SEARCH_SOURCES, type MediaSearchSource, type YoutubeSearchResult } from "./types.js";

/** How many results one platform gives for one page of a search. */
export const MEDIA_SEARCH_PAGE_SIZE = 12;

/** The valid sources in `value`, in the fixed order, or `fallback` when none is left. */
export function normalizeSearchSources(value: unknown, fallback: readonly MediaSearchSource[]): MediaSearchSource[] {
  const chosen = Array.isArray(value) ? MEDIA_SEARCH_SOURCES.filter((source) => value.includes(source)) : [];
  return chosen.length ? chosen : [...fallback];
}

// How search results are ordered and which are left out. One rule for Studio's own search, for the
// phone page Studio serves, and (as a copy in Python) for VocalFlow TV's phone page.

/** Search results longer than this are left out: they are concerts, albums and mixes, not songs. */
export const SHORT_CLIP_MAX_SEC = 10 * 60;
const SONG_MIN_SEC = 90;
const SONG_MAX_SEC = 7 * 60 + 30;

export function parseDurationLabel(label: string | undefined): number | null {
  if (!label?.trim()) {
    return null;
  }
  const parts = label
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  if (parts.length === 2) {
    return Math.floor(parts[0]! * 60 + parts[1]!);
  }
  return Math.floor(parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
}

export function durationSecondsOf(row: YoutubeSearchResult): number | null {
  if (typeof row.durationSec === "number" && Number.isFinite(row.durationSec) && row.durationSec >= 0) {
    return Math.floor(row.durationSec);
  }
  return parseDurationLabel(row.durationLabel);
}

// Words that mark a video as something about a song rather than the song.
const NOT_A_SONG =
  /reaction|tutorial|lesson|how to|interview|podcast|vlog|trailer|teaser|behind the scenes|full album|playlist|compilation|non[- ]?stop|\b\d+\s*(hours?|小时|小時)|反应|反應|教学|教學|教程|解析|解说|解說|讲解|講解|乐评|樂評|采访|採訪|访谈|訪談|预告|預告|花絮|合集|串烧|串燒|歌单|歌單|循环|循環|盘点|盤點|排行/i;

/** 0 for what looks like one song, 1 for other short videos, 2 when the length is not known. */
function songBand(row: YoutubeSearchResult): number {
  const seconds = durationSecondsOf(row);
  if (seconds == null || seconds <= 0) {
    return 2;
  }
  return seconds >= SONG_MIN_SEC && seconds <= SONG_MAX_SEC && !NOT_A_SONG.test(row.title) ? 0 : 1;
}

/**
 * Songs first. Videos longer than SHORT_CLIP_MAX_SEC are left out, unless nothing else was found.
 * Within a band the platforms' own order is kept, which is their measure of how well a result fits.
 * The phone request page of VocalFlow TV follows the same rule (`rank_search` in
 * apps/tv/server/vocalflow_tv_server.py); change both together.
 */
export function rankMediaSearchResults(rows: YoutubeSearchResult[]): YoutubeSearchResult[] {
  const short = rows.filter((row) => (durationSecondsOf(row) ?? 0) <= SHORT_CLIP_MAX_SEC);
  const kept = short.length ? short : rows;
  return kept
    .map((row, index) => ({ row, index, band: songBand(row) }))
    .sort((a, b) => a.band - b.band || a.index - b.index)
    .map((entry) => entry.row);
}

/** Joins the platforms' results turn by turn, so neither platform's best ones sink below the other's. */
export function mergeMediaSearchResults(
  batches: Array<YoutubeSearchResult[] | null | undefined>
): YoutubeSearchResult[] {
  const seen = new Set<string>();
  const merged: YoutubeSearchResult[] = [];
  const longest = Math.max(0, ...batches.map((batch) => batch?.length ?? 0));
  for (let index = 0; index < longest; index += 1) {
    for (const batch of batches) {
      const row = batch?.[index];
      if (!row) {
        continue;
      }
      const key = row.url || `${row.platform ?? "unknown"}:${row.videoId}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(row);
    }
  }
  return rankMediaSearchResults(merged);
}
