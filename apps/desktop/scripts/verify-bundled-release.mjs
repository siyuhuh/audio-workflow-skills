#!/usr/bin/env node

import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { execFileSync } from "node:child_process";

const MIN_SEPARATOR_BYTES = 50 * 1024 * 1024;
const MIN_WHISPER_BYTES = 400 * 1024 * 1024;
const MAX_SCAN_DEPTH = 6;

function findResourceRoots(root, depth = 0) {
  if (depth > MAX_SCAN_DEPTH || !existsSync(root)) {
    return [];
  }

  const basename = path.basename(root).toLowerCase();
  if (basename === "resources" && existsSync(path.join(root, "audio-subtitles"))) {
    return [root];
  }

  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => findResourceRoots(path.join(root, entry.name), depth + 1));
}

function firstExisting(root, relativePaths) {
  return relativePaths
    .map((relativePath) => path.join(root, relativePath))
    .find((candidate) => existsSync(candidate));
}

function requireFile(root, relativePath, minimumBytes = 1) {
  const target = path.join(root, relativePath);
  if (!existsSync(target)) {
    throw new Error(`Missing bundled file: ${target}`);
  }
  const bytes = statSync(target).size;
  if (bytes < minimumBytes) {
    throw new Error(
      `Bundled file is unexpectedly small: ${target} (${bytes} bytes, expected at least ${minimumBytes})`
    );
  }
  return { target, bytes };
}

// Every .pyc in the runtime must be unchecked-hash (flags 1, written by
// compile-bundled-runtime.py). A timestamp-checked one no longer matches its source once
// electron-builder has changed the files' times, so Python ignores it and, if it may write,
// rewrites it inside the signed app, which breaks the code seal (dev.5, 2026-12-11).
function checkBytecode(runtimeRoot) {
  let total = 0;
  const stale = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(target);
      } else if (entry.isFile() && entry.name.endsWith(".pyc")) {
        total += 1;
        const header = Buffer.alloc(8);
        const fd = openSync(target, "r");
        try {
          readSync(fd, header, 0, 8, 0);
        } finally {
          closeSync(fd);
        }
        if (header.readUInt32LE(4) !== 1) stale.push(target);
      }
    }
  };
  walk(runtimeRoot);
  if (stale.length > 0) {
    throw new Error(
      `${stale.length} of ${total} .pyc files in ${runtimeRoot} are checked against their source ` +
        `(run scripts/compile-bundled-runtime.py on the runtime before packaging), e.g. ${stale[0]}`
    );
  }
  return total;
}

function requireOneOf(root, relativePaths) {
  const target = firstExisting(root, relativePaths);
  if (!target) {
    throw new Error(
      `Missing bundled executable under ${root}; expected one of: ${relativePaths.join(", ")}`
    );
  }
  return target;
}

const scanRoot = path.resolve(process.argv[2] ?? "release");
const resourceRoots = findResourceRoots(scanRoot);

if (resourceRoots.length === 0) {
  throw new Error(`Could not find a packaged Resources directory under ${scanRoot}`);
}

for (const resources of resourceRoots) {
  const separator = requireFile(
    resources,
    path.join("separator-models", "UVR-MDX-NET-Inst_HQ_3.onnx"),
    MIN_SEPARATOR_BYTES
  );
  // "Keep backing vocals" needs its model and the config beside it.
  requireFile(resources, path.join("separator-models", "bs_roformer_karaoke_anvuew.ckpt"), 150 * 1024 * 1024);
  requireFile(resources, path.join("separator-models", "config_bs_roformer_karaoke_anvuew.yaml"));
  const whisper = requireFile(
    resources,
    path.join("whisper-models", "small", "model.bin"),
    MIN_WHISPER_BYTES
  );
  requireFile(resources, path.join("whisper-models", "small", "config.json"));
  for (const metadata of ["download_checks.json", "vr_model_data.json", "mdx_model_data.json"]) {
    requireFile(resources, path.join("separator-models", metadata));
  }
  requireFile(resources, path.join("audio-subtitles", "scripts", "generate_subtitles.py"));
  const python = requireOneOf(resources, [
    path.join("python-runtime", "python", "bin", "python3"),
    path.join("python-runtime", "python", "bin", "python"),
    path.join("python-runtime", "python", "python.exe")
  ]);
  const ffmpeg = requireOneOf(resources, [
    path.join("ffmpeg-static", "ffmpeg"),
    path.join("ffmpeg-static", "ffmpeg.exe"),
    path.join("bin", "ffmpeg")
  ]);
  const node = requireOneOf(path.dirname(python), ["node", "node.exe"]);
  const version = execFileSync(node, ["--version"], { encoding: "utf8", timeout: 15000 }).trim();
  if (Number(version.replace(/^v/, "").split(".")[0]) < 22) throw new Error("Bundled Node must be 22+");
  execFileSync(python, ["-s", "-c", "import yt_dlp; import yt_dlp_ejs; from faster_whisper import WhisperModel; from audio_separator.separator import Separator; import zhconv"], {
    env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" }, timeout: 120000, stdio: "pipe"
  });
  // An Apple-silicon build carries MLX for the sharper lyrics recogniser (Settings → 歌词识别).
  const machine = execFileSync(python, ["-s", "-c", "import platform, sys; print(sys.platform, platform.machine())"], {
    env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8", timeout: 15000
  }).trim();
  if (machine === "darwin arm64") {
    execFileSync(python, ["-s", "-c", "from mlx_audio.stt import load; import mlx.core"], {
      env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" }, timeout: 120000, stdio: "pipe"
    });
  }

  const bytecode = checkBytecode(path.join(resources, "python-runtime"));

  console.log(`Verified bundle contents (processing smoke test still required): ${resources}`);
  console.log(`  separator: ${separator.bytes} bytes`);
  console.log(`  whisper:   ${whisper.bytes} bytes`);
  console.log(`  python:    ${python}`);
  console.log(`  ffmpeg:    ${ffmpeg}`);
  console.log(`  bytecode:  ${bytecode} unchecked-hash .pyc files`);
}
