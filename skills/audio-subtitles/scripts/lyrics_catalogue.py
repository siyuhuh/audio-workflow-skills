"""
Lyrics from a public catalogue of synced lyrics (LRCLIB), for a song whose words were recognised
from the audio.

Recognition hears the timing well and the words badly; the catalogue has the words as written and
the timing of one particular recording. So a catalogue entry is used only when the recording here
supports it: the recognised words must be found in it, in order, and the places where they are
found must all sit the same distance from the catalogue's times. That distance is the one shift
applied to every line. An entry for another song, or for a recording with other timing (a concert,
an edit), fails one of the two and the recognised lyrics are kept.

Nothing here touches the audio. The catalogue is asked by song name and artist, which it therefore
learns; the caller decides whether to ask.
"""

from __future__ import annotations

import json
import re
import statistics
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Callable, Iterable

API = "https://lrclib.net/api/search"
CLIENT = "karaoke-lyrics-lookup/1.0"  # the catalogue asks clients to name themselves; no contact details
TIMEOUT = 6.0          # seconds for one request
MOST_QUERIES = 6       # questions asked for one song
MOST_ENTRIES = 30      # entries tried against the recording
MIN_ANCHORS = 6        # lines that must be found in the recording
MIN_LIKENESS = 0.3     # share of words common to both, in order; recognition of singing is rough
MIN_AGREEMENT = 0.7    # share of found lines that sit within NEAR of the common shift
MIN_PART_AGREEMENT = 0.5  # the same, for each third of the song: an edit fits at one end only
NEAR = 1.2             # seconds
MOST_SHIFT = 90.0      # an MV may open with a long scene; more than this is another recording
HEAD_ROOM = 10.0       # a line this long before the first one heard is a heading (song - artist), not sung

# Words in a video's title that are not the song or the artist.
NOISE = re.compile(
    r"official|music\s*video|lyrics?\s*video|lyrics?|audio|video|\bmv\b|\bhd\b|\bhq\b|\b4k\b|\b1080p\b|hi-?res|"
    r"官方|完整版|高清|超清|无损|無損|音质|音質|歌词版|歌詞版|动态歌词|動態歌詞|歌词|歌詞|字幕|拼音|伴奏版|伴奏|纯享|純享|"
    r"经典老歌|經典老歌|经典|經典|老歌|好听|好聽|录音棚|錄音棚|大声听|百万豪装|ktv",
    re.I,
)
QUOTED = re.compile(r"[《「『“\"]([^》」』”\"]{1,40})[》」』”\"]")
BRACKETED = re.compile(r"[\(（\[【〔][^\)）\]】〕]*[\)）\]】〕]")
TIME_TAG = re.compile(r"\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]")
# One token: a CJK character, a kana, a Hangul syllable, or a run of Latin letters and digits.
TOKEN = re.compile(r"[㐀-鿿豈-﫿]|[぀-ヿ]|[가-힯]|[a-z0-9]+(?:'[a-z]+)?")


@dataclass
class Line:
    start: float
    text: str


@dataclass
class Fit:
    """How a catalogue entry sits on the recording."""
    likeness: float    # 0..1, words common to both in order
    anchors: int       # catalogue lines found in the recording
    agreement: float   # 0..1, share of those within NEAR of `shift`
    shift: float       # seconds to add to the catalogue's times
    weakest: float = 0.0  # the agreement of the worst third of the song
    first: float = 0.0    # the catalogue's time of the first line found in the recording

    @property
    def good(self) -> bool:
        return (
            self.anchors >= MIN_ANCHORS and self.likeness >= MIN_LIKENESS
            and self.agreement >= MIN_AGREEMENT and self.weakest >= MIN_PART_AGREEMENT
            and abs(self.shift) <= MOST_SHIFT
        )


def identity(text: str) -> str:
    return text


def simplifier() -> Callable[[str], str]:
    """Traditional to Simplified for comparing; without a converter the text is compared as it is."""
    try:
        import zhconv

        return lambda text: zhconv.convert(text, "zh-cn")
    except ImportError:
        pass
    try:
        from opencc import OpenCC

        return OpenCC("t2s").convert
    except ImportError:
        return identity


