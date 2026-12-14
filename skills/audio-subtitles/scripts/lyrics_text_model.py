"""
The words of a song from a second recogniser, Qwen3-ASR (open weights, Apache-2.0), laid over the
times Whisper heard them at.

Qwen3-ASR hears sung words better than Whisper, Chinese ones far better: on 10 Chinese songs of the
library it got a median 5% of the words wrong where Whisper small got 18%; on 6 English songs it
missed 21% of the words against 27%. About 10 s a song on an Apple GPU. But it
gives the text of the whole song with no times. Whisper's word times are good (a line's start is
a median 0.2 s from the singing), so its words are kept as the clock and Qwen's text is read along
them with the same code that lays a catalogue entry over a recording
(`lyrics_catalogue.read_along`). Qwen's punctuation gives the lines.

Runs with MLX, so only on Apple silicon, and only when the runtime has `mlx_audio`; the model is a
folder fetched beforehand (Studio does that from Settings). Whatever fails, Whisper's lyrics stay.
"""
from __future__ import annotations

import importlib.util
import platform
import re
import sys
import time
from pathlib import Path
from typing import Callable

import lyrics_catalogue

# Whisper's language codes, as Qwen3-ASR names them; any other is left to Qwen's own detection.
# Only the languages it was measured on: Whisper took Billie Eilish's Creep for Danish, and Qwen,
# left to itself, heard English.
LANGUAGES = {"zh": "Chinese", "yue": "Cantonese", "en": "English", "ja": "Japanese", "ko": "Korean"}
# Where a line ends in Qwen's text.
BREAKS = re.compile(r"[，。！？、；：…,.!?;:\n]+")
LONGEST = 16          # tokens (a Chinese character or a Latin word) on one line before it is cut in two
MOST_HEARD = 0.4      # share of Whisper's words that must be found in Qwen's text, or Whisper's lyrics stay
CHUNK_SECONDS = 30    # longest piece of the song the model hears at once
CHUNK_TOKENS = 400    # longest answer for one piece
REPEATS = 3           # the same piece this many times in a row is enough; more is the model going round


def available() -> bool:
    """MLX runs on Apple silicon only, and the runtime must carry mlx_audio."""
    return (
        sys.platform == "darwin" and platform.machine() == "arm64"
        and importlib.util.find_spec("mlx_audio") is not None
    )


def lines_of(text: str, convert: Callable[[str], str] = lyrics_catalogue.identity) -> list[str]:
    """
    Qwen's text cut at its punctuation; a piece longer than LONGEST tokens is cut near its middle.
    A piece said more than REPEATS times in a row is kept REPEATS times: on a quiet stretch the model
    can write the same sound over and over until its answer runs out ("oh, oh, oh, …" 200 times).
    """
    lines: list[str] = []
    recent: list[str] = []
    for piece in (part.strip() for part in BREAKS.split(text)):
        if not piece:
            continue
        same = piece.casefold()
        recent = (recent + [same])[-(REPEATS + 1):]
        if len(recent) > REPEATS and all(seen == same for seen in recent):
            continue
        stack = [piece]
        while stack:
            line = stack.pop(0)
            count = len(lyrics_catalogue.tokens(line, convert))
            if count <= LONGEST:
                lines.append(line)
                continue
            # Cut at the space nearest the middle, else between two characters at the middle.
            middle = len(line) // 2
            spaces = [index for index, char in enumerate(line) if char == " "]
            cut = min(spaces, key=lambda index: abs(index - middle)) if spaces else middle
            stack[:0] = [line[:cut].strip(), line[cut:].strip()]
    return [line for line in lines if line]


def model_name(model_path: str) -> str:
    """"mlx-community/Qwen3-ASR-1.7B-8bit" for a repository id or a folder in a Hugging Face cache."""
    if re.fullmatch(r"[\w.-]+/[\w.-]+", model_path) and not Path(model_path).exists():
        return model_path
    path = Path(model_path)
    for part in (path, *path.parents):
        if part.name.startswith("models--"):
            return part.name[len("models--"):].replace("--", "/")
    return path.name or model_path


def transcribe_text(audio_path: Path, model_path: str, language: str | None) -> str:
    from mlx_audio.stt import load

    model = load(model_path)
    # Heard as one piece, a whole song can send the model round in a loop
    # (Creep: one line, then "oh, oh, …" for 140 s). Cut into pieces of at
    # most 30 s at quiet points, each with a bounded answer, it did not.
    result = model.generate(
        str(audio_path), language=LANGUAGES.get(language or ""),
        chunk_duration=CHUNK_SECONDS, max_tokens=CHUNK_TOKENS,
    )
    return str(getattr(result, "text", "") or "").strip()


def read_over(
    observed: list[tuple[float, float, str]], text: str, convert: Callable[[str], str], duration: float | None,
) -> tuple[list[tuple[float, float, str]], dict] | None:
    """Qwen's lines placed on Whisper's words, or None when the two do not hear the same song."""
    pieces = lines_of(text, convert)
    if not pieces or not observed:
        return None
    reading, placed = lyrics_catalogue.read_along(observed, pieces, convert, duration)
    info = {
        "lines": len(pieces), "placed": len(placed), "heard_found": round(reading.heard, 3),
        "written_found": round(reading.written, 3), "anchors": reading.lines,
    }
    if reading.heard < MOST_HEARD or len(placed) < min(3, len(pieces)):
        return None
    return placed, info


def recognise(
    audio_path: Path, model_path: str, language: str | None,
    observed: list[tuple[float, float, str]], duration: float | None,
) -> tuple[list[tuple[float, float, str]], dict] | None:
    """The lines for the song and what to record about them, or None to keep Whisper's lyrics."""
    started = time.monotonic()
    text = transcribe_text(audio_path, model_path, language)
    convert = lyrics_catalogue.simplifier()
    found = read_over(observed, text, convert, duration)
    if found is None:
        print("Lyrics text model: its words do not sit on the recognised ones; keeping Whisper's lyrics.",
              file=sys.stderr)
        return None
    lines, info = found
    info.update(model=model_name(model_path), seconds=round(time.monotonic() - started, 1))
    print(f"Lyrics text model: {info['placed']} of {info['lines']} lines placed, "
          f"{info['heard_found']:.0%} of the recognised words found, {info['seconds']} s.", file=sys.stderr)
    return lines, info
