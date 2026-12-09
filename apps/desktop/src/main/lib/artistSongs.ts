import { toSimplified } from "../../shared/hanSimplify.js";
import type { ArtistSongs } from "../../shared/types.js";

// "Search by artist": when the search text is an artist's name, the list of that artist's songs is
// shown above the video results, and picking one searches the video sites for "artist song".
//
// The list comes from Apple's public song catalogue (the iTunes Search API, no account or key).
// The videos never come from there. The rule for when a list is shown is `pickArtist` below; in
// every other case (a song title, an artist the catalogue does not have, the catalogue slow or
// unreachable) the answer is `null` and the search is the plain video search it always was.

const CATALOGUE = "https://itunes.apple.com";
// The Taiwan storefront answers with an artist's songs in order of popularity and carries the
// Chinese-language catalogue; the mainland storefront's order is not by popularity.
const STOREFRONT = "tw";
const REQUEST_TIMEOUT_MS = 6000;
// A name that is also a song title often belongs to some little-known artist with a handful of
// tracks ("晴天"). Too short a list is taken as that case and not shown.
const MIN_SONGS = 10;
const MAX_SONGS = 120;
const MAX_QUERY_CHARS = 40;
const KEEP_FOUND_MS = 6 * 60 * 60 * 1000;
const KEEP_MISSING_MS = 10 * 60 * 1000;

export interface ArtistCandidate {
  artistId: number;
  artistName: string;
}

interface CatalogueTrack {
  wrapperType?: string;
  kind?: string;
  trackName?: string;
}

const HAN = /[㐀-鿿]/;

/** Case, spaces and the Traditional or Simplified form of a character make no difference to a name. */
export function comparableName(value: string): string {
  return toSimplified(value).toLowerCase().replace(/\s+/g, "");
}

/**
 * The artist the search text names, or `null`.
 *
 * 1. A candidate whose whole name is the text ("周杰伦" for 周杰倫, "taylor swift" for Taylor Swift).
 * 2. Else, for text with Chinese characters, a candidate one of whose space-separated parts is the
 *    text ("邓紫棋" for "G.E.M. 鄧紫棋").
 *
 * A text that is only part of a name in any other way is not an artist's name: "taylor" does not
 * bring Taylor Swift's list, and a song title brings none.
 */
export function pickArtist(query: string, candidates: ArtistCandidate[]): ArtistCandidate | null {
  const wanted = comparableName(query);
  if (!wanted) {
    return null;
  }
  const whole = candidates.find((candidate) => comparableName(candidate.artistName) === wanted);
  if (whole) {
    return whole;
  }
  if (!HAN.test(query) || wanted.length < 2) {
    return null;
  }
  return (
    candidates.find((candidate) => candidate.artistName.split(/\s+/).some((part) => comparableName(part) === wanted)) ??
    null
  );
}

// Versions of a song that are not the song someone wants to sing.
const NOT_THE_SONG = /伴奏|instrumental|karaoke|remix|demo|inst\.|純音樂|纯音乐|off vocal/i;

/** "晴天 (Live)" and "千里之外 (feat. 費玉清)" are the songs 晴天 and 千里之外. */
function baseTitle(name: string): string {
  let title = name.trim();
  for (;;) {
    const shorter = title.replace(/\s*[(（[【][^()（）[\]【】]*[)）\]】]\s*$/, "").trim();
    if (!shorter || shorter === title) {
      break;
    }
    title = shorter;
  }
  return title.replace(/\s+-\s+(live|single|ep)\b.*$/i, "").trim();
}

/** The catalogue's tracks as a list of song names: one name a song, in the catalogue's order. */
export function songTitles(tracks: CatalogueTrack[], simplify: boolean): string[] {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const track of tracks) {
    if (track.wrapperType !== "track" || (track.kind && track.kind !== "song") || !track.trackName) {
      continue;
    }
    if (NOT_THE_SONG.test(track.trackName)) {
      continue;
    }
    const title = baseTitle(track.trackName);
    const key = comparableName(title);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    titles.push(simplify ? toSimplified(title) : title);
    if (titles.length >= MAX_SONGS) {
      break;
    }
  }
  return titles;
}

async function catalogue<T>(pathname: string, params: Record<string, string>): Promise<T[]> {
  const url = new URL(pathname, CATALOGUE);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Song catalogue answered HTTP ${response.status}.`);
  }
  const payload = (await response.json()) as { results?: T[] };
  return Array.isArray(payload.results) ? payload.results : [];
}

const remembered = new Map<string, { at: number; value: ArtistSongs | null }>();

/** The songs of the artist `query` names, or `null` when a plain video search is all there is to do. */
export async function artistSongs(query: string): Promise<ArtistSongs | null> {
  const text = query.trim().replace(/\s+/g, " ");
  if (!text || text.length > MAX_QUERY_CHARS || /^https?:\/\//i.test(text)) {
    return null;
  }
  // Typed in Simplified (or in Latin letters): show Simplified. Typed in Traditional: leave as is.
  const simplify = toSimplified(text) === text;
  const key = `${simplify ? "s" : "t"}:${comparableName(text)}`;
  const known = remembered.get(key);
  if (known && Date.now() - known.at < (known.value ? KEEP_FOUND_MS : KEEP_MISSING_MS)) {
    return known.value;
  }
  let value: ArtistSongs | null = null;
  try {
    const candidates = await catalogue<ArtistCandidate>("/search", {
      term: text,
      entity: "musicArtist",
      attribute: "artistTerm",
      country: STOREFRONT,
      limit: "8"
    });
    const artist = pickArtist(
      text,
      candidates.filter((row) => typeof row.artistId === "number" && typeof row.artistName === "string")
    );
    if (artist) {
      const tracks = await catalogue<CatalogueTrack>("/lookup", {
        id: String(artist.artistId),
        entity: "song",
        country: STOREFRONT,
        limit: "200"
      });
      const songs = songTitles(tracks, simplify);
      if (songs.length >= MIN_SONGS) {
        value = { artist: simplify ? toSimplified(artist.artistName) : artist.artistName, songs };
      }
    }
  } catch {
    // The catalogue is an extra. Without it the search is still the video search; do not remember
    // the failure, so the next search asks again.
    return null;
  }
  remembered.set(key, { at: Date.now(), value });
  return value;
}
