"""Write bytecode for the bundled Python runtime that stays valid inside the signed app.

electron-builder does not keep file times when it copies the runtime into the app, so an
ordinary (timestamp-checked) .pyc no longer matches its source there: Python ignores it,
compiles the module again at every start (about 2 s more for each job), and rewrites the
.pyc if it may write, which breaks the app's code seal. An unchecked-hash .pyc is used
whatever the source's time and is never rewritten.

Only what a job imports is compiled: the whole of site-packages would add about 17,000
files. Everything else still runs from source, as before. Run with the runtime's own
interpreter, after site-packages has been cleared of .pyc:

    <runtime>/python/bin/python3 -s compile-bundled-runtime.py

Because the source is never checked, an edit to a .py in the runtime has no effect until
this is run again (or the .pyc is deleted).
"""

from __future__ import annotations

import importlib
import importlib.machinery
import importlib.util
import os
import platform
import py_compile
import sys
import sysconfig

# Entry points of a job: download (`python -m yt_dlp`), separation
# (`audio_separator.utils.cli`), recognition, and the Qwen lyrics model on Apple silicon.
ENTRY_MODULES = [
    "yt_dlp",
    "yt_dlp.extractor.youtube",
    "yt_dlp.extractor.bilibili",
    "yt_dlp.downloader",
    "yt_dlp.postprocessor",
    "yt_dlp_ejs",
    "audio_separator.utils.cli",
    "audio_separator.separator",
    "audio_separator.separator.architectures.mdx_separator",
    "audio_separator.separator.architectures.mdxc_separator",
    "faster_whisper",
    "faster_whisper.audio",
    "faster_whisper.vad",
    "zhconv",
]
# Packages started with `python -m`: their __main__.py runs as a script, not as an import.
RUN_AS_MAIN = ["yt_dlp"]
APPLE_SILICON_MODULES = [
    "mlx.core",
    "mlx_audio.stt",
    "mlx_audio.stt.models.qwen3_asr",
]


def main() -> int:
    sys.pycache_prefix = None  # write next to the source, where the app will look
    lib_dir = os.path.realpath(sysconfig.get_paths()["stdlib"])

    # Every source file the imports look at, including optional modules that are found but
    # fail to import (socks, http2, trio support): Python writes their .pyc before running
    # them, and they are gone from sys.modules afterwards.
    sources = set()
    find_spec = importlib.machinery.PathFinder.find_spec

    def recording_find_spec(name, path=None, target=None):
        spec = find_spec(name, path, target)
        origin = getattr(spec, "origin", None)
        if origin and origin.endswith(".py"):
            sources.add(os.path.realpath(origin))
        return spec

    importlib.machinery.PathFinder.find_spec = staticmethod(recording_find_spec)

    wanted = list(ENTRY_MODULES)
    if sys.platform == "darwin" and platform.machine() == "arm64":
        wanted += APPLE_SILICON_MODULES
    missing = []
    for name in wanted:
        try:
            importlib.import_module(name)
        except Exception as error:  # noqa: BLE001 - report every module that does not import
            missing.append(f"{name} ({type(error).__name__}: {error})")
    importlib.machinery.PathFinder.find_spec = find_spec
    if missing:
        print("[fatal] These modules do not import:\n  " + "\n  ".join(missing), file=sys.stderr)
        return 1

    for package in RUN_AS_MAIN:
        spec = importlib.util.find_spec(f"{package}.__main__")
        if spec and spec.origin:
            sources.add(os.path.realpath(spec.origin))

    for module in list(sys.modules.values()):
        path = getattr(module, "__file__", None)
        if path and path.endswith(".py"):
            sources.add(os.path.realpath(path))

    # Bytecode the runtime came with (the standard library's) is converted as well, so no
    # timestamp-checked .pyc is left to be rewritten inside the app.
    for root, dirs, files in os.walk(lib_dir):
        if os.path.basename(root) != "__pycache__":
            continue
        for name in files:
            if not name.endswith(".pyc"):
                continue
            try:
                source = importlib.util.source_from_cache(os.path.join(root, name))
            except ValueError:
                continue
            if os.path.exists(source):
                sources.add(os.path.realpath(source))

    compiled = failed = 0
    for source in sorted(sources):
        if not source.startswith(lib_dir + os.sep):
            continue
        try:
            py_compile.compile(
                source,
                cfile=importlib.util.cache_from_source(source),
                doraise=True,
                invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH,
            )
            compiled += 1
        except (py_compile.PyCompileError, OSError) as error:
            failed += 1
            print(f"[runtime] Not compiled: {source}: {error}", file=sys.stderr)

    print(f"[runtime] Wrote {compiled} unchecked-hash .pyc files ({failed} not compiled).")
    return 0


if __name__ == "__main__":
    # The imported libraries may leave threads behind; leave without waiting for them.
    code = main()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)
