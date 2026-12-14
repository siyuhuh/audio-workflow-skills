"""
Lyrics from a public catalogue of synced lyrics (LRCLIB), for a song whose words were recognised
from the audio.

Recognition hears the timing well and the words badly; the catalogue has the words as written and
the timing of one particular recording. So a catalogue entry is used only when the recording here
supports it: the recognised words must be found in it, in order, and the places where they are
found must all sit the same distance from the catalogue's times. That distance is the one shift
applied to every line. An entry for another song fails, and the recognised lyrics are kept.

A recording with other timing (a concert, a cover, an edit), or an entry with plain lyrics only,
can still lend its words: when long runs of the recognised words are found in the entry, in order,
over most of both, each of its lines is put where its words were heard ("reading along"). Runs of
three words or more almost never occur between two different songs, so this asks for no timing.

Nothing here touches the audio. The catalogue is asked by song name and artist, which it therefore
learns; the caller decides whether to ask.
"""

from __future__ import annotations

import http.client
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
MOST_QUERIES = 8       # questions asked for one song
MOST_ENTRIES = 60      # entries tried against the recording (a few milliseconds each)
MIN_ANCHORS = 6        # lines that must be found in the recording
MIN_LIKENESS = 0.3     # share of words common to both, in order; recognition of singing is rough
MIN_AGREEMENT = 0.7    # share of found lines that sit within NEAR of the common shift
MIN_PART_AGREEMENT = 0.5  # the same, for each third of the song: an edit fits at one end only
NEAR = 1.2             # seconds
MOST_SHIFT = 90.0      # an MV may open with a long scene; more than this is another recording
HEAD_ROOM = 10.0       # a line this long before the first one heard is a heading (song - artist), not sung
# Reading along, when the timing does not fit. On a library of 54 songs, two different songs never
# shared more than 6% of their words in runs; the same song sung again shared 40 to 90%.
RUN = 3                # words in a row that count as found
READ_LIKENESS = 0.3    # share of the words in such runs, common to both, in order
READ_HEARD = 0.4       # share of the recognised words found in the entry
READ_WRITTEN = 0.4     # share of the entry's words found in the recording
READ_PART = 0.25       # the same in each third of the entry: a medley sings a part of a song
STRETCH = 8            # recognised words in a row that the order left out are looked for again (a chorus sung once more)
# The name of a part of the song in plain lyrics ("[Chorus]", "(Verse 2)", "副歌：", "Chorus x2"), not sung.
_PARTS = r"(?:verse|chorus|pre-?chorus|bridge|intro|outro|hook|refrain|repeat|主歌|副歌|间奏|間奏|桥段|橋段|前奏|尾奏|重复|重複)"
SECTION = re.compile(
    rf"^\s*(?:[\[(（【]\s*{_PARTS}[^\])）】]{{0,12}}[\])）】]|{_PARTS}\s*(?:\d+|[x×]\s*\d+)?\s*[:：]?)\s*$",
    re.I,
)
LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z']*")
YEAR = re.compile(r"\s+(?:19|20)\d\d$")
COVER = re.compile(r"[\(（\[【]\s*([^()（）\[\]【】]{1,40}?)\s+cover\s*[\)）\]】]", re.I)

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
# The time a word begins inside a line ("enhanced" LRC): [00:33.07]<00:33.07>你<00:33.62>是…<00:38.60>
WORD_TAG = re.compile(r"<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>")
WORD_WINDOW = 1.5      # seconds: a word heard further than this outside its line was sung in another line
WORD_FOUND = 0.5       # share of a line's words that must be heard for the line to be timed word by word
WORD_GAP = 0.1         # seconds: a pause between two words at least this long is written out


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


