#!/usr/bin/env bash
#
# Install VocalFlow's default processing stack directly into the relocatable
# Python runtime that ships in the Electron and native macOS installers.
# A release built after this step can search/download media, separate vocals,
# and transcribe with the bundled small model without pip or Homebrew.

set -euo pipefail
export PYTHONNOUSERSITE=1
export PYTHONDONTWRITEBYTECODE=1
export PIP_DISABLE_PIP_VERSION_CHECK=1

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
desktop_dir="$(cd -- "$script_dir/.." &>/dev/null && pwd)"
runtime_root="${RUNTIME_ROOT:-$desktop_dir/vendor/python-runtime}"

python_bin="${PYTHON_BIN:-}"
if [[ -z "$python_bin" ]]; then
  for candidate in \
    "$runtime_root/python/bin/python3" \
    "$runtime_root/python/bin/python" \
    "$runtime_root/python/python.exe"; do
    if [[ -x "$candidate" || -f "$candidate" ]]; then
      python_bin="$candidate"
      break
    fi
  done
fi

if [[ -z "$python_bin" ]]; then
  echo "[fatal] No standalone Python executable was found under $runtime_root." >&2
  exit 1
fi

echo "[runtime] Python: $python_bin"
node "$script_dir/bundle-node-runtime.mjs" "$python_bin"
"$python_bin" -m ensurepip --upgrade
"$python_bin" -m pip install --upgrade pip wheel setuptools
"$python_bin" -m pip install --upgrade \
  "yt-dlp[default]==2026.8.19" \
  "faster-whisper==1.2.1" \
  "audio-separator[cpu]==0.47.0" \
  "zhconv==1.4.3" \
  "audioread==3.1.0"

# The sharper lyrics recogniser (Qwen3-ASR, chosen in Settings → 歌词识别) runs on MLX, which exists
# only for Apple silicon. It brings transformers and moves huggingface_hub to 2.x and tokenizers
# up a patch; faster-whisper and audio-separator were checked against those on 2026-12-11.
# About 0.4 GB more on disk. Other machines do without it and Settings does not offer it there.
if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
  "$python_bin" -m pip install --upgrade \
    "mlx==0.32.5" \
    "mlx-audio==0.6.10" \
    "transformers==5.27.0"
fi

# Wheels include development headers and bytecode caches that are not used by
# VocalFlow at runtime. Removing them keeps the installer smaller and avoids
# macOS code-signing exhausting its per-process file descriptor budget.
site_packages="$("$python_bin" - <<'PY'
import site

print(site.getsitepackages()[0])
PY
)"
rm -rf \
  "$site_packages/torch/include" \
  "$site_packages/torch/share/cmake" \
  "$site_packages/torchvision/include"
find "$site_packages" -type d -name __pycache__ -prune -exec rm -rf {} +
find "$site_packages" -type f \( -name '*.pyc' -o -name '*.pyo' \) -delete

# Bytecode for what a job imports, in a form that stays valid after electron-builder has
# changed the files' times and is never rewritten inside the signed app (see the script).
"$python_bin" -s "$script_dir/compile-bundled-runtime.py"

"$python_bin" - <<'PY'
import importlib.util
import sys
from audio_separator.separator import Separator
from faster_whisper import WhisperModel
import yt_dlp_ejs

required = ("yt_dlp", "faster_whisper", "audio_separator", "zhconv")
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit(f"Bundled runtime verification failed: {', '.join(missing)}")
print(f"[runtime] Verified Python {sys.version.split()[0]} with {len(required)} required packages.")
PY

if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
  "$python_bin" -c "from mlx_audio.stt import load; import mlx.core" \
    || { echo "[fatal] mlx-audio does not import; the sharper lyrics recogniser would be missing." >&2; exit 1; }
  echo "[runtime] Verified mlx-audio for the sharper lyrics recogniser."
fi

echo "[runtime] Packaged size: $(du -sh "$runtime_root" | cut -f1)"
