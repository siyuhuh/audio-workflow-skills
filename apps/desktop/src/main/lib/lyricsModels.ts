import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import type { LyricsModelName } from "../../shared/types.js";

/**
 * The models Studio offers for recognising lyrics, where each is fetched from, and what each weighs
 * on disk (MiB).
 *
 * `small` and `medium` are Whisper models (faster-whisper); each gives the words and their times.
 * Keep their repositories in step with `FASTER_WHISPER_REPOS` in
 * `skills/audio-subtitles/scripts/generate_subtitles.py`, which finds a fetched model by the same
 * path. Only two: on 12 songs of the library (2026-12-11) medium made a fifth fewer mistakes than
 * small in 2.7 times as long, and large-v3-turbo made more than small: over the quiet end of a song
 * it writes subtitle credits and calls to subscribe, and it drops whole verses.
 *
 * `qwen3-asr` is Qwen3-ASR 1.7B (Apache-2.0) on MLX, so Apple silicon only. It writes the words
 * (on 10 Chinese songs a median 5% wrong against Whisper small's 18%; on 6 English songs 21% of the
 * words missed against 27%, a smaller gain) and no times, so a job runs Whisper small for the times
 * and `lyrics_text_model.py` lays Qwen's lines over them.
 */
export const LYRICS_MODELS: ReadonlyArray<{
  name: LyricsModelName;
  repo: string;
  sizeMb: number;
  /** Files a folder must hold for the model to load without fetching anything. */
  needs: readonly string[];
}> = [
  { name: "small", repo: "Systran/faster-whisper-small", sizeMb: 461, needs: ["model.bin", "config.json", "tokenizer.json"] },
  { name: "medium", repo: "Systran/faster-whisper-medium", sizeMb: 1460, needs: ["model.bin", "config.json", "tokenizer.json"] },
  {
    name: "qwen3-asr",
    repo: "mlx-community/Qwen3-ASR-1.7B-8bit",
    sizeMb: 2354,
    needs: ["config.json", "model.safetensors", "tokenizer_config.json", "preprocessor_config.json", "vocab.json", "merges.txt"]
  }
];

export function isLyricsModelName(value: unknown): value is LyricsModelName {
  return LYRICS_MODELS.some((model) => model.name === value);
}

/** Qwen3-ASR writes the words only; Whisper's are the times. */
export function isTextOnlyModel(name: LyricsModelName): boolean {
  return name === "qwen3-asr";
}

/** The Hugging Face cache folder of a repository: `<HF_HOME>/hub/models--org--name`. */
function repoFolder(hfHome: string, repo: string): string {
  return path.join(hfHome, "hub", `models--${repo.replace("/", "--")}`);
}

function holds(folder: string, names: readonly string[]): boolean {
  return names.every((name) => {
    try {
      return statSync(path.join(folder, name)).isFile();
    } catch {
      return false;
    }
  });
}

/** The fetched copy of a model that holds everything it loads, or `null`. */
export function downloadedModelFolder(name: LyricsModelName, hfHome: string | null): string | null {
  const model = LYRICS_MODELS.find((item) => item.name === name);
  if (!hfHome || !model) {
    return null;
  }
  const snapshots = path.join(repoFolder(hfHome, model.repo), "snapshots");
  try {
    const revision = readdirSync(snapshots).find((entry) => holds(path.join(snapshots, entry), model.needs));
    return revision ? path.join(snapshots, revision) : null;
  } catch {
    return null;
  }
}

/** Where a model is on this computer: inside the app, fetched into the app's cache, or nowhere. */
export function lyricsModelPlace(
  name: LyricsModelName,
  bundledDir: string | null,
  hfHome: string | null
): "bundled" | "downloaded" | null {
  if (bundledDir && !isTextOnlyModel(name)) {
    const folder = path.join(bundledDir, name);
    if (existsSync(path.join(folder, "model.bin")) && existsSync(path.join(folder, "config.json"))) {
      return "bundled";
    }
  }
  return downloadedModelFolder(name, hfHome) ? "downloaded" : null;
}

/** Bytes of a repository already in the cache, a download's unfinished files included. */
export function bytesFetched(hfHome: string, name: LyricsModelName): number {
  const model = LYRICS_MODELS.find((item) => item.name === name);
  if (!model) {
    return 0;
  }
  // With huggingface_hub 2.x the entries here are links into a shared store; statSync follows them.
  const blobs = path.join(repoFolder(hfHome, model.repo), "blobs");
  let bytes = 0;
  try {
    for (const entry of readdirSync(blobs)) {
      try {
        bytes += statSync(path.join(blobs, entry)).size;
      } catch {
        // Renamed between the listing and the look: counted on the next one.
      }
    }
  } catch {
    return 0;
  }
  return bytes;
}

/**
 * Removes a model's unfinished files. huggingface_hub 2.x writes each try to a new
 * `<blob>.<random>.incomplete` file and never resumes one; a download that was stopped (Cancel, the
 * app quitting) leaves its file behind, which would only take space and count towards the progress.
 * Call it only while no download of the model runs.
 */
export function removePartialDownloads(hfHome: string, name: LyricsModelName): void {
  const model = LYRICS_MODELS.find((item) => item.name === name);
  if (!model) {
    return;
  }
  const blobs = path.join(repoFolder(hfHome, model.repo), "blobs");
  try {
    for (const entry of readdirSync(blobs)) {
      if (entry.endsWith(".incomplete")) {
        rmSync(path.join(blobs, entry), { force: true });
      }
    }
  } catch {
    // No folder yet: nothing to remove.
  }
}

/** The size a whole download reaches, in bytes. */
export function downloadSize(name: LyricsModelName): number {
  return (LYRICS_MODELS.find((item) => item.name === name)?.sizeMb ?? 0) * 1024 * 1024;
}

/**
 * Whether the runtime can run Qwen3-ASR: Apple silicon, and a Python runtime that carries
 * `mlx_audio` (`prepare-bundled-runtime.sh` installs it there on Apple silicon only).
 */
export function textModelRunsHere(pythonRoot: string | null, platform = process.platform, arch = process.arch): boolean {
  if (platform !== "darwin" || arch !== "arm64" || !pythonRoot) {
    return false;
  }
  try {
    return readdirSync(path.join(pythonRoot, "lib"))
      .filter((entry) => entry.startsWith("python3"))
      .some((version) => existsSync(path.join(pythonRoot, "lib", version, "site-packages", "mlx_audio", "stt")));
  } catch {
    return false;
  }
}
