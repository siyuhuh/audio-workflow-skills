import { MEDIA_SEARCH_SOURCES, type MediaSearchSource, type SongVersion, type YoutubeSearchResult } from "./types.js";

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

// Words in a title that say the video is not the recording people know: a concert or a stage, someone
// else singing it, a remix, or the backing alone. Such a result is marked and comes after the others.
const VERSION_WORDS: Array<[SongVersion, RegExp]> = [
  [
    "live",
    /(^|[^a-z])live(?![a-z])|livehouse|concert|(^|[^a-z])tour(?![a-z])|unplugged|现场|現場|演唱会|演唱會|音乐会|音樂會|音乐节|音樂節|巡演|巡回|巡迴|晚会|晚會|春晚|舞台|直播|颁奖|頒獎|盛典|跨年|我是歌手|好声音|好聲音/i
  ],
  ["cover", /(^|[^a-z])cover(ed|s)?(?![a-z])|翻唱|翻自|弹唱|彈唱/i],
  ["remix", /remix|(^|[^a-z])dj(?![a-z])|混音|电音|電音|加速版|变速|變速|慢速版/i],
  ["instrumental", /伴奏|纯音乐|純音樂|instrumental|karaoke|off ?vocal|消音/i]
];

/** Which other version of a song a title names, if any. */
export function songVersionOf(title: string): SongVersion | undefined {
  return VERSION_WORDS.find(([, words]) => words.test(title))?.[0];
}

/** A version the search text itself asks for is what the person wants, so it is not put back. */
function putBack(version: SongVersion | undefined, query: string): boolean {
  return Boolean(version) && songVersionOf(query) !== version;
}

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
 * Inside a band, a live, cover, remix or backing-only version (by its title) is marked with `version`
 * and comes after the others, unless `query` asks for that version. Otherwise the platforms' own
 * order is kept, which is their measure of how well a result fits.
 * The phone request page of VocalFlow TV follows the same rule (`rank_search` in
 * apps/tv/server/vocalflow_tv_server.py); change both together.
 */
export function rankMediaSearchResults(rows: YoutubeSearchResult[], query = ""): YoutubeSearchResult[] {
  const short = rows.filter((row) => (durationSecondsOf(row) ?? 0) <= SHORT_CLIP_MAX_SEC);
  const kept = short.length ? short : rows;
  return kept
    .map((row, index) => {
      const version = songVersionOf(row.title);
      return { row: version ? { ...row, version } : row, index, band: songBand(row) * 2 + (putBack(version, query) ? 1 : 0) };
    })
    .sort((a, b) => a.band - b.band || a.index - b.index)
    .map((entry) => entry.row);
}

/** Joins the platforms' results turn by turn, so neither platform's best ones sink below the other's. */
export function mergeMediaSearchResults(
  batches: Array<YoutubeSearchResult[] | null | undefined>,
  query = ""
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
  return rankMediaSearchResults(merged, query);
}
