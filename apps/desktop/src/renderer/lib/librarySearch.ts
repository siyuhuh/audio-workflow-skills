import { toSimplified } from "../../shared/hanSimplify";

/** Lower case, Simplified, without spaces and punctuation: "鄧紫棋 - 光年之外" → "邓紫棋光年之外". */
function plain(text: string): string {
  return toSimplified(text)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * The songs whose title holds every word of the query, in any order, ignoring case, spaces,
 * punctuation and Traditional against Simplified. Titles are the videos' own, so they carry the
 * artist as well as the song name: "陈奕迅 浮夸" and "浮夸" both find 《浮夸》 by 陈奕迅.
 */
export function libraryMatches<T extends { title: string }>(songs: T[], query: string): T[] {
  const words = query.split(/\s+/).map(plain).filter(Boolean);
  if (words.length === 0) {
    return songs;
  }
  return songs.filter((song) => {
    const title = plain(song.title);
    return words.every((word) => title.includes(word));
  });
}