def strip_file_parts(title: str) -> str:
    """A media file's name without the id in brackets and what a separator appended."""
    title = re.sub(r"_\((?:Vocals|Instrumental)\).*$", "", title)
    title = re.sub(r"\.(?:preview|transcribe)$", "", title)
    return re.sub(r"\s*\[[A-Za-z0-9_-]{6,20}\]\s*$", "", title).strip()


def without_brackets(text: str) -> str:
    """`text` without what stands in brackets, nested ones included."""
    before = None
    while before != text:
        before = text
        text = BRACKETED.sub(" ", text)
    return re.sub(r"[\(（\[【〔\)）\]】〕]", " ", text)


def tidy(text: str) -> str:
    text = NOISE.sub(" ", without_brackets(text))
    return re.sub(r"[\s,，、。!！?？~～|｜:：;；·•\-–—_/\\+#*⧸]+", " ", text).strip()


def spellings(name: str) -> list[str]:
    """
    The ways a name may stand in the catalogue. A title often gives both scripts (陶喆 David Tao,
    天天 Close To You) where the catalogue has one; the Chinese one is tried first.
    """
    han = " ".join(re.findall(r"[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+", name))
    latin = " ".join(re.findall(r"[A-Za-z][A-Za-z0-9'.&]*", name))
    out: list[str] = []
    for spelling in (han, name, latin):
        if spelling and spelling not in out:
            out.append(spelling)
    return out if han and latin else [name]


def song_queries(title: str) -> list[dict]:
    """
    What to ask the catalogue for a video titled `title`, the likeliest first. A title names the
    song in quotes (陈奕迅《圣诞结》), as "artist - song" in either order, as two words, or in
    brackets (張震嶽【路口】). Which reading is right is not known here: every entry the catalogue
    returns is laid over the recording, and that decides.
    """
    title = strip_file_parts(title)
    pairs: list[tuple[str, str]] = []   # (song, artist); an empty artist asks by song alone

    def add(track: str, artist: str = "") -> None:
        track, artist = track.strip(), artist.strip()
        if track and len(track) <= 40 and len(artist) <= 24 and (track, artist) not in pairs:
            pairs.append((track, artist))

    def by_quotes() -> None:
        track = tidy(quoted.group(1))
        # The artist usually stands right before the quotes, after the last comma; else right after them.
        before = tidy(re.split(r"[,，。!！?？|｜:：;；]", title[: quoted.start()])[-1]).split(" ")
        after = tidy(title[quoted.end():]).split(" ")
        artist = before[0] if before[0] else after[0]
        for name in spellings(track):
            if artist:
                add(name, spellings(artist)[0])
            add(name)

    def by_parts() -> None:
        if len(parts) >= 2:
            for track, artist in ((parts[1], parts[0]), (parts[0], parts[1])):
                for name in spellings(track)[:2]:
                    add(name, spellings(artist)[0])

    quoted = QUOTED.search(title)
    # "artist - song", "song - artist", "song artist"; quoted words there are a line of the lyrics.
    parts = [tidy(QUOTED.sub(" ", part)) for part in re.split(r"\s+[-–—]\s+|\s*[|｜]\s*|(?<=[^\x00-\x7f])-(?=[^\x00-\x7f])", title)]
    parts = [part for index, part in enumerate(parts) if part and (index == 0 or part != parts[index - 1])]
    if len(parts) == 1 and len(parts[0].split(" ")) == 2 and not quoted:
        parts = parts[0].split(" ")
    # 《》 always holds the song's name. Other quotes may hold a line of it, so a title that also
    # reads as "artist - song" is asked that way first.
    if quoted and (quoted.group(0)[0] == "《" or len(parts) < 2):
        by_quotes()
        by_parts()
    else:
        by_parts()
        if quoted:
            by_quotes()
    # A name in brackets, when it is not one of the usual labels.
    for inner in re.findall(r"[\[【]([^\]】]{2,30})[\]】]", title):
        name = tidy(inner)
        if name and not name.isdigit():
            add(spellings(name)[0], spellings(parts[0])[0] if parts and not quoted else "")
    queries = [{"track_name": track, "artist_name": artist} if artist else {"track_name": track} for track, artist in pairs[:MOST_QUERIES]]
    plain = tidy(title)
    if plain and not quoted:
        queries.append({"q": plain[:80]})
    return queries


