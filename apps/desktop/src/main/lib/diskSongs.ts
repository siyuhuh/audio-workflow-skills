import { readdirSync, statSync } from "node:fs";
import path from "node:path";

// Songs that are in the output folder but not in the library's history: made by an older version
// that kept every song loose in one folder, or left behind when their history entry was lost.
// A song's files are found the way yt-dlp named them, by the video id in square brackets.

export interface DiskSong {
  /** The id in the file names, as written. */
  mediaId: string;
  title: string;
  /** Where the song came from, worked out from the id, or null when the id fits no platform. */
  sourceUrl: string | null;
  /** The folder that holds the song itself (not its stems). */
  directory: string;
  files: string[];
  /** When the oldest of the files was written. */
  createdAt: string;
}

const MEDIA_ID = /\[([A-Za-z0-9_-]{6,20})\]/;
const ORIGINAL = /\[[A-Za-z0-9_-]{6,20}\]\.(wav|mp3|m4a|flac|opus|ogg|aac|mp4|mkv|webm|mov)$/i;
const BACKING = /\]_\((Instrumental|No[ _-]?Vocals?)\)/i;
const MAX_DEPTH = 3;
const MAX_FILES = 5000;

/** The id as history entries compare it: lower case, letters and digits only. */
export function comparableMediaId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function sourceUrlForMediaId(mediaId: string): string | null {
  if (/^BV[0-9A-Za-z]{10}$/.test(mediaId)) {
    return `https://www.bilibili.com/video/${mediaId}`;
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(mediaId)) {
    return `https://www.youtube.com/watch?v=${mediaId}`;
  }
  return null;
}

/** Every song under `root`, each with all the files that carry its id and one of `extensions`. */
export function scanDiskSongs(root: string, extensions: ReadonlySet<string>): DiskSong[] {
  const groups = new Map<string, { files: string[]; oldest: number }>();
  const queue: Array<{ directory: string; depth: number }> = [{ directory: path.resolve(root), depth: 0 }];
  let seen = 0;

  while (queue.length > 0 && seen < MAX_FILES) {
    const { directory, depth } = queue.shift()!;
    let names: string[];
    try {
      names = readdirSync(directory);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".")) {
        continue;
      }
      const filePath = path.join(directory, name);
      let stats;
      try {
        stats = statSync(filePath);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (depth < MAX_DEPTH) {
          queue.push({ directory: filePath, depth: depth + 1 });
        }
        continue;
      }
      seen += 1;
      const mediaId = name.match(MEDIA_ID)?.[1];
      if (!mediaId || !stats.isFile() || !extensions.has(path.extname(name).toLowerCase())) {
        continue;
      }
      const group = groups.get(mediaId) ?? { files: [], oldest: Number.POSITIVE_INFINITY };
      group.files.push(filePath);
      group.oldest = Math.min(group.oldest, stats.mtimeMs);
      groups.set(mediaId, group);
    }
  }

  const songs: DiskSong[] = [];
  for (const [mediaId, group] of groups) {
    // The song itself is the file whose name ends with the id; stems and lyrics add to the name.
    // A song whose own file is gone can still be sung to its backing track.
    const original =
      group.files.find((file) => ORIGINAL.test(path.basename(file))) ??
      group.files.find((file) => BACKING.test(path.basename(file)));
    if (!original) {
      continue;
    }
    const name = path.basename(original);
    songs.push({
      mediaId,
      title: name.slice(0, name.lastIndexOf(`[${mediaId}]`)).trim() || mediaId,
      sourceUrl: sourceUrlForMediaId(mediaId),
      directory: path.basename(path.dirname(original)) === "stems" ? path.dirname(path.dirname(original)) : path.dirname(original),
      files: group.files.sort((a, b) => a.localeCompare(b)),
      createdAt: new Date(group.oldest).toISOString()
    });
  }
  return songs.sort((a, b) => a.title.localeCompare(b.title));
}
