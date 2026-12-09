import type { SavedJobHistory } from "../../shared/types";

const COVER_API = "http://127.0.0.1:5175/api/cover";
const FILE_ID = /\[([A-Za-z0-9_-]{6,20})\]/;

/** The video id a song came from: out of its link, else out of the id yt-dlp put in its file names. */
export function mediaIdOf(entry: Pick<SavedJobHistory, "sourceUrl" | "input" | "assets">): string | null {
  for (const link of [entry.sourceUrl, entry.input]) {
    if (!link || !/^https?:/i.test(link)) {
      continue;
    }
    const bilibili = link.match(/\/video\/(BV[0-9A-Za-z]{10})/)?.[1];
    if (bilibili) {
      return bilibili;
    }
    const youtube = link.match(/(?:[?&]v=|youtu\.be\/|\/(?:shorts|embed|live)\/)([A-Za-z0-9_-]{11})/)?.[1];
    if (youtube) {
      return youtube;
    }
  }
  for (const asset of entry.assets) {
    const id = asset.path.split(/[\\/]/).pop()?.match(FILE_ID)?.[1];
    if (id && (/^BV[0-9A-Za-z]{10}$/.test(id) || id.length === 11)) {
      return id;
    }
  }
  return null;
}

/** Where the app serves the song's cover picture, or null for a song that came from no video page. */
export function coverImageUrl(entry: Pick<SavedJobHistory, "sourceUrl" | "input" | "assets">): string | null {
  const id = mediaIdOf(entry);
  return id ? `${COVER_API}?id=${encodeURIComponent(id)}` : null;
}