@dataclass
class Reading:
    """How a catalogue entry's words sit on the recognised words, whatever its timing."""
    likeness: float    # 0..1, words in runs of RUN or more common to both, in order
    heard: float       # 0..1, share of the recognised words found in the entry
    written: float     # 0..1, share of the entry's words found in the recording
    weakest: float     # the share found in the worst third of the entry
    lines: int         # the entry's lines with a word found

    @property
    def good(self) -> bool:
        return (
            self.lines >= MIN_ANCHORS and self.likeness >= READ_LIKENESS and self.heard >= READ_HEARD
            and self.written >= READ_WRITTEN and self.weakest >= READ_PART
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
    last: list[str] = []                # names asked alone after everything else: they bring many entries

    def add(track: str, artist: str = "") -> None:
        track, artist = track.strip(), artist.strip()
        # "Yesterday, 1973": the year is when it was filmed, not part of the name.
        bare = YEAR.sub("", track)
        if bare and bare != track:
            add(bare, artist)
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
            # "Creep (Radiohead cover)": the song is in the catalogue under the one who sang it first.
            if cover:
                add(spellings(parts[1])[0], cover.group(1))
            # By name alone, for a singer the catalogue does not have: reading along tells the song.
            # Not for one Latin word of a title guessed apart ("Twenty Three"): alone it is noise.
            # A Chinese name guessed apart ("思凡 林宥嘉") is still asked: the catalogue may spell the singer otherwise.
            last.extend(spellings(track)[0] for track in (parts[1], parts[0])
                        if not (guessed and LATIN_WORD.fullmatch(track)))

    quoted = QUOTED.search(title)
    cover = COVER.search(title)
    # "artist - song", "song - artist", "song artist"; quoted words there are a line of the lyrics.
    parts = [tidy(QUOTED.sub(" ", part)) for part in re.split(r"\s+[-–—]\s+|\s*[|｜]\s*|(?<=[^\x00-\x7f])-(?=[^\x00-\x7f])", title)]
    parts = [part for index, part in enumerate(parts) if part and (index == 0 or part != parts[index - 1])]
    guessed = len(parts) == 1 and len(parts[0].split(" ")) == 2 and not quoted
    if guessed:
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
    asked = {query.get("track_name") for query in queries if "artist_name" not in query}
    for name in last:
        if name and len(name) <= 40 and name not in asked:
            asked.add(name)
            queries.append({"track_name": name})
    return queries


def ask(query: dict, opener: Callable[..., object] = urllib.request.urlopen) -> list[dict]:
    """The catalogue's entries for one query; an empty list when it cannot be reached."""
    request = urllib.request.Request(
        API + "?" + urllib.parse.urlencode(query), headers={"User-Agent": CLIENT, "Accept": "application/json"}
    )
    rows: object = None
    # An answer cut off on the way (seen from this network: IncompleteRead) is asked for once more.
    for attempt in range(2):
        try:
            with opener(request, timeout=TIMEOUT) as response:
                rows = json.loads(response.read().decode("utf-8"))
            break
        except (http.client.HTTPException, ConnectionError) as exc:
            if attempt or isinstance(exc, ConnectionRefusedError):
                return []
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
        words = WORD_TAG.sub("", TIME_TAG.sub("", raw)).strip()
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


def entry_texts(row: dict) -> list[str]:
    """An entry's sung lines in order: from its synced lyrics, else its plain ones, without the names of parts."""
    if row.get("syncedLyrics"):
        texts = [line.text for line in parse_lrc(row["syncedLyrics"])]
    else:
        texts = (row.get("plainLyrics") or "").splitlines()
    return [text.strip() for text in texts if text.strip() and not SECTION.match(text)]


def _common(written: list[str], heard: list[str], low: int, high: int) -> list[tuple[int, int, int]]:
    """(place in written, place in heard, length) of the runs common to `written` and heard[low:high], in order."""
    matcher = SequenceMatcher(None, written, heard[low:high], autojunk=False)
    return [(block.a, block.b + low, block.size) for block in matcher.get_matching_blocks() if block.size]


def read_along(
    observed: list[tuple[float, float, str]], texts: list[str], convert: Callable[[str], str] = identity,
    duration: float | None = None,
) -> tuple[Reading, list[tuple[float, float, str]]]:
    """
    Lays an entry's lines over the recognised words by their words alone. Returns how well they
    agree and the lines as (start, end, text) on this recording's clock: a line begins where its
    first word found was heard, less the words before it; a line not heard between two that were
    is spread over the time between them when there is room to sing it.
    """
    heard, heard_at = timed_tokens(observed, convert)
    sung = [text for text in texts if text and not credit(text)]
    written: list[str] = []
    line_of: list[int] = []
    place_in: list[int] = []
    for number, text in enumerate(sung):
        for place, word in enumerate(tokens(text, convert)):
            written.append(word)
            line_of.append(number)
            place_in.append(place)
    if not heard or not written:
        return Reading(0.0, 0.0, 0.0, 0.0, 0), []
    gaps = [later - earlier for earlier, later in zip(heard_at, heard_at[1:]) if 0.05 < later - earlier < 1.5]
    pace = statistics.median(gaps) if gaps else 0.35

    in_order = _common(written, heard, 0, len(heard))
    runs = [block for block in in_order if block[2] >= RUN]
    found_heard = [False] * len(heard)
    found_written = [False] * len(written)
    for a, b, size in runs:
        found_written[a: a + size] = [True] * size
        found_heard[b: b + size] = [True] * size
    # Stretches of the recording the order left out (a chorus sung more often than written, an
    # encore of a verse) are looked for anywhere in the entry.
    again: list[list[tuple[int, int, int]]] = []
    index = 0
    while index < len(heard):
        if found_heard[index]:
            index += 1
            continue
        end = index
        while end < len(heard) and not found_heard[end]:
            end += 1
        if end - index >= STRETCH:
            more = [block for block in _common(written, heard, index, end) if block[2] >= RUN]
            if more:
                again.append(more)
                for _, b, size in more:
                    found_heard[b: b + size] = [True] * size
        index = end
    third = max(len(written) // 3, 1)
    parts = [found_written[:third], found_written[third: 2 * third], found_written[2 * third:]]
    reading = Reading(
        likeness=2.0 * sum(size for _, _, size in runs) / (len(written) + len(heard)),
        heard=sum(found_heard) / len(heard),
        written=sum(found_written) / len(written),
        weakest=min(sum(part) / len(part) for part in parts if part),
        lines=len({line_of[a + step] for group in [runs, *again] for a, _, size in group for step in range(size)}),
    )

    def begun(blocks) -> dict[int, float]:
        """When each line with a word in `blocks` begins, from the first of its words found."""
        starts: dict[int, float] = {}
        for a, b, size in blocks:
            for step in range(size):
                line = line_of[a + step]
                if line not in starts:
                    starts[line] = heard_at[b + step] - place_in[a + step] * pace
        return starts

    def length(line: int) -> float:
        return max(len(tokens(sung[line], convert)), 1) * pace

    # Pairs of words found in order are good enough to time a line by, inside the order.
    starts = begun([block for block in in_order if block[2] >= 2])
    known = sorted(starts)
    for left, right in zip(known, known[1:]):
        missing = list(range(left + 1, right))
        begin = starts[left] + length(left)
        room = starts[right] - begin
        if missing and room >= 0.5 * sum(length(line) for line in missing):
            for step, line in enumerate(missing):
                starts[line] = begin + room * step / len(missing)
    placed = [(start, line) for line, start in starts.items()]
    for blocks in again:
        placed += [(start, line) for line, start in begun(blocks).items()]
    kept: list[tuple[float, str]] = []
    for start, line in sorted(placed):
        start = max(start, 0.0)
        if (duration and start > duration) or (kept and start - kept[-1][0] < 0.4):
            continue
        kept.append((start, sung[line]))
    lines: list[tuple[float, float, str]] = []
    for index, (start, text) in enumerate(kept):
        following = kept[index + 1][0] if index + 1 < len(kept) else start + 6.0
        end = min(following, start + 12.0)
        if duration:
            end = min(end, duration)
        lines.append((start, max(end, start + 0.5), text))
    return reading, lines


def pieces(text: str) -> list[tuple[str, str]]:
    """
    A line cut into what is sung one at a time: each piece is a token (a CJK character, a kana, a
    Hangul syllable, a Latin word) with the spaces and punctuation that follow it, so that the
    pieces put together give the line back. Each comes with its token, lower case, for matching.
    """
    lowered = text.lower()
    if len(lowered) != len(text):
        return []
    found = list(TOKEN.finditer(lowered))
    out = []
    for index, match in enumerate(found):
        begin = 0 if index == 0 else match.start()
        end = found[index + 1].start() if index + 1 < len(found) else len(text)
        out.append((text[begin:end], match.group()))
    return out


def word_times(
    lines: list[tuple[float, float, str]], heard: list[tuple[float, float, str]],
    convert: Callable[[str], str] = identity,
) -> list[list[tuple[float, float, str]] | None]:
    """
    When each word of each line is sung, from the words recognition heard with their times. The
    lines' words are found among the heard ones in order (in runs of two or more, within
    WORD_WINDOW of their line); a word found takes the time it was heard at, and the words
    between two found ones share the time between them. A line with less than WORD_FOUND of its
    words heard gets None and keeps line timing: an even sweep is better than a wrong one. A word
    is (start, end, piece); the pieces of a line put together give its text (see `pieces`).
    """
    heard_keys: list[str] = []
    heard_at: list[tuple[float, float]] = []
    for start, end, text in heard:
        found = tokens(text, convert)
        span = max(end - start, 0.0)
        for index, key in enumerate(found):
            heard_keys.append(key)
            heard_at.append((start + span * index / len(found), start + span * (index + 1) / len(found)))
    cut = [pieces(text) for _, _, text in lines]
    keys: list[str] = []
    owner: list[tuple[int, int]] = []
    for number, line_pieces in enumerate(cut):
        for place, (_, key) in enumerate(line_pieces):
            keys.append(convert(key).lower())
            owner.append((number, place))
    matched: list[dict[int, tuple[float, float]]] = [{} for _ in lines]
    if keys and heard_keys:
        for a, b, size in SequenceMatcher(None, keys, heard_keys, autojunk=False).get_matching_blocks():
            if size < 2:
                continue
            for step in range(size):
                number, place = owner[a + step]
                start, end, _ = lines[number]
                at = heard_at[b + step]
                if start - WORD_WINDOW <= at[0] <= end + WORD_WINDOW:
                    matched[number][place] = at
    lengths = [end - start for start, end in heard_at if 0.05 < end - start < 2.0]
    pace = min(max(statistics.median(lengths), 0.15), 0.8) if lengths else 0.35

    out: list[list[tuple[float, float, str]] | None] = []
    for number, (line_start, line_end, _) in enumerate(lines):
        count = len(cut[number])
        found = sorted(matched[number])
        if count == 0 or len(found) < max(2, WORD_FOUND * count):
            out.append(None)
            continue
        starts: list[float] = [0.0] * count
        ends: list[float | None] = [None] * count
        for place in found:
            starts[place], ends[place] = matched[number][place]
        first, last = found[0], found[-1]
        lead = max(line_start, starts[first] - pace * first)
        for place in range(first):
            starts[place] = lead + (starts[first] - lead) * place / first
        for left, right in zip(found, found[1:]):
            missing = right - left - 1
            # The words not heard are sung after the one before them ends, when there is room.
            begin = ends[left] if missing and starts[right] - (ends[left] or 0.0) >= 0.1 * missing else None
            for place in range(left + 1, right):
                if begin is not None:
                    starts[place] = begin + (starts[right] - begin) * (place - left - 1) / missing
                else:
                    starts[place] = starts[left] + (starts[right] - starts[left]) * (place - left) / (right - left)
        for place in range(last + 1, count):
            starts[place] = (ends[last] or starts[last]) + pace * (place - last - 1)
        ceiling = max(line_end, line_start)
        words: list[tuple[float, float, str]] = []
        previous = line_start
        for place in range(count):
            start = min(max(starts[place], previous), ceiling)
            following = min(max(starts[place + 1], start), ceiling) if place + 1 < count else None
            end = ends[place] if ends[place] is not None else (following if following is not None else start + pace)
            if following is not None:
                end = min(end, following)
            end = min(max(end, start), ceiling)
            words.append((round(start, 3), round(end, 3), cut[number][place][0]))
            previous = start
        out.append(words)
    return out


def lrc_clock(seconds: float) -> str:
    minutes, rest = divmod(round(max(seconds, 0.0), 2), 60)
    return f"{int(minutes):02d}:{rest:05.2f}"


def worded_lrc_line(start: float, words: list[tuple[float, float, str]]) -> str:
    """One line of enhanced LRC: each word after the time it begins, and the end of the last word
    (and of any word followed by a pause) after it."""
    out = [f"[{lrc_clock(start)}]"]
    for index, (begin, end, piece) in enumerate(words):
        out.append(f"<{lrc_clock(begin)}>{piece}")
        following = words[index + 1][0] if index + 1 < len(words) else None
        if following is None or following - end >= WORD_GAP:
            out.append(f"<{lrc_clock(end)}>")
    return "".join(out)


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
    best_read: tuple[Reading, dict, list[tuple[float, float, str]]] | None = None
    tried = 0
    for query in song_queries(title):
        for row in ask(query, opener):
            key = row.get("id") or row.get("syncedLyrics") or row.get("plainLyrics")
            if key in seen or row.get("instrumental") or not (row.get("syncedLyrics") or row.get("plainLyrics")):
                continue
            seen.add(key)
            if tried >= MOST_ENTRIES:
                break
            tried += 1
            if row.get("syncedLyrics"):
                entry = parse_lrc(row["syncedLyrics"])
                result = fit(observed, entry, convert)
                if result.good and (best is None or (result.agreement, result.likeness) > (best[0].agreement, best[0].likeness)):
                    best = (result, row, entry)
            if best is None:
                reading, read_lines = read_along(observed, entry_texts(row), convert, duration)
                if reading.good and (best_read is None or (reading.likeness, reading.heard) > (best_read[0].likeness, best_read[0].heard)):
                    best_read = (reading, row, read_lines)
        # A good entry from the more exact question is not second-guessed with a vaguer one. Words
        # read along are worth a vaguer question still: one of its entries may also fit in time.
        if best is not None:
            break
    if best is not None:
        result, row, entry = best
        lines = shifted(entry, result.shift, duration, result.first)
        info = {
            "provider": "lrclib",
            "id": row.get("id"),
            "track": row.get("trackName"),
            "artist": row.get("artistName"),
            "timing": "catalogue",
            "shift_seconds": round(result.shift, 2),
            "likeness": round(result.likeness, 2),
            "agreement": round(result.agreement, 2),
            "weakest_part": round(result.weakest, 2),
            "anchors": result.anchors,
        }
        how = f"shift {info['shift_seconds']:+.2f}s, {result.anchors} lines found, {round(result.agreement * 100)}% agree"
    elif best_read is not None:
        reading, row, lines = best_read
        info = {
            "provider": "lrclib",
            "id": row.get("id"),
            "track": row.get("trackName"),
            "artist": row.get("artistName"),
            # The catalogue's words, each line where recognition heard it.
            "timing": "recognised",
            "likeness": round(reading.likeness, 2),
            "heard_found": round(reading.heard, 2),
            "written_found": round(reading.written, 2),
            "weakest_part": round(reading.weakest, 2),
            "anchors": reading.lines,
        }
        how = f"read along, {round(reading.heard * 100)}% of the recognised words found, {reading.lines} lines"
    else:
        log(f"Lyrics catalogue: nothing that fits this recording ({tried} entries tried).")
        return None
    if len(lines) < MIN_ANCHORS:
        return None
    log(f"Lyrics catalogue: {info['track']!r} by {info['artist']!r}, {how}, likeness {info['likeness']}.")
    return lines, info


def render_lrc(
    lines: list[tuple[float, float, str]], words: list[list[tuple[float, float, str]] | None] | None = None,
) -> str:
    out = []
    for index, (start, _, text) in enumerate(lines):
        timed = words[index] if words and index < len(words) else None
        out.append(worded_lrc_line(start, timed) if timed else f"[{lrc_clock(start)}]{text}")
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
        how = (f"shift {info['shift_seconds']:+.1f}s  {round(info['agreement'] * 100)}% of {info['anchors']} lines"
               if info["timing"] == "catalogue" else f"read along  {round(info['heard_found'] * 100)}% heard, {info['anchors']} lines")
        print(f"OK  {media_id:13} {song['title'][:40]:40} -> {info['track']} / {info['artist']}  {how}")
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