def ask(query: dict, opener: Callable[..., object] = urllib.request.urlopen) -> list[dict]:
    """The catalogue's entries for one query; an empty list when it cannot be reached."""
    request = urllib.request.Request(
        API + "?" + urllib.parse.urlencode(query), headers={"User-Agent": CLIENT, "Accept": "application/json"}
    )
    try:
        with opener(request, timeout=TIMEOUT) as response:
            rows = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return []
    return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []


def parse_lrc(text: str) -> list[Line]:
    """Lines of an .lrc text in time order. A line without words is kept: it ends the line before it."""
    lines: list[Line] = []
    for raw in (text or "").splitlines():
        tags = TIME_TAG.findall(raw)
        if not tags:
            continue
        words = TIME_TAG.sub("", raw).strip()
        for minutes, seconds in tags:
            lines.append(Line(int(minutes) * 60 + float(seconds.replace(":", ".")), words))
    return sorted(lines, key=lambda line: line.start)


def tokens(text: str, convert: Callable[[str], str] = identity) -> list[str]:
    return TOKEN.findall(convert(text).lower())


def credit(text: str) -> bool:
    """A line that names who wrote or played the song, not one that is sung."""
    return bool(re.match(r"\s*(作词|作詞|作曲|编曲|編曲|词|詞|曲|制作人|製作人|监制|監製|演唱|原唱|和声|和聲|吉他|贝斯|鼓|混音|录音|錄音|母带|母帶|出品|发行|發行|OP|SP|ISRC|Lyrics|Composer|Written|Produced|Arranged)\s*(by)?\s*[:：]", text, re.I))


def timed_tokens(lines: Iterable[tuple[float, float, str]], convert: Callable[[str], str]) -> tuple[list[str], list[float]]:
    """Every token of the recognised lines with the moment it is sung, spread evenly over its line."""
    words: list[str] = []
    times: list[float] = []
    for start, end, text in lines:
        found = tokens(text, convert)
        span = max(end - start, 0.0)
        for index, word in enumerate(found):
            words.append(word)
            times.append(start + span * index / len(found))
    return words, times


