#!/usr/bin/env bash
#
# fetch-bundled-models.sh — populate `apps/desktop/vendor/` with the model
# weights that ship inside the .dmg / .nsis installer.
#
# Run this ONCE before `pnpm dist:mac` / `pnpm dist:win`. The destination
# folders are listed under `extraResources` in `apps/desktop/electron-builder.yml`
# and end up at `process.resourcesPath` inside the packaged app, where
# `apps/desktop/src/main/lib/bundledModels.ts` finds them on launch and
# seeds them into the user-data shadow folders so the desktop runs
# offline-by-default.
#
# Disk + bandwidth budget at the chosen defaults (~725 MB):
#   * Vocal separator (UVR-MDX-NET-Inst_HQ_3.onnx)        ~ 64 MB
#   * Lead-vocal separator, for "keep backing vocals"
#     (bs_roformer_karaoke_anvuew.ckpt, GPL-3.0)          ~ 195 MB
#   * Whisper transcribe (Systran/faster-whisper-small)   ~ 465 MB
#
# Override via env vars:
#   SEPARATOR_MODEL=UVR-MDX-NET-Voc_FT.onnx ./fetch-bundled-models.sh
#   WHISPER_MODEL=tiny ./fetch-bundled-models.sh
#   PYTHON=python ./fetch-bundled-models.sh        # Windows / GH Actions
#
# Requirements: a python interpreter (3.10+) reachable as `$PYTHON`
# (default `python3`) with the `huggingface_hub` package + bash. No curl.

set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)
DESKTOP_DIR=$(cd -- "$SCRIPT_DIR/.." &>/dev/null && pwd)
VENDOR_DIR="$DESKTOP_DIR/vendor"

# Pick the right python invocation: macOS / Linux usually have `python3`,
# Windows GitHub runners only register `python`. The CI workflow exports
# `PYTHON=python` explicitly; locally we fall back to `python3`.
PYTHON_BIN="${PYTHON:-python3}"
if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  echo "[fatal] '$PYTHON_BIN' not found in PATH. Export PYTHON=<your-python> and retry." >&2
  exit 1
fi

SEPARATOR_MODEL="${SEPARATOR_MODEL:-UVR-MDX-NET-Inst_HQ_3.onnx}"
WHISPER_MODEL="${WHISPER_MODEL:-small}"
WHISPER_REPO="Systran/faster-whisper-${WHISPER_MODEL}"

SEP_DIR="$VENDOR_DIR/separator-models"
WHISPER_DIR="$VENDOR_DIR/whisper-models"
WHISPER_LOCAL="$WHISPER_DIR/$WHISPER_MODEL"

mkdir -p "$SEP_DIR" "$WHISPER_LOCAL"

# ----- 1. Vocal separator (audio-separator picks it up via --model_file_dir) -----
SEP_TARGET="$SEP_DIR/$SEPARATOR_MODEL"
if [[ -f "$SEP_TARGET" ]]; then
  echo "[separator] $SEPARATOR_MODEL already present in $SEP_DIR — skipping"
else
  echo "[separator] Fetching $SEPARATOR_MODEL from HuggingFace…"
  # The separator weights are hosted under github + a HF mirror; pull
  # from HF Hub via huggingface_hub so the script Just Works for users
  # who already have a token set in their shell.
  SEP_DIR="$SEP_DIR" SEPARATOR_MODEL="$SEPARATOR_MODEL" "$PYTHON_BIN" - <<'PY'
from huggingface_hub import hf_hub_download
import os
import shutil

dst_dir = os.environ["SEP_DIR"]
filename = os.environ["SEPARATOR_MODEL"]
# These models live under `seanghay/uvr_models` (a community mirror that
# tracks the upstream UVR catalogue).
local_path = hf_hub_download(
    repo_id="seanghay/uvr_models",
    filename=filename,
    cache_dir=os.path.join(dst_dir, ".hf-tmp"),
)
final = os.path.join(dst_dir, filename)
shutil.copy2(local_path, final)
shutil.rmtree(os.path.join(dst_dir, ".hf-tmp"), ignore_errors=True)
print(f"[separator] Wrote {final}")
PY
fi

