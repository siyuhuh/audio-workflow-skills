import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";

const source = readFileSync(new URL("../src/main/lib/diskSongs.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
});
const { comparableMediaId, scanDiskSongs, sourceUrlForMediaId } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const extensions = new Set([".wav", ".mp3", ".mp4", ".lrc", ".json"]);

// With a real folder as the argument, list what is in it and stop.
if (process.argv[2]) {
  for (const song of scanDiskSongs(process.argv[2], extensions)) {
    console.log(`${song.mediaId}\t${song.files.length} files\t${song.title}`);
  }
  process.exit(0);
}

const root = mkdtempSync(path.join(tmpdir(), "vocalflow-disk-songs-"));
const touch = (...parts) => {
  const file = path.join(root, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "");
};
try {
  // The old layout: every song loose in the root, stems together in one folder.
  touch("Old Song [abcdefghijk].wav");
  touch("Old Song [abcdefghijk].lrc");
  touch("Old Song [abcdefghijk].transcribe.wav");
  touch("stems", "Old Song [abcdefghijk]_(Instrumental)_model.mp3");
  touch("stems", "Other [BV1xx411c7mD]_(Instrumental)_model.mp3");
  touch("Other [BV1xx411c7mD].mp4");
  // The current layout: one folder for each song.
  touch("youtube-ZYXWVUTSRQP-2026-1234", "New Song [ZYXWVUTSRQP].wav");
  touch("youtube-ZYXWVUTSRQP-2026-1234", "manifest.json");
  touch("youtube-ZYXWVUTSRQP-2026-1234", "stems", "New Song [ZYXWVUTSRQP]_(Instrumental)_model.mp3");
  // Not songs: no id, stems with no song, a file type the library does not read.
  // Only the backing track is left of this one; it can still be sung.
  touch("stems", "Backing Only [backingonly]_(Instrumental)_model.mp3");
  touch("notes.json");
  touch("stems", "Gone [lostlostlos]_(Vocals)_model.mp3");
  touch("Cover [abcdefghijk].png");

  const songs = scanDiskSongs(root, extensions);
  assert.deepEqual(songs.map((song) => song.mediaId), ["backingonly", "ZYXWVUTSRQP", "abcdefghijk", "BV1xx411c7mD"]);
  assert.equal(songs[0].directory, root);
  songs.shift();
  const old = songs[1];
  assert.equal(old.title, "Old Song");
  assert.equal(old.directory, root);
  assert.equal(old.sourceUrl, "https://www.youtube.com/watch?v=abcdefghijk");
  assert.deepEqual(old.files.map((file) => path.relative(root, file)).sort(), [
    "Old Song [abcdefghijk].lrc",
    "Old Song [abcdefghijk].transcribe.wav",
    "Old Song [abcdefghijk].wav",
    path.join("stems", "Old Song [abcdefghijk]_(Instrumental)_model.mp3")
  ]);
  assert.equal(songs[0].directory, path.join(root, "youtube-ZYXWVUTSRQP-2026-1234"));
  assert.equal(songs[0].files.length, 2);
  assert.equal(songs[2].sourceUrl, "https://www.bilibili.com/video/BV1xx411c7mD");
  assert.equal(sourceUrlForMediaId("short"), null);
  assert.equal(comparableMediaId("3nG--h_EJyc"), "3ngheJyc".toLowerCase());
  assert.deepEqual(scanDiskSongs(path.join(root, "missing"), extensions), []);
  console.log("disk songs: ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