def fit(observed: list[tuple[float, float, str]], entry: list[Line], convert: Callable[[str], str] = identity) -> Fit:
    """
    Lays the catalogue's lines over the recognised ones. `observed` is (start, end, text) for each
    recognised line. The words common to both, in order, are the anchors: for every catalogue line
    with an anchor near its beginning, the moment that word was heard gives the moment the line
    begins in this recording, and its distance from the catalogue's time is one vote for the shift.
    """
    heard, heard_at = timed_tokens(observed, convert)
    written: list[str] = []
    line_of: list[int] = []      # the catalogue line each written token is in
    place_in: list[int] = []     # and its position in that line
    sung = [line for line in entry if line.text and not credit(line.text)]
    for number, line in enumerate(sung):
        for place, word in enumerate(tokens(line.text, convert)):
            written.append(word)
            line_of.append(number)
            place_in.append(place)
    if not heard or not written:
        return Fit(0.0, 0, 0.0, 0.0)
    matcher = SequenceMatcher(None, written, heard, autojunk=False)
    blocks = [block for block in matcher.get_matching_blocks() if block.size]
    common = sum(block.size for block in blocks)
    likeness = 2.0 * common / (len(written) + len(heard))
    # How long one token takes in this recording, to step back from an anchor to its line's start.
    gaps = [later - earlier for earlier, later in zip(heard_at, heard_at[1:]) if 0.05 < later - earlier < 1.5]
    pace = statistics.median(gaps) if gaps else 0.35
    votes: dict[int, float] = {}
    for block in blocks:
        for step in range(block.size):
            at = block.a + step
            line = line_of[at]
            # Only the first anchor of a line, and only when it is near the line's start: further
            # in, the even spread over a recognised line is too rough a clock.
            if line in votes or place_in[at] > 3:
                continue
            votes[line] = heard_at[block.b + step] - place_in[at] * pace - sung[line].start
    if not votes:
        return Fit(likeness, 0, 0.0, 0.0)
    shift = statistics.median(votes.values())
    # The shift is taken again from the votes that agree, so a few stray ones do not pull it.
    agreed = [vote for vote in votes.values() if abs(vote - shift) <= NEAR]
    shift = statistics.median(agreed) if agreed else shift
    ordered = [abs(votes[line] - shift) <= NEAR for line in sorted(votes)]
    # A recording cut differently from the catalogue's (a verse dropped, a longer bridge) fits in
    # one part and is off in another: each third of the song has to agree by itself.
    third = max(len(ordered) // 3, 1)
    parts = [ordered[:third], ordered[third: 2 * third], ordered[2 * third:]] if len(ordered) >= 9 else [ordered]
    weakest = min(sum(part) / len(part) for part in parts if part)
    return Fit(likeness, len(votes), sum(ordered) / len(ordered), shift, weakest, sung[min(votes)].start)


def shifted(entry: list[Line], shift: float, duration: float | None, first: float = 0.0) -> list[tuple[float, float, str]]:
    """
    The catalogue's sung lines as (start, end, text) on this recording's clock. `first` is the
    catalogue's time of the first line that was heard: entries often open with the song's name at
    0:00, which would sit on the screen through the intro and stop it from being skipped.
    """
    out: list[tuple[float, float, str]] = []
    for index, line in enumerate(entry):
        if not line.text or credit(line.text) or line.start < first - HEAD_ROOM:
            continue
        start = line.start + shift
        if start < -0.5 or (duration and start > duration):
            continue
        following = entry[index + 1].start + shift if index + 1 < len(entry) else start + 6.0
        # A line holds until the next one, but not through a long break.
        end = min(following, start + 12.0)
        if duration:
            end = min(end, duration)
        out.append((max(start, 0.0), max(end, max(start, 0.0) + 0.5), line.text))
    return out


def find(
    title: str,
    observed: list[tuple[float, float, str]],
    duration: float | None = None,
    convert: Callable[[str], str] | None = None,
    opener: Callable[..., object] = urllib.request.urlopen,
    log: Callable[[str], None] = lambda message: print(message, file=sys.stderr),
) -> tuple[list[tuple[float, float, str]], dict] | None:
    """
    The catalogue's lyrics for the song in `title`, on this recording's clock, with what was found
    out about them; None when the catalogue has nothing that this recording supports.
    """
    convert = convert or simplifier()
    seen: set[object] = set()
    best: tuple[Fit, dict, list[Line]] | None = None
    tried = 0
    for query in song_queries(title):
        for row in ask(query, opener):
            key = row.get("id") or row.get("syncedLyrics")
            if key in seen or not row.get("syncedLyrics"):
                continue
            seen.add(key)
            if tried >= MOST_ENTRIES:
                break
            tried += 1
            entry = parse_lrc(row["syncedLyrics"])
            result = fit(observed, entry, convert)
            if result.good and (best is None or (result.agreement, result.likeness) > (best[0].agreement, best[0].likeness)):
                best = (result, row, entry)
        # A good entry from the more exact question is not second-guessed with a vaguer one.
        if best is not None:
            break
    if best is None:
        log(f"Lyrics catalogue: nothing that fits this recording ({tried} entries tried).")
        return None
    result, row, entry = best
    lines = shifted(entry, result.shift, duration, result.first)
    if len(lines) < MIN_ANCHORS:
        return None
    info = {
        "provider": "lrclib",
        "id": row.get("id"),
        "track": row.get("trackName"),
        "artist": row.get("artistName"),
        "shift_seconds": round(result.shift, 2),
        "likeness": round(result.likeness, 2),
        "agreement": round(result.agreement, 2),
        "weakest_part": round(result.weakest, 2),
        "anchors": result.anchors,
    }
    log(
        f"Lyrics catalogue: {info['track']!r} by {info['artist']!r}, shift {info['shift_seconds']:+.2f}s, "
        f"{result.anchors} lines found, {round(result.agreement * 100)}% agree, likeness {info['likeness']}."
    )
    return lines, info


def render_lrc(lines: list[tuple[float, float, str]]) -> str:
    out = []
    for start, _, text in lines:
        minutes, seconds = divmod(max(start, 0.0), 60)
        out.append(f"[{int(minutes):02d}:{seconds:05.2f}]{text}")
    return "\n".join(out) + "\n"


MEDIA_ID = re.compile(r"\[([A-Za-z0-9_-]{6,20})\]")
LYRIC_SUFFIXES = (".json", ".ass", ".lrc")
MEDIA_SUFFIXES = (".wav", ".mp3", ".m4a", ".flac", ".mp4", ".webm", ".mkv", ".mov")


def library_songs(root, skip=None) -> dict[str, dict]:
    """The songs of a library folder by the id in their file names: their lyric files and a title."""
    import os
    from pathlib import Path

    songs: dict[str, dict] = {}
    for folder, dirs, names in os.walk(root):
        dirs[:] = [name for name in dirs if not name.startswith(".") and (skip is None or Path(folder, name) != skip)]
        for name in names:
            found = MEDIA_ID.search(name)
            if name.startswith(".") or ".transcribe." in name or not found:
                continue
            song = songs.setdefault(found.group(1), {"lyrics": [], "title": ""})
            path = Path(folder, name)
            suffix = path.suffix.lower()
            if suffix in LYRIC_SUFFIXES:
                song["lyrics"].append(path)
            elif suffix in MEDIA_SUFFIXES and (not song["title"] or "(" not in name):
                song["title"] = strip_file_parts(path.stem)
    for song in songs.values():
        song["title"] = song["title"] or (strip_file_parts(song["lyrics"][0].stem) if song["lyrics"] else "")
    return songs


def heard_in(path) -> list[tuple[float, float, str]]:
    """What recognition heard, from a lyric file the pipeline wrote: words with their times when it has them."""
    if path.suffix.lower() == ".json":
        try:
            cues = json.loads(path.read_text(encoding="utf-8")).get("cues") or []
        except (OSError, ValueError, AttributeError):
            return []
        if cues and all(cue.get("words") for cue in cues):
            return [(float(word["start"]), float(word["end"]), str(word.get("text") or "")) for cue in cues for word in cue["words"]]
        return [(float(cue["start"]), float(cue["end"]), str(cue.get("text") or "")) for cue in cues if cue.get("text")]
    if path.suffix.lower() == ".lrc":
        lines = [line for line in parse_lrc(path.read_text(encoding="utf-8", errors="replace")) if line.text]
        return [
            (line.start, min(following.start, line.start + 8.0), line.text)
            for line, following in zip(lines, lines[1:] + [Line(lines[-1].start + 5.0, "")])
        ] if lines else []
    return []


def worded(path) -> bool:
    """A .json lyric file in which every line carries its words with their times."""
    if path.suffix.lower() != ".json":
        return False
    try:
        cues = json.loads(path.read_text(encoding="utf-8")).get("cues") or []
    except (OSError, ValueError, AttributeError):
        return False
    return bool(cues) and all(cue.get("words") for cue in cues)


def rewritten(path, lines: list[tuple[float, float, str]], info: dict) -> str:
    """The text of the lyric file `path` with the catalogue's lines in place of the recognised ones."""
    suffix = path.suffix.lower()
    if suffix == ".lrc":
        return render_lrc(lines)
    old = {}
    if suffix == ".json":
        try:
            old = json.loads(path.read_text(encoding="utf-8")).get("metadata") or {}
        except (OSError, ValueError, AttributeError):
            old = {}
    metadata = {key: value for key, value in old.items() if key not in ("word_timing_source",)}
    metadata.update(lyrics_source="catalogue", lyrics_needs_review=True, timing_precision="line",
                    has_word_timestamps=False, lyrics_catalogue=info)
    if suffix == ".json":
        cues = [{"start": start, "end": end, "text": text, "words": None} for start, end, text in lines]
        return json.dumps({"metadata": metadata, "cues": cues}, ensure_ascii=False, indent=2)
    from generate_subtitles import Cue, render_ass  # the pipeline's own .ass, from line timing

    return render_ass([Cue(start, end, text) for start, end, text in lines], metadata)


def main(argv: list[str]) -> int:
    """
    For songs made before: reads each song's recognised lyrics in a library folder, asks the
    catalogue, and prints what fits. With --write every lyric file of a song that fits (.lrc,
    .json, .ass) is rewritten, after a copy of it is put in --backup under the same relative path;
    --restore copies the backups back. The backup folder must be outside the library: the TV's
    song server and Studio read every lyric file in it.
    """
    import argparse
    import os
    import shutil
    import time
    from pathlib import Path

    parser = argparse.ArgumentParser(description=main.__doc__)
    parser.add_argument("library", help="the folder of songs, e.g. ~/Downloads/VocalFlow Studio")
    parser.add_argument("--backup", help="where the recognised lyrics are kept; outside the library")
    parser.add_argument("--write", action="store_true", help="replace the lyrics of the songs that fit")
    parser.add_argument("--restore", action="store_true", help="put the recognised lyrics back")
    parser.add_argument("--only", nargs="*", default=[], help="only these song ids")
    args = parser.parse_args(argv)
    root = Path(args.library).expanduser().resolve()
    backup = Path(args.backup).expanduser().resolve() if args.backup else None
    if (args.write or args.restore) and backup is None:
        parser.error("--write and --restore need --backup")
    if backup is not None and (backup == root or root in backup.parents):
        parser.error("the backup folder must be outside the library")
    if args.restore:
        count = 0
        for kept in sorted(backup.rglob("*")):
            if kept.is_file() and kept.suffix.lower() in LYRIC_SUFFIXES:
                target = root / kept.relative_to(backup)
                shutil.copy2(kept, target)
                count += 1
        print(f"Put back {count} lyric files.", file=sys.stderr)
        return 0
    convert = simplifier()
    replaced = 0
    songs = library_songs(root, backup)
    for media_id, song in sorted(songs.items(), key=lambda item: item[1]["title"]):
        if args.only and media_id not in args.only:
            continue
        files = song["lyrics"]
        if not files:
            continue

        # Judged by what recognition heard: from the backup when the song was replaced before.
        def source(path):
            kept = backup / path.relative_to(root) if backup else None
            return kept if kept is not None and kept.exists() else path

        def rank(path):
            # Words with their own times are the best clock; then the file with the fewest
            # separation passes in its name; .lrc before the others.
            return (not worded(source(path)), path.name.count("(Instrumental)"), path.suffix.lower() != ".lrc")

        best = min(files, key=rank)
        observed = heard_in(source(best))
        if not observed:
            continue
        notes: list[str] = []
        found = find(song["title"], observed, None, convert, log=notes.append)
        time.sleep(0.3)  # one song at a time, gently
        if found is None:
            print(f"--  {media_id:13} {song['title'][:40]}")
            continue
        lines, info = found
        # The song was made with Simplified lyrics (Studio's choice when it was made): keep it so.
        heard_text = "".join(text for _, _, text in observed)
        if re.search(r"[\u3400-\u9fff]", heard_text) and convert(heard_text) == heard_text:
            lines = [(start, end, convert(text)) for start, end, text in lines]
        print(f"OK  {media_id:13} {song['title'][:40]:40} -> {info['track']} / {info['artist']}  "
              f"shift {info['shift_seconds']:+.1f}s  {round(info['agreement'] * 100)}% of {info['anchors']} lines")
        if not args.write:
            continue
        for path in files:
            kept = backup / path.relative_to(root)
            if not kept.exists():
                kept.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, kept)
            scratch = path.with_name("." + path.name + ".tmp")
            scratch.write_text(rewritten(source(path), lines, info), encoding="utf-8")
            os.replace(scratch, path)
        replaced += 1
    if args.write:
        print(f"Replaced the lyrics of {replaced} songs; the recognised ones are in {backup}.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
