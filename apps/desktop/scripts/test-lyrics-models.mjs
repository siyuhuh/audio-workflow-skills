import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

// Where Studio finds the lyrics models and whether Qwen3-ASR can run (src/main/lib/lyricsModels.ts).
const source = ts.transpileModule(readFileSync(new URL("../src/main/lib/lyricsModels.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText;
const { bytesFetched, downloadedModelFolder, isLyricsModelName, isTextOnlyModel, lyricsModelPlace, removePartialDownloads, textModelRunsHere } =
  await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

const root = mkdtempSync(path.join(os.tmpdir(), "lyrics-models-"));
try {
  const hfHome = path.join(root, "hf");
  const repo = path.join(hfHome, "hub", "models--mlx-community--Qwen3-ASR-1.7B-8bit");
  const snapshot = path.join(repo, "snapshots", "abc123");
  mkdirSync(snapshot, { recursive: true });
  mkdirSync(path.join(repo, "blobs"), { recursive: true });

  // Nothing yet, then a download half way: some files, one blob still coming.
  assert.equal(downloadedModelFolder("qwen3-asr", hfHome), null);
  assert.equal(lyricsModelPlace("qwen3-asr", null, hfHome), null);
  const files = ["config.json", "model.safetensors", "tokenizer_config.json", "preprocessor_config.json", "vocab.json", "merges.txt"];
  for (const [index, name] of files.entries()) {
    const blob = path.join(repo, "blobs", `blob${index}`);
    writeFileSync(blob, "x".repeat(10));
    if (name !== "merges.txt") symlinkSync(path.join("..", "..", "blobs", `blob${index}`), path.join(snapshot, name));
  }
  writeFileSync(path.join(repo, "blobs", "blob9.incomplete"), "x".repeat(5));
  assert.equal(downloadedModelFolder("qwen3-asr", hfHome), null, "a folder without merges.txt is not complete");
  assert.equal(bytesFetched(hfHome, "qwen3-asr"), 65, "unfinished files count towards the progress");
  // A stopped download's file is never resumed: it is removed, the finished files stay.
  removePartialDownloads(hfHome, "qwen3-asr");
  assert.equal(bytesFetched(hfHome, "qwen3-asr"), 60);
  removePartialDownloads(hfHome, "medium");

  // The last file arrives: the snapshot is the folder a job is given.
  symlinkSync(path.join("..", "..", "blobs", "blob5"), path.join(snapshot, "merges.txt"));
  assert.equal(downloadedModelFolder("qwen3-asr", hfHome), snapshot);
  assert.equal(lyricsModelPlace("qwen3-asr", null, hfHome), "downloaded");

  // A Qwen folder is never taken from the app's bundled Whisper folder.
  const bundled = path.join(root, "whisper-models");
  mkdirSync(path.join(bundled, "small"), { recursive: true });
  writeFileSync(path.join(bundled, "small", "model.bin"), "x");
  writeFileSync(path.join(bundled, "small", "config.json"), "{}");
  assert.equal(lyricsModelPlace("small", bundled, hfHome), "bundled");
  assert.equal(lyricsModelPlace("medium", bundled, hfHome), null);

  // Qwen runs on Apple silicon with mlx_audio in the runtime, nowhere else.
  const python = path.join(root, "python");
  assert.equal(textModelRunsHere(python, "darwin", "arm64"), false);
  mkdirSync(path.join(python, "lib", "python3.12", "site-packages", "mlx_audio", "stt"), { recursive: true });
  assert.equal(textModelRunsHere(python, "darwin", "arm64"), true);
  assert.equal(textModelRunsHere(python, "darwin", "x64"), false);
  assert.equal(textModelRunsHere(python, "win32", "arm64"), false);
  assert.equal(textModelRunsHere(null, "darwin", "arm64"), false);

  assert.equal(isLyricsModelName("qwen3-asr"), true);
  assert.equal(isLyricsModelName("large-v3"), false);
  assert.equal(isTextOnlyModel("qwen3-asr"), true);
  assert.equal(isTextOnlyModel("medium"), false);
} finally {
  rmSync(root, { recursive: true, force: true });
}

// With an argument: where the real cache has the model, e.g. `~/.cache/huggingface`.
if (process.argv[2]) {
  console.log("qwen3-asr:", downloadedModelFolder("qwen3-asr", process.argv[2]) ?? "not here");
}
console.log("lyrics models: all cases pass");