# The model behind "keep backing vocals" and its config. Both come from the
# audio-separator project's release and are checked against a pinned SHA-256,
# so the installer never carries a file other than the one that was tested.
SEP_DIR="$SEP_DIR" "$PYTHON_BIN" - <<'PY'
import hashlib
import os
from pathlib import Path
from urllib.request import urlopen

base = "https://github.com/nomadkaraoke/python-audio-separator/releases/download/model-configs"
files = {
    "bs_roformer_karaoke_anvuew.ckpt": "206d04757cb5f75ca3b55f8a0a48f5c26aa2351d4ff3c7adbfc9affa30ea3ae4",
    "config_bs_roformer_karaoke_anvuew.yaml": "5cb3f127ecbc6a8e37f31ea7e05f60f360a44da43e857bde805b7b68558f6338",
}


def digest(path):
    found = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            found.update(block)
    return found.hexdigest()


for filename, expected in files.items():
    target = Path(os.environ["SEP_DIR"]) / filename
    if target.exists() and digest(target) == expected:
        print(f"[separator] {filename} already present — skipping")
        continue
    temporary = target.with_suffix(target.suffix + ".tmp")
    with urlopen(f"{base}/{filename}", timeout=120) as response, temporary.open("wb") as out:
        for block in iter(lambda: response.read(1024 * 1024), b""):
            out.write(block)
    if digest(temporary) != expected:
        temporary.unlink()
        raise SystemExit(f"[fatal] {filename} does not match its pinned SHA-256")
    temporary.replace(target)
    print(f"[separator] Wrote {target}")
PY

# UVR also needs its catalog and architecture parameters, even when weights exist.
SEP_DIR="$SEP_DIR" "$PYTHON_BIN" - <<'PY'
import json
import os
from pathlib import Path
from urllib.request import urlopen

base = "https://raw.githubusercontent.com/TRvlvr/application_data/main"
sources = {
    "download_checks.json": "filelists/download_checks.json",
    "vr_model_data.json": "vr_model_data/model_data_new.json",
    "mdx_model_data.json": "mdx_model_data/model_data_new.json",
}
for filename, source in sources.items():
    target = Path(os.environ["SEP_DIR"]) / filename
    if target.exists():
        json.loads(target.read_text(encoding="utf-8"))
        continue
    with urlopen(f"{base}/{source}", timeout=60) as response:
        data = response.read()
    json.loads(data)
    temporary = target.with_suffix(".tmp")
    temporary.write_bytes(data)
    temporary.replace(target)
    print(f"[separator] Bundled metadata: {filename}")
PY

# ----- 2. Whisper model (read directly; no duplicate HF blob cache) -----
if [[ -f "$WHISPER_LOCAL/model.bin" && -f "$WHISPER_LOCAL/config.json" ]]; then
  echo "[whisper] $WHISPER_REPO model already present — skipping"
else
  echo "[whisper] Fetching $WHISPER_REPO into a direct model directory…"
  WHISPER_REPO="$WHISPER_REPO" WHISPER_LOCAL="$WHISPER_LOCAL" "$PYTHON_BIN" - <<'PY'
from huggingface_hub import snapshot_download
import os
import shutil

repo = os.environ["WHISPER_REPO"]
target = os.environ["WHISPER_LOCAL"]
snapshot_download(
    repo_id=repo,
    local_dir=target,
    allow_patterns=[
        "config.json",
        "preprocessor_config.json",
        "model.bin",
        "tokenizer.json",
        "vocabulary.*",
    ],
)
# `local_dir` metadata is useful to the downloader but not to the runtime.
shutil.rmtree(os.path.join(target, ".cache"), ignore_errors=True)
print(f"[whisper] Wrote direct model under {target}")
PY
fi

# ----- Summary -----
echo ""
echo "Bundled model summary:"
du -sh "$SEP_DIR" "$WHISPER_DIR" 2>/dev/null || true
echo ""
echo "Now run:"
echo "  pnpm --filter @vocalflow/desktop dist:mac"
echo "  pnpm --filter @vocalflow/desktop dist:win"
