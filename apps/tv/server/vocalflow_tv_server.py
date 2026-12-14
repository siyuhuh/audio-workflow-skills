#!/usr/bin/env python3
"""VocalFlow TV server.

The computer's half of VocalFlow TV. Over the local network it gives the TV app
a VocalFlow Studio output folder: the list of songs, their audio and video with
HTTP Range, and the lyric files as one JSON shape. It also runs the room: the
page a phone opens to ask for songs (remote.html, served at /), the queue of
requests, and the buttons that reach the TV (see Room). A request for a song
that is not in the folder yet is made by VocalFlow Studio, when it is running
on this machine.

Standard library only. ffprobe and ffmpeg are used when present (video codec,
duration, H.264 copies for TVs that cannot decode the original), and yt-dlp to
play the MV of a song whose package has no video (see OnlineVideos).

    python3 vocalflow_tv_server.py [--library DIR] [--port 8770]
"""
from __future__ import annotations

import argparse
import array
import hashlib
import http.client
import ipaddress
import json
import math
import mimetypes
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from difflib import SequenceMatcher
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

DEFAULT_PORT = 8770
SERVICE_TYPE = "_vocalflow-tv._tcp"
AUDIO_EXT = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac"}
VIDEO_EXT = {".mp4", ".mkv", ".webm", ".mov"}
LYRIC_EXT = {".json", ".ass", ".lrc"}
MEDIA_ID = re.compile(r"\[([A-Za-z0-9_-]{6,20})\]")
RESCAN_AFTER = 10.0  # seconds
STUDIO_URL = "http://127.0.0.1:5175"  # VocalFlow Studio's local web API
COVER_RETRY = 10 * 60  # seconds before Studio is asked again for a cover it did not have
STUDIO_APPS = (Path("/Applications/VocalFlow Studio.app"), Path.home() / "Applications" / "VocalFlow Studio.app")
STUDIO_OPEN_EVERY = 120  # seconds before Studio is opened again when it has not come up
# Why Studio says a song could not be made (the reasons of its errorReason.ts), as the phones say it.
FAILURES = {
    "rate_limited": "视频网站嫌这台 Mac 要得太多，暂时不给下载。过二十分钟再重试",
    "auth_required": "视频网站要登录才给这个视频，这里下载不了",
    "source_blocked": "这个视频被网站拦住了（下架、会员专享或地区限制），这里下载不了",
    "network": "这台 Mac 连不上视频网站。看一下网络，再重试",
    "disk_full": "这台 Mac 的硬盘满了。清出空间后再重试",
    "canceled": "在 Mac 上被取消了",
}
STUDIO_BROKEN = {"runtime_incomplete", "model_missing", "separator_missing", "ffmpeg_missing", "ytdlp_missing", "hf_rate_limited"}
QUEUE_KEPT = ("id", "title", "requestedBy", "status", "songId", "error", "input")  # what of a request is written to disk


def failure_text(reason: str | None, link: str) -> str:
    """What the phones say about a song Studio could not make. `reason` is None from a Studio that gives none."""
    youtube = bool(re.search(r"youtube\.com|youtu\.be", link, re.I))
    if reason == "auth_required" and youtube:
        # Studio signs in to YouTube in a window of its own (Settings → YouTube 账号).
        return "没处理成功：YouTube 要先登录才给这个视频。在 Mac 上的 VocalFlow Studio 里登录一次 YouTube（设置 → YouTube 账号），再重试；或者换一个 B 站的版本"
    if reason in FAILURES:
        text = "没处理成功：" + FAILURES[reason]
        # A B 站 copy of the same song is the way round whatever YouTube refuses.
        return text + "，或者换一个 B 站的版本" if youtube and reason in ("rate_limited", "auth_required", "source_blocked") else text
    if reason in STUDIO_BROKEN:
        return "没处理成功：Mac 上的 VocalFlow Studio 缺东西，要在 Mac 上打开它看一下"
    if youtube:
        # No reason, or one Studio could not name. For a YouTube video the usual one is that
        # YouTube turned the download away, which no retry from here mends.
        return "没处理成功。YouTube 的视频经常被拦在这台 Mac 外面，换一个 B 站的版本试试"
    return "这首歌没处理成功，原因可以在 Mac 的 VocalFlow Studio 里看"
REMOTE_PAGE = Path(__file__).with_name("remote.html")
# The options Studio's own "process this request" button runs a queued song with.
JOB_DEFAULTS = {
    "workflowMode": "karaoke", "outputDir": "", "subtitleSource": "auto", "localFallback": True,
    "separate": True, "saveAudio": False, "keepPlatformSubs": False, "simplifiedChinese": True,
    # No model: Studio recognises with the one chosen in its Settings (an older Studio takes "small").
    "model": "", "language": "", "subLangs": "", "browser": "", "cookies": "", "formats": ["lrc"],
}
# The video sites a search may ask. The room starts with Bilibili alone: from many home networks
# YouTube turns downloads away ("Sign in to confirm you're not a bot"), and a request for one of
# its videos then fails after the wait. The phone page can switch YouTube on.
SEARCH_SOURCES = ("bilibili", "youtube")
DEFAULT_SOURCES = ["bilibili"]
MAX_DEPTH = 3
# Search results: the same rule as Studio's (rankMediaSearchResults in
# apps/desktop/src/shared/mediaSearch.ts); change both together.
SEARCH_MAX_SECONDS = 10 * 60
SEARCH_MAX_PAGE = 5  # Studio stops at this page of a search
SONG_SECONDS = (90, 7 * 60 + 30)
NOT_A_SONG = re.compile(
    r"reaction|tutorial|lesson|how to|interview|podcast|vlog|trailer|teaser|behind the scenes|full album|playlist"
    r"|compilation|non[- ]?stop|\b\d+\s*(hours?|小时|小時)|反应|反應|教学|教學|教程|解析|解说|解說|讲解|講解|乐评|樂評"
    r"|采访|採訪|访谈|訪談|预告|預告|花絮|合集|串烧|串燒|歌单|歌單|循环|循環|盘点|盤點|排行", re.I)
# Words in a title that say the video is not the recording people know. Such a result is marked
# and comes after the others, unless the search text asks for that version.
VERSION_WORDS = (
    ("live", re.compile(
        r"(^|[^a-z])live(?![a-z])|livehouse|concert|(^|[^a-z])tour(?![a-z])|unplugged|现场|現場|演唱会|演唱會|音乐会|音樂會"
        r"|音乐节|音樂節|巡演|巡回|巡迴|晚会|晚會|春晚|舞台|直播|颁奖|頒獎|盛典|跨年|我是歌手|好声音|好聲音", re.I)),
    ("cover", re.compile(r"(^|[^a-z])cover(ed|s)?(?![a-z])|翻唱|翻自|弹唱|彈唱", re.I)),
    ("remix", re.compile(r"remix|(^|[^a-z])dj(?![a-z])|混音|电音|電音|加速版|变速|變速|慢速版", re.I)),
    ("instrumental", re.compile(r"伴奏|纯音乐|純音樂|instrumental|karaoke|off ?vocal|消音", re.I)),
)
CONTENT_TYPES = {
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".flac": "audio/flac",
    ".ogg": "audio/ogg", ".opus": "audio/ogg", ".aac": "audio/aac",
    ".mp4": "video/mp4", ".mkv": "video/x-matroska", ".webm": "video/webm", ".mov": "video/quicktime",
}


def find_tool(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    for candidate in (f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}"):
        if os.access(candidate, os.X_OK):
            return candidate
    return None


FFPROBE = find_tool("ffprobe")
FFMPEG = find_tool("ffmpeg")


def byte_range(header: str | None, size: int) -> tuple[int, int, bool] | None:
    """What a Range header asks of `size` bytes: (first, last, partial). None when it cannot be met."""
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip()) if header else None
    if not match or not (match.group(1) or match.group(2)):
        return 0, size - 1, False
    if match.group(1):
        start = int(match.group(1))
        end = min(int(match.group(2)), size - 1) if match.group(2) else size - 1
    else:
        start, end = max(size - int(match.group(2)), 0), size - 1
    if start > end or start >= size:
        return None
    return start, end, True


# --------------------------------------------------------------------------- lyrics

def parse_json_lyrics(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    cues = data.get("cues") if isinstance(data, dict) else None
    if not isinstance(cues, list):
        return None
    meta = data.get("metadata") or {}
    # Only timings the pipeline measured count as word timing; "estimated" ones are
    # spread evenly over the line and must not drive a per-word sweep.
    word_timed = bool(meta.get("has_word_timestamps")) and meta.get("word_timing_source") != "estimated"
    lines = []
    for cue in cues:
        text = str(cue.get("text") or "").strip()
        if not text:
            continue
        line = {"start": float(cue["start"]), "end": float(cue["end"]), "text": text}
        words = cue.get("words") if word_timed else None
        if words:
            line["words"] = [
                {"start": float(w["start"]), "end": float(w["end"]), "text": str(w.get("text") or "")}
                for w in words if w.get("text")
            ]
        lines.append(line)
    return {"lines": lines, "wordTimed": word_timed and any("words" in l for l in lines)}


ASS_TIME = re.compile(r"(\d+):(\d\d):(\d\d)[.](\d\d)")
ASS_KARAOKE = re.compile(r"\{\\k[fo]?(\d+)\}([^{]*)")


def ass_seconds(value: str) -> float:
    m = ASS_TIME.match(value.strip())
    if not m:
        return 0.0
    h, mi, s, cs = (int(x) for x in m.groups())
    return h * 3600 + mi * 60 + s + cs / 100


def parse_ass_lyrics(path: Path) -> dict | None:
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None
    lines = []
    any_words = False
    for raw in text.splitlines():
        if not raw.startswith("Dialogue:"):
            continue
        parts = raw.split(",", 9)
        if len(parts) < 10:
            continue
        start, end, body = ass_seconds(parts[1]), ass_seconds(parts[2]), parts[9]
        words = []
        cursor = start
        for cs, chunk in ASS_KARAOKE.findall(body):
            length = int(cs) / 100
            if chunk:
                words.append({"start": round(cursor, 3), "end": round(cursor + length, 3), "text": chunk})
            cursor += length
        plain = re.sub(r"\{[^}]*\}", "", body).replace("\\N", " ").strip()
        if not plain:
            continue
        line = {"start": start, "end": max(end, cursor if words else end), "text": plain}
        if words:
            line["words"] = words
            any_words = True
        lines.append(line)
    if not lines:
        return None
    return {"lines": lines, "wordTimed": any_words}


LRC_LINE = re.compile(r"\[(\d+):(\d+(?:[.:]\d+)?)\]")
# The time a word begins inside a line, in the enhanced LRC the pipeline writes since 2026-12-11:
# [00:33.07]<00:33.10>你<00:33.61>是…<00:40.00> (a tag with nothing after it ends the word before).
LRC_WORD = re.compile(r"<(\d+):(\d+(?:[.:]\d+)?)>")


def lrc_words(body: str) -> tuple[str, list[dict]]:
    """The text of an LRC line and its words with their times; no words when it has no word tags.
    The last word without a tag after it ends with the line."""
    parts = LRC_WORD.split(body)
    text = "".join(parts[0::3]).strip()
    words = []
    for index in range(1, len(parts) - 2, 3):
        piece = parts[index + 2]
        if not piece.strip():
            continue
        start = int(parts[index]) * 60 + float(parts[index + 1].replace(":", "."))
        end = (int(parts[index + 3]) * 60 + float(parts[index + 4].replace(":", "."))) if index + 4 < len(parts) else None
        words.append({"start": round(start, 3), "end": None if end is None else round(end, 3), "text": piece.strip()})
    return text, words


# Where a song has no singing, and where each lyric line ends. An LRC file gives only when each line
# begins, so a line used to last until the next one (at most 12 s): the line before an interlude
# swept on into it, and the TV's interlude skip and count-in did not see the gap. The voice is the
# original less the backing track; measured against the backing it sits at a steady floor wherever
# nobody sings. One rule in two places: here and apps/desktop/src/shared/voicePauses.ts (Studio's
# Room). Change both together; test_voice.py and scripts/test-voice-pauses.mjs hold the same cases.
VOICE_RATE = 8000
VOICE_FRAME = 0.05
VOICE_SMOOTH_FRAMES = 5
VOICE_BLIP_MAX = 0.3
VOICE_FLOOR_SHARE = 0.1
PAUSE_ABOVE_FLOOR_DB = 5.0
SILENT_BELOW_PEAK_DB = 50.0
PAUSE_MIN = 2.5
LINE_LEFT_MIN = 4.0
LINE_TAIL = 0.3
LINE_MAX = 12.0
LAST_LINE = 6.0


def _decibels(power: float) -> float:
    return 10 * math.log10(power + 1e-9)


def find_voice_pauses(original, backing, rate: int = VOICE_RATE) -> dict:
    """The pauses of a song from its original and backing track as mono 16-bit samples (sequences of
    ints) at the same rate: {"duration": seconds, "pauses": [[from, to], ...]}."""
    step = max(1, round(rate * VOICE_FRAME))
    count = min(len(original), len(backing)) // step
    voice, level = [], []
    for frame in range(count):
        a = original[frame * step:(frame + 1) * step]
        b = backing[frame * step:(frame + 1) * step]
        difference = sum((x - y) * (x - y) for x, y in zip(a, b))
        mix = sum(x * x for x in a)
        music = sum(y * y for y in b)
        voice.append(_decibels(difference / step) - _decibels(music / step))
        level.append(_decibels(mix / step))
    duration = len(original) / rate
    if count == 0:
        return {"duration": round(duration, 2), "pauses": []}
    sums = [0.0]
    for value in voice:
        sums.append(sums[-1] + value)
    smoothed = []
    for i in range(count):
        lo, hi = max(0, i - VOICE_SMOOTH_FRAMES), min(count, i + VOICE_SMOOTH_FRAMES + 1)
        smoothed.append((sums[hi] - sums[lo]) / (hi - lo))
    peak = max(level)
    silent = [value < peak - SILENT_BELOW_PEAK_DB for value in level]
    heard = sorted(value for value, quiet in zip(smoothed, silent) if not quiet)
    floor = heard[int(len(heard) * VOICE_FLOOR_SHARE)] if heard else 0.0
    quiet = [silent[i] or smoothed[i] < floor + PAUSE_ABOVE_FLOOR_DB for i in range(count)]
    # Voice shorter than VOICE_BLIP_MAX between two quiet stretches is a blip of the backing, not singing.
    blip = math.ceil(VOICE_BLIP_MAX / VOICE_FRAME)
    i = 0
    while i < count:
        if quiet[i]:
            i += 1
            continue
        after = i
        while after < count and not quiet[after]:
            after += 1
        if i > 0 and after < count and after - i < blip:
            quiet[i:after] = [True] * (after - i)
        i = after
    pauses = []
    min_frames = math.ceil(PAUSE_MIN / VOICE_FRAME)
    start = -1
    for i in range(count + 1):
        if i < count and quiet[i]:
            if start < 0:
                start = i
            continue
        if start >= 0 and i - start >= min_frames:
            pauses.append([round(start * VOICE_FRAME, 2), round(i * VOICE_FRAME, 2)])
        start = -1
    return {"duration": round(duration, 2), "pauses": pauses}


def line_ends(starts: list[float], voice: dict | None) -> list[float]:
    """When each line ends: at the first pause after its singing has begun, when enough of its time is
    left after that pause; otherwise where the next line begins. A line whose time holds no singing
    is left to the next line. No line lasts longer than LINE_MAX (a lead instrument in an interlude
    can hide the pause)."""
    ends = []
    for index, start in enumerate(starts):
        following = starts[index + 1] if index + 1 < len(starts) else None
        if not voice:
            ends.append(start + LAST_LINE if following is None else min(following, start + LINE_MAX))
            continue
        nxt = following if following is not None else max(voice["duration"], start + LAST_LINE)
        inside = next((p for p in voice["pauses"] if p[0] <= start < p[1]), None)
        sung_from = inside[1] if inside else start
        if sung_from >= nxt - 1:
            ends.append(min(nxt, start + LINE_MAX))
            continue
        pause = next((p for p in voice["pauses"] if sung_from + 0.5 <= p[0] <= nxt - LINE_LEFT_MIN), None)
        ends.append(min(max(start + 0.5, pause[0] + LINE_TAIL) if pause else nxt, start + LINE_MAX))
    return ends


def decoded_samples(path: Path):
    """A track as mono 16-bit samples at VOICE_RATE, through ffmpeg."""
    result = subprocess.run(
        [FFMPEG, "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(VOICE_RATE), "-f", "s16le", "-"],
        capture_output=True,
        timeout=180,
        check=True,
    )
    samples = array.array("h")
    samples.frombytes(result.stdout[: len(result.stdout) // 2 * 2])
    if sys.byteorder != "little":
        samples.byteswap()
    return samples


def parse_lrc_lyrics(path: Path, voice: dict | None = None) -> dict | None:
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None
    entries = []
    for raw in text.splitlines():
        stamps = LRC_LINE.findall(raw)
        body, words = lrc_words(LRC_LINE.sub("", raw))
        if not stamps or not body:
            continue
        for minutes, seconds in stamps:
            entries.append((int(minutes) * 60 + float(seconds.replace(":", ".")), body, words))
    entries.sort(key=lambda entry: entry[0])
    ends = line_ends([entry[0] for entry in entries], voice)
    lines = []
    for (start, body, words), end in zip(entries, ends):
        line = {"start": start, "end": round(end, 3), "text": body}
        if words:
            line["words"] = [
                dict(word, end=max(word["start"] + 0.01, min(word["end"] if word["end"] is not None else end, max(end, word["start"] + 0.01))))
                for word in words
            ]
        lines.append(line)
    return {"lines": lines, "wordTimed": any("words" in line for line in lines)} if lines else None


LYRIC_PARSERS = {".json": parse_json_lyrics, ".ass": parse_ass_lyrics, ".lrc": parse_lrc_lyrics}
LYRIC_RANK = {".json": 0, ".ass": 1, ".lrc": 2}


# --------------------------------------------------------------------------- library

class Library:
    def __init__(self, root: Path, cache_dir: Path) -> None:
        self.root = root
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.probe_path = cache_dir / "probe.json"
        try:
            self.probe_cache: dict = json.loads(self.probe_path.read_text())
        except (OSError, ValueError):
            self.probe_cache = {}
        self.lock = threading.Lock()
        self.transcode_locks: dict[str, threading.Lock] = {}
        self.voice_locks: dict[str, threading.Lock] = {}
        self.warming = False
        self.songs: dict[str, dict] = {}
        self.scanned_at = 0.0

    # -- probing ---------------------------------------------------------

    def probe(self, path: Path) -> dict:
        try:
            stat = path.stat()
        except OSError:
            return {}
        key = f"{path}|{stat.st_size}|{int(stat.st_mtime)}"
        hit = self.probe_cache.get(key)
        if hit is not None:
            return hit
        info: dict = {}
        if FFPROBE:
            try:
                out = subprocess.run(
                    [FFPROBE, "-v", "error", "-show_entries",
                     "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", str(path)],
                    capture_output=True, text=True, timeout=20,
                )
                data = json.loads(out.stdout or "{}")
                duration = (data.get("format") or {}).get("duration")
                if duration:
                    info["duration"] = round(float(duration), 2)
                for stream in data.get("streams") or []:
                    if stream.get("codec_type") == "video" and "videoCodec" not in info:
                        info["videoCodec"] = stream.get("codec_name")
                        info["width"] = stream.get("width")
                        info["height"] = stream.get("height")
            except (OSError, ValueError, subprocess.SubprocessError):
                info = {}
        self.probe_cache[key] = info
        return info

    def save_probe_cache(self) -> None:
        try:
            tmp = self.probe_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.probe_cache))
            tmp.replace(self.probe_path)
        except OSError:
            pass

    # -- scanning --------------------------------------------------------

    def files(self):
        root_depth = len(self.root.parts)
        for folder, dirs, names in os.walk(self.root):
            depth = len(Path(folder).parts) - root_depth
            dirs[:] = [] if depth >= MAX_DEPTH else [d for d in dirs if not d.startswith(".")]
            for name in names:
                if not name.startswith("."):
                    yield Path(folder) / name

    def scan(self) -> None:
        groups: dict[str, dict] = {}
        for path in self.files():
            name = path.name
            match = MEDIA_ID.search(name)
            if not match or ".transcribe." in name:
                continue
            ext = path.suffix.lower()
            group = groups.setdefault(match.group(1), {"original": [], "backing": [], "video": [], "lyrics": []})
            instrumental = name.count("(Instrumental)")
            vocals = name.count("(Vocals)")
            if ext in VIDEO_EXT:
                group["video"].append(path)
            elif ext in AUDIO_EXT:
                if instrumental == 0 and vocals == 0:
                    group["original"].append(path)
                elif vocals == 0:
                    group["backing"].append((instrumental, path))
            elif ext in LYRIC_EXT:
                # Lyrics made from a re-separated backing track are noise; fewer passes is better.
                group["lyrics"].append((instrumental, LYRIC_RANK[ext], path))

        songs: dict[str, dict] = {}
        for media_id, group in groups.items():
            original = max(group["original"], key=lambda p: p.stat().st_size, default=None)
            backing = min(group["backing"], key=lambda item: (item[0], -item[1].stat().st_size), default=(0, None))[1]
            video = min(group["video"], key=lambda p: (0 if ".preview." in p.name else 1, len(p.name)), default=None)
            if not (original or backing):
                continue
            lyrics_path, lyrics = None, None
            for _, _, candidate in sorted(group["lyrics"], key=lambda item: (item[0], item[1], -item[2].stat().st_size)):
                parsed = LYRIC_PARSERS[candidate.suffix.lower()](candidate)
                if parsed and parsed["lines"]:
                    lyrics_path, lyrics = candidate, parsed
                    break
            title_source = original or backing
            title = title_source.name[: MEDIA_ID.search(title_source.name).start()].strip(" _-") or media_id
            audio_info = self.probe(original or backing)
            video_info = self.probe(video) if video else {}
            newest = max(p.stat().st_mtime for p in (original, backing, video, lyrics_path) if p)
            songs[media_id] = {
                "id": media_id,
                "title": title,
                "duration": audio_info.get("duration") or video_info.get("duration"),
                "original": original,
                "backing": backing,
                "video": video,
                "videoCodec": video_info.get("videoCodec"),
                "videoHeight": video_info.get("height"),
                "lyrics": lyrics,
                "lyricsPath": lyrics_path,
                "modified": newest,
            }
        self.save_probe_cache()
        with self.lock:
            self.songs = songs
            self.scanned_at = time.time()

    def voice(self, song: dict) -> dict | None:
        """The song's pauses (find_voice_pauses), measured once (1-2 s) and kept in the cache folder
        until the original or the backing track changes. None without both tracks or ffmpeg."""
        original, backing = song.get("original"), song.get("backing")
        if not (FFMPEG and original and backing):
            return None
        try:
            key = "v1|" + "|".join(str(part) for p in (original, backing) for part in (p.name, p.stat().st_size, p.stat().st_mtime))
        except OSError:
            return None
        kept_path = self.cache_dir / "voice" / f"{song['id']}.json"

        def kept() -> dict | None:
            try:
                saved = json.loads(kept_path.read_text())
                return saved["voice"] if saved.get("key") == key else None
            except (OSError, ValueError, KeyError, TypeError):
                return None

        found = kept()
        if found is not None:
            return found
        with self.lock:
            lock = self.voice_locks.setdefault(song["id"], threading.Lock())
        with lock:
            found = kept()
            if found is not None:
                return found
            try:
                samples = [decoded_samples(original), decoded_samples(backing)]
            except (OSError, subprocess.SubprocessError) as error:
                log(f"voice: {song['id']} not measured: {error}")
                return None
            voice = find_voice_pauses(*samples)
            try:
                kept_path.parent.mkdir(parents=True, exist_ok=True)
                kept_path.write_text(json.dumps({"key": key, "voice": voice}))
            except OSError:
                pass
            log(f"voice: {song['id']} has {len(voice['pauses'])} pauses")
            return voice

    def lyrics(self, song: dict) -> dict:
        """The song's lyrics for the TV; lines from an LRC file end where the singing stops."""
        path = song.get("lyricsPath")
        if path is not None and path.suffix.lower() == ".lrc":
            parsed = parse_lrc_lyrics(path, self.voice(song))
            if parsed:
                return parsed
        return song["lyrics"] or {"lines": [], "wordTimed": False}

    def current(self) -> dict[str, dict]:
        if time.time() - self.scanned_at > RESCAN_AFTER:
            self.scan()
        return self.songs

    def public_list(self) -> list[dict]:
        rows = []
        for song in sorted(self.current().values(), key=lambda s: -s["modified"]):
            lyrics = song["lyrics"]
            rows.append({
                "id": song["id"],
                "title": song["title"],
                "duration": song["duration"],
                "hasOriginal": song["original"] is not None,
                "hasBacking": song["backing"] is not None,
                "hasVideo": song["video"] is not None,
                "videoCodec": song["videoCodec"],
                "videoHeight": song["videoHeight"],
                "hasLyrics": lyrics is not None,
                "wordTimed": bool(lyrics and lyrics["wordTimed"]),
                "lineCount": len(lyrics["lines"]) if lyrics else 0,
            })
        return rows

    # -- H.264 copies ----------------------------------------------------

    def h264_copy(self, song: dict) -> Path | None:
        """An H.264 copy of the song's video, made once and kept in the cache."""
        source: Path = song["video"]
        if song["videoCodec"] == "h264":
            return source
        if not FFMPEG:
            return None
        stat = source.stat()
        digest = hashlib.sha1(f"{source}|{stat.st_size}|{int(stat.st_mtime)}".encode()).hexdigest()[:16]
        target = self.cache_dir / f"{song['id']}-{digest}-h264.mp4"
        with self.lock:
            lock = self.transcode_locks.setdefault(str(target), threading.Lock())
        with lock:
            if target.exists():
                return target
            partial = target.with_suffix(".partial.mp4")
            for encoder in (["-c:v", "h264_videotoolbox", "-b:v", "5M"], ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21"]):
                command = [FFMPEG, "-v", "error", "-y", "-i", str(source), "-map", "0:v:0", "-an",
                           *encoder, "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(partial)]
                try:
                    done = subprocess.run(command, capture_output=True, timeout=900)
                except (OSError, subprocess.SubprocessError):
                    continue
                if done.returncode == 0 and partial.exists() and partial.stat().st_size > 0:
                    partial.replace(target)
                    trim_files(self.copies(), COPIES_KEEP, keep=target)
                    return target
            partial.unlink(missing_ok=True)
            return None

    def copies(self) -> list[Path]:
        """The H.264 copies kept in the cache."""
        return list(self.cache_dir.glob("*-h264.mp4"))

    def clear_copies(self) -> None:
        for path in self.copies():
            path.unlink(missing_ok=True)

    def warm_up(self) -> None:
        """Once a TV has needed one H.264 copy, make the others so later songs start at once."""
        with self.lock:
            if self.warming:
                return
            self.warming = True

        def run() -> None:
            for song in list(self.songs.values()):
                if song["video"] is not None and song["videoCodec"] != "h264":
                    self.h264_copy(song)

        threading.Thread(target=run, daemon=True).start()


# --------------------------------------------------------------------------- online MVs

YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}")
BILIBILI_ID = re.compile(r"BV[0-9A-Za-z]{10}")
# The picture only, since the sound comes from the song package: H.264, which every TV decodes,
# over plain HTTP, so the bytes can be passed on with Range.
MV_FORMAT = ("bv*[vcodec^=avc1][height<=1080][protocol^=http]/bv*[vcodec^=avc][height<=1080][protocol^=http]"
             "/b[vcodec^=avc1][protocol^=http]")
MV_KEEP = 3 * 3600.0     # seconds an address is used before it is looked up again
MV_REST = 1200.0         # seconds without lookups on a platform that says it has had too many
MV_RETRY = 300.0         # seconds before a song that had no MV is tried again
MV_LOOKUP = 45.0         # seconds a lookup may take
MV_CHUNK = 8 * 1024 * 1024  # platforms slow down one long download; they serve short ranges at full speed
MV_CACHE_MB = 300        # megabytes of online MVs kept on disk, unless the settings say otherwise; 0 keeps none
MV_CACHE_MB_MAX = 20000
COPIES_KEEP = 2 * 1024 ** 3  # bytes of H.264 copies kept; the least recently played go first


def folder_use(files) -> dict:
    """How many of `files` there are and what they weigh."""
    total = count = 0
    for path in files:
        try:
            total += path.stat().st_size
            count += 1
        except OSError:
            pass
    return {"bytes": total, "files": count}


def trim_files(files, limit: int, keep: Path | None = None) -> int:
    """Deletes the least recently used of `files` until they weigh `limit` or less. Returns how many went."""
    aged = []
    for path in files:
        try:
            stat = path.stat()
            aged.append((stat.st_mtime, stat.st_size, path))
        except OSError:
            pass
    total = sum(size for _, size, _ in aged)
    gone = 0
    for _, size, path in sorted(aged, key=lambda item: item[0]):
        if total <= limit:
            break
        if keep is not None and path == keep:
            continue
        try:
            path.unlink()
        except OSError:
            continue
        total -= size
        gone += 1
    return gone


def used_now(path: Path) -> None:
    """Marks a kept file as just played, so it is the last to be deleted."""
    try:
        os.utime(path)
    except OSError:
        pass


def read_settings(path: Path | None) -> dict:
    try:
        kept = json.loads(path.read_text("utf-8")) if path else {}
    except (OSError, ValueError):
        kept = {}
    return kept if isinstance(kept, dict) else {}


def write_setting(path: Path | None, name: str, value) -> None:
    """Changes one value in the settings file and leaves the others."""
    if not path:
        return
    kept = read_settings(path)
    kept[name] = value
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(kept), "utf-8")
    except OSError as error:
        log(f"settings: not saved ({error})")


def source_url(media_id: str) -> str | None:
    """The page a song came from, read from the id in its file names."""
    if BILIBILI_ID.fullmatch(media_id):
        return f"https://www.bilibili.com/video/{media_id}"
    if YOUTUBE_ID.fullmatch(media_id):
        return f"https://www.youtube.com/watch?v={media_id}"
    return None


def find_ytdlp() -> list[str] | None:
    """The command that runs yt-dlp: the one on the PATH, or the one VocalFlow Studio carries."""
    tool = find_tool("yt-dlp")
    if tool:
        return [tool]
    for apps in (Path("/Applications"), Path.home() / "Applications"):
        folder = apps / "VocalFlow Studio.app" / "Contents" / "Resources" / "python-runtime" / "python" / "bin"
        for python in sorted(folder.glob("python3.*")):
            if python.suffix[1:].isdigit() and os.access(python, os.X_OK):
                node = folder / "node"
                return [str(python), "-s", "-m", "yt_dlp", *(["--js-runtimes", f"node:{node}"] if node.exists() else [])]
    return None


def open_range(url: str, headers: dict, start: int, end: int, timeout: float = 20.0):
    return urllib.request.urlopen(urllib.request.Request(url, headers={**headers, "Range": f"bytes={start}-{end}"}),
                                  timeout=timeout)


class OnlineVideos:
    """The MV of a song whose package has no video, played from where the song came from.

    Studio no longer saves the MV with a song; its own Room plays the picture from the platform.
    The TV gets the same picture through this server: yt-dlp finds the address of an H.264
    stream, and /media/<id>/mv passes its bytes on, so a TV that cannot reach the platform, or
    cannot send the headers the platform asks for, still plays it. An address lasts a few hours
    and is looked up again after that.

    With a cache folder and a limit above zero, an MV that has been found is also saved there in
    the background, and from then on it is played from the file: no lookup, no waiting, and it
    still plays when the platform turns this network away. The files may weigh `limit` together;
    the least recently played are deleted first, and an MV larger than the limit is not saved.

    A song's entry is "pending" while it is looked up, then "ready" or "none".
    """

    def __init__(self, ytdlp: list[str] | None, look_up=None, cache_dir: Path | None = None,
                 limit_mb: int = 0) -> None:
        self.ytdlp = ytdlp
        self.look_up = look_up or self.ask_ytdlp
        self.enabled = bool(ytdlp or look_up)
        self.cache_dir = cache_dir
        self.limit = self.megabytes(limit_mb) if cache_dir else 0
        self.saving: set[str] = set()
        self.one_save = threading.Lock()
        self.changed = threading.Condition()
        self.entries: dict[str, dict] = {}
        self.slots = threading.Semaphore(2)
        self.resting: dict[str, float] = {}  # platform host -> when lookups there may start again

    @staticmethod
    def megabytes(value) -> int:
        try:
            return max(0, min(MV_CACHE_MB_MAX, int(value))) << 20
        except (TypeError, ValueError):
            return 0

    def offers(self, media_id: str) -> bool:
        return (self.enabled or self.kept(media_id) is not None) and source_url(media_id) is not None

    def kept_files(self) -> list[Path]:
        return list(self.cache_dir.glob("*.mp4")) if self.cache_dir and self.cache_dir.is_dir() else []

    def kept(self, media_id: str) -> Path | None:
        """The saved MV of a song, when there is one."""
        if not self.cache_dir or source_url(media_id) is None:
            return None
        path = self.cache_dir / f"{media_id}.mp4"
        return path if path.is_file() else None

    def use(self) -> dict:
        return {**folder_use(self.kept_files()), "limitMb": self.limit >> 20}

    def set_limit(self, megabytes) -> None:
        self.limit = self.megabytes(megabytes) if self.cache_dir else 0
        trim_files(self.kept_files(), self.limit)

    def clear(self) -> None:
        if not self.cache_dir or not self.cache_dir.is_dir():
            return
        for path in [*self.cache_dir.glob("*.mp4"), *self.cache_dir.glob("*.part")]:
            path.unlink(missing_ok=True)

    def save(self, media_id: str, entry: dict) -> None:
        """Downloads a found MV into the cache, a short range at a time, and plays it from there afterwards."""
        size = entry["size"]
        target = self.cache_dir / f"{media_id}.mp4"
        partial = target.with_suffix(".part")
        try:
            with self.one_save:
                self.cache_dir.mkdir(parents=True, exist_ok=True)
                position = 0
                with open(partial, "wb") as out:
                    while position < size:
                        last = min(position + MV_CHUNK - 1, size - 1)
                        with open_range(entry["url"], entry["headers"], position, last) as source:
                            while position <= last:
                                block = source.read(min(256 * 1024, last - position + 1))
                                if not block:
                                    break
                                out.write(block)
                                position += len(block)
                        if position <= last:
                            raise OSError("the platform sent fewer bytes than it promised")
                partial.replace(target)
        except (OSError, http.client.HTTPException) as error:
            log(f"mv: {media_id} not kept: {error}")
            partial.unlink(missing_ok=True)
            return
        finally:
            self.saving.discard(media_id)
        with self.changed:
            if self.entries.get(media_id) is entry:
                entry.update(file=target, until=float("inf"))
        trim_files(self.kept_files(), self.limit, keep=target)
        use = self.use()
        log(f"mv: {media_id} kept, {size >> 20} MB; {use['bytes'] >> 20} of {use['limitMb']} MB used")

    def want(self, media_id: str) -> dict | None:
        """The song's entry, starting a lookup when there is none that still holds."""
        if not self.offers(media_id):
            return None
        with self.changed:
            entry = self.entries.get(media_id)
            if entry and (entry["state"] == "pending" or time.time() < entry["until"]):
                if "file" not in entry or entry["file"].is_file():
                    return entry
            saved = self.kept(media_id)
            if saved is not None:
                entry = self.entries[media_id] = {"state": "ready", "until": float("inf"), "file": saved,
                                                  "size": saved.stat().st_size, "height": None}
                return entry
            if not self.enabled:
                return None
            entry = self.entries[media_id] = {"state": "pending", "until": 0.0}
        threading.Thread(target=self.find, args=(media_id, entry), daemon=True).start()
        return entry

    def find(self, media_id: str, entry: dict) -> None:
        started = time.time()
        page = source_url(media_id)
        host = urlparse(page).hostname or ""
        if time.time() < self.resting.get(host, 0.0):
            # The platform is turning this network away. Asking again only makes that last longer.
            with self.changed:
                entry.update(state="none", until=self.resting[host])
                self.changed.notify_all()
            return
        with self.slots:
            try:
                found = self.look_up(page)
            except Exception as error:  # a lookup must always end the wait
                log(f"mv: {media_id}: {error}")
                found = None
        with self.changed:
            if found:
                entry.update(found, state="ready", until=min(time.time() + MV_KEEP, found.get("until", float("inf"))))
            else:
                entry.update(state="none", until=time.time() + MV_RETRY)
            self.changed.notify_all()
        log(f"mv: {media_id} " + (f"ready, {found.get('height') or '?'}p, {found['size'] >> 20} MB" if found else "none")
            + f" after {time.time() - started:.1f}s")
        if found and self.cache_dir and 0 < found["size"] <= self.limit and media_id not in self.saving:
            self.saving.add(media_id)
            threading.Thread(target=self.save, args=(media_id, entry), daemon=True).start()

    def status(self, media_id: str, wait: float = 0.0) -> dict:
        """What the TV asks before it shows an MV. Waits up to `wait` seconds for a lookup to end."""
        entry = self.want(media_id)
        if entry is None:
            return {"status": "none"}
        deadline = time.time() + wait
        with self.changed:
            while entry["state"] == "pending" and time.time() < deadline:
                self.changed.wait(deadline - time.time())
            if entry["state"] != "ready":
                return {"status": entry["state"]}
            return {"status": "ready", "url": f"/media/{media_id}/mv", "height": entry.get("height")}

    def ready(self, media_id: str) -> dict | None:
        with self.changed:
            entry = self.entries.get(media_id)
            if entry and "file" in entry and not entry["file"].is_file():
                # The saved MV was deleted (the cache was emptied or trimmed): look it up again.
                del self.entries[media_id]
                return None
            return entry if entry and entry["state"] == "ready" else None

    def forget(self, media_id: str, entry: dict) -> None:
        """Drops an address the platform no longer honours, so the next ask looks it up again."""
        with self.changed:
            if self.entries.get(media_id) is entry:
                del self.entries[media_id]

    def ask_ytdlp(self, page: str) -> dict | None:
        command = [*self.ytdlp, "--no-playlist", "--no-warnings", "--socket-timeout", "20", "-f", MV_FORMAT,
                   "-O", "%(.{url,http_headers,height})j", page]
        try:
            done = subprocess.run(command, capture_output=True, text=True, timeout=MV_LOOKUP)
        except (OSError, subprocess.SubprocessError):
            return None
        if done.returncode != 0 and re.search(r"HTTP Error 429|not a bot", done.stderr or ""):
            host = urlparse(page).hostname or ""
            self.resting[host] = time.time() + MV_REST
            log(f"mv: {host} is turning requests away; no lookups there for {int(MV_REST / 60)} minutes")
        line = next((text for text in reversed(done.stdout.splitlines()) if text.startswith("{")), None)
        if done.returncode != 0 or line is None:
            return None
        try:
            info = json.loads(line)
        except ValueError:
            return None
        url = info.get("url")
        if not isinstance(url, str) or not re.match(r"https?://", url):
            return None
        headers = {str(name): str(value) for name, value in (info.get("http_headers") or {}).items()}
        try:
            with open_range(url, headers, 0, 0) as answer:
                size = int((answer.headers.get("Content-Range") or "").rpartition("/")[2])
        except (OSError, ValueError):
            return None  # no Range, no seeking: not a stream the TV can play
        found = {"url": url, "headers": headers, "size": size, "height": info.get("height")}
        # Both platforms write the time the address stops working into it.
        stamp = parse_qs(urlparse(url).query)
        for name in ("expire", "deadline"):
            if stamp.get(name, [""])[0].isdigit():
                found["until"] = int(stamp[name][0]) - 600.0
        return found


# --------------------------------------------------------------------------- lyrics in the MV

TEXT_TOOL_SOURCE = Path(__file__).with_name("text_lines.swift")
TEXT_FRAMES = 14          # pictures read from an MV, spread over 12% to 92% of the song
TEXT_RETRY = 600.0        # seconds before a song whose MV could not be read is tried again
TEXT_TOKEN = re.compile(r"[\u3400-\u9fff]|[a-z0-9']+")


def text_tokens(text: str) -> list[str]:
    """One Chinese character or one Latin word a token, as the lyrics are compared elsewhere."""
    return TEXT_TOKEN.findall(text.lower())


def sung_line(text: list[str], lyrics: list[list[str]]) -> bool:
    """Whether a line of text seen in the MV is one of the song's lines, or most of one."""
    if len(text) < 2:
        return False
    for line in lyrics:
        matcher = SequenceMatcher(None, text, line, autojunk=False)
        longest = matcher.find_longest_match(0, len(text), 0, len(line)).size
        if longest >= 2 and sum(block.size for block in matcher.get_matching_blocks()) >= 0.6 * len(text):
            return True
    return False


def judge_mv_text(frames: list[list[dict]], lyrics: list[str]) -> dict:
    """
    Whether an MV shows the song's lyrics itself, from the text read in a few of its pictures
    (each a list of {"text", "y"}). Where the text sits says little: a lyric video puts its lines
    in the middle, a concert at the bottom, a karaoke video fills the screen. Two ways count:

    - the text is the song's own lines: most of a line's words are in one of the lyric lines
      (recognition gets some words wrong on both sides), in 30% of the pictures, three lines or more;
    - or lines of some length that change from picture to picture, in half the pictures. This is
      for songs whose own lyrics are poor, which are the ones that need the MV's most. A title, a
      channel's mark or a credit stays the same from picture to picture and is left out.
    """
    sung = [tokens for tokens in (text_tokens(line) for line in lyrics) if tokens]
    read = len(frames)
    texts = [[str(found.get("text") or "") for found in frame] for frame in frames]

    hits, seen = 0, set()
    for frame in texts:
        found = [text for text in frame if sung_line(text_tokens(text), sung)]
        hits += bool(found)
        seen.update(found)

    def alike(one: list[str], other: list[str]) -> bool:
        return SequenceMatcher(None, one, other, autojunk=False).ratio() >= 0.7

    long_lines = [[tokens for tokens in map(text_tokens, frame) if len(tokens) >= 4] for frame in texts]
    changing, kinds = 0, []
    for frame in long_lines:
        moving = [tokens for tokens in frame
                  if sum(any(alike(tokens, other) for other in others) for others in long_lines) < max(2, 0.3 * read)]
        changing += bool(moving)
        for tokens in moving:
            if not any(alike(tokens, kind) for kind in kinds):
                kinds.append(tokens)

    if read < TEXT_FRAMES // 2:
        captions = None  # too little to tell
    else:
        by_lyrics = bool(sung) and hits >= max(3, round(0.3 * read)) and len(seen) >= 3
        by_lines = changing >= max(4, round(0.5 * read)) and len(kinds) >= max(4, round(0.4 * changing))
        captions = by_lyrics or by_lines
    return {"captions": captions, "frames": read, "hits": hits, "lines": len(seen), "changing": changing}


class MvText:
    """
    Whether each song's MV carries its own lyrics, so the TV and Studio can leave theirs out while
    that MV is on screen. A few pictures of the MV are read with macOS's own text recognition
    (text_lines.swift, built here with swiftc on first use) and compared with the song's lyrics.
    One check a song, one at a time; the answers are kept in the cache folder.
    """

    def __init__(self, cache_dir: Path, videos: "OnlineVideos", read=None) -> None:
        self.cache_dir = cache_dir
        self.file = cache_dir / "mv-text.json"
        self.videos = videos
        self.read = read or self.read_frames
        self.known: dict[str, dict] = {}
        try:
            loaded = json.loads(self.file.read_text(encoding="utf-8"))
            self.known = {key: value for key, value in loaded.items() if isinstance(value, dict)}
        except (OSError, ValueError, AttributeError):
            pass
        self.tried: dict[str, float] = {}
        self.busy: set[str] = set()
        self.one = threading.Lock()
        self.changed = threading.Condition()
        self.tool_path: str | None = None
        self.tool_failed = False

    def captions(self, media_id: str) -> bool | None:
        entry = self.known.get(media_id)
        return entry.get("captions") if entry else None

    def want(self, song: dict | None) -> None:
        """Starts a check of the song's MV unless it is known, under way or tried a short while ago."""
        if not song or not song.get("lyrics"):
            return
        media_id = song["id"]
        with self.changed:
            if media_id in self.known or media_id in self.busy or time.time() < self.tried.get(media_id, 0.0):
                return
            if song.get("video") is None and not self.videos.offers(media_id):
                return
            self.busy.add(media_id)
        threading.Thread(target=self.check, args=(song,), daemon=True).start()

    def status(self, song: dict, wait: float = 0.0) -> dict:
        self.want(song)
        deadline = time.time() + wait
        with self.changed:
            while song["id"] in self.busy and time.time() < deadline:
                self.changed.wait(deadline - time.time())
            entry = self.known.get(song["id"])
            return {"captions": entry.get("captions") if entry else None, "checking": song["id"] in self.busy}

    def source(self, song: dict) -> tuple[str, dict] | None:
        """Where the pictures are read from: the song's own video, the saved MV, or the online one."""
        if song.get("video") is not None:
            return str(song["video"]), {}
        media_id = song["id"]
        kept = self.videos.kept(media_id)
        if kept is not None:
            return str(kept), {}
        if self.videos.status(media_id, wait=60.0)["status"] != "ready":
            return None
        entry = self.videos.ready(media_id)
        if not entry:
            return None
        if "file" in entry:
            return str(entry["file"]), {}
        return entry["url"], entry["headers"]

    def check(self, song: dict) -> None:
        media_id = song["id"]
        result = None
        try:
            with self.one:
                found = self.source(song)
                frames = self.read(found[0], found[1], float(song.get("duration") or 0)) if found else None
                if frames is not None:
                    lyrics = [line["text"] for line in song["lyrics"]["lines"]]
                    result = judge_mv_text(frames, self.plain(lyrics))
        except Exception as error:  # a check must always end
            log(f"mv text: {media_id}: {type(error).__name__}: {error}")
        with self.changed:
            self.busy.discard(media_id)
            if result is None or result["captions"] is None:
                self.tried[media_id] = time.time() + TEXT_RETRY
            else:
                self.known[media_id] = dict(result, checked=int(time.time()))
                self.save()
            self.changed.notify_all()
        if result is not None:
            log(f"mv text: {media_id} {'has' if result['captions'] else 'has no'} lyrics of its own "
                f"({result['hits']} of {result['frames']} pictures, {result['lines']} lines)")

    def save(self) -> None:
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            scratch = self.file.with_suffix(".tmp")
            scratch.write_text(json.dumps(self.known, ensure_ascii=False, indent=1), encoding="utf-8")
            scratch.replace(self.file)
        except OSError as error:
            log(f"mv text: not saved: {error}")

    def tool(self) -> str | None:
        """The text reader, built from its Swift source when it is missing or older than the source."""
        if self.tool_path or self.tool_failed:
            return self.tool_path
        built = self.cache_dir / "text_lines"
        try:
            if not built.exists() or built.stat().st_mtime < TEXT_TOOL_SOURCE.stat().st_mtime:
                self.cache_dir.mkdir(parents=True, exist_ok=True)
                done = subprocess.run(["/usr/bin/swiftc", "-O", str(TEXT_TOOL_SOURCE), "-o", str(built)],
                                      capture_output=True, text=True, timeout=600)
                if done.returncode != 0:
                    raise OSError(done.stderr.strip()[-300:] or "swiftc failed")
            self.tool_path = str(built)
        except (OSError, subprocess.SubprocessError) as error:
            log(f"mv text: no text reader: {error}")
            self.tool_failed = True
        return self.tool_path

    def plain(self, lines: list[str]) -> list[str]:
        """The lines in Simplified characters, as the text reader gives the MV's words."""
        tool = self.tool()
        if not tool or not lines:
            return lines
        try:
            done = subprocess.run([tool, "--plain"], input="\n".join(line.replace("\n", " ") for line in lines),
                                  capture_output=True, text=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            return lines
        out = done.stdout.splitlines()
        return out if len(out) == len(lines) else lines

    def read_frames(self, source: str, headers: dict, duration: float) -> list[list[dict]] | None:
        tool = self.tool()
        if not tool or not FFMPEG or duration <= 0:
            return None
        sent = "".join(f"{name}: {value}\r\n" for name, value in headers.items())
        with tempfile.TemporaryDirectory() as folder:
            pictures = []
            for index in range(TEXT_FRAMES):
                at = duration * (0.12 + 0.8 * index / (TEXT_FRAMES - 1))
                picture = f"{folder}/{index:02d}.jpg"
                command = [FFMPEG, "-v", "error", "-nostdin", *(["-headers", sent] if sent else []),
                           "-ss", f"{at:.1f}", "-i", source, "-frames:v", "1", "-vf", "scale=960:-2", "-y", picture]
                try:
                    subprocess.run(command, capture_output=True, timeout=40)
                except subprocess.SubprocessError:
                    continue
                if os.path.exists(picture):
                    pictures.append(picture)
            if not pictures:
                return None
            done = subprocess.run([tool, *pictures], capture_output=True, text=True, timeout=180)
        frames = []
        for line in done.stdout.splitlines():
            try:
                frames.append([{"text": str(found["text"]), "y": float(found["y"]) + float(found["h"]) / 2}
                               for found in json.loads(line) if found.get("confidence", 0) >= 0.3])
            except (ValueError, TypeError, KeyError):
                frames.append([])
        return frames

    def sweep(self, songs: list[dict]) -> None:
        """Checks, one after another, the songs whose MV is already on this Mac; the others wait until asked for."""
        for song in songs:
            if song.get("lyrics") and song["id"] not in self.known and (
                    song.get("video") is not None or self.videos.kept(song["id"]) is not None):
                self.want(song)
                with self.changed:
                    while song["id"] in self.busy:
                        self.changed.wait(5.0)


# --------------------------------------------------------------------------- song queue

QUEUE_LIMIT = 60
TV_GONE_AFTER = 45.0   # seconds without a poll before the TV counts as away
NOW_GONE_AFTER = 25.0  # seconds without a report before "now playing" is dropped
MAKE_SECONDS = 90  # a new song on the Mac mini, before any has been timed here
ACTIONS = {"toggle", "role", "restart", "next", "lyrics", "rewind", "forward", "keyup", "keydown", "keyreset", "intro"}  # what a phone may ask the TV to do
# One step on a volume or a setting the TV offered in its report: "set:<name>:<-1 or 1>".
SET_ACTION = re.compile(r"set:[a-z]{1,16}:(-1|1)")


def tv_controls(rows) -> list[dict]:
    """The volumes and settings the TV says a phone may step, as the phones get them."""
    kept = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict) or not re.fullmatch(r"[a-z]{1,16}", str(row.get("id") or "")):
            continue
        kept.append({name: str(row.get(name) or "")[:60] for name in ("id", "label", "value", "group")})
    return kept[:24]

PUBLIC_ITEM = ("id", "title", "requestedBy", "status", "songId", "error")


PEOPLE_SONGS = 80  # songs kept for each name, the most recent first
PEOPLE_NAMES = 60  # names kept, the most recently heard first


def person_key(name: str) -> str:
    """One person however the name was typed: "Xiaoman", " xiaoman " and "XIAOMAN" are the same."""
    return re.sub(r"\s+", "", name).casefold()


class People:
    """
    What each person in the room has asked for, by the name typed on the request page, so a phone
    can show "我点过的" and ask for one of them again. Kept beside the queue (people.json) and
    shared by every phone on the Wi-Fi: a name is not an account. A request without a name is not
    kept. A song is known by its library id, or by the video id in its link until it is made.
    """

    def __init__(self, path: Path | None) -> None:
        self.path = path
        self.lock = threading.Lock()
        self.people: dict[str, dict] = {}
        try:
            rows = json.loads(path.read_text(encoding="utf-8")) if path else {}
        except (OSError, ValueError):
            rows = {}
        for key, person in (rows.items() if isinstance(rows, dict) else []):
            if isinstance(person, dict) and isinstance(person.get("songs"), list):
                songs = [song for song in person["songs"] if isinstance(song, dict) and song.get("key")]
                self.people[key] = {"name": str(person.get("name") or key)[:24], "last": float(person.get("last") or 0),
                                    "songs": songs[:PEOPLE_SONGS]}

    @staticmethod
    def song_key(song_id: str, link: str) -> str:
        return song_id or next(iter(media_ids([link])), "") or link

    def add(self, name: str, title: str, song_id: str, link: str) -> None:
        key = person_key(name)
        if not key:
            return
        now = time.time()
        song_key = self.song_key(song_id, link)
        with self.lock:
            person = self.people.setdefault(key, {"name": name, "last": now, "songs": []})
            person.update(name=name, last=now)
            old = next((song for song in person["songs"] if song["key"] == song_key), None)
            if old:
                person["songs"].remove(old)
            person["songs"].insert(0, {"key": song_key, "title": title[:200], "songId": song_id or None, "input": link or None,
                                       "count": (old["count"] if old else 0) + 1, "last": now})
            del person["songs"][PEOPLE_SONGS:]
            for gone in sorted(self.people, key=lambda other: self.people[other]["last"], reverse=True)[PEOPLE_NAMES:]:
                del self.people[gone]
            self.save()

    def retitle(self, name: str, song_key: str, title: str) -> None:
        """The video's own title for a song a person asked for by its link, once it is known."""
        with self.lock:
            person = self.people.get(person_key(name))
            song = next((song for song in person["songs"] if song["key"] == song_key), None) if person else None
            if song is None or song.get("title") == title[:200]:
                return
            song["title"] = title[:200]
            self.save()

    def forget(self, name: str, song_key: str) -> None:
        """Takes one song off a person's list, or the whole list when no song is named."""
        key = person_key(name)
        with self.lock:
            person = self.people.get(key)
            if person is None:
                return
            if song_key:
                person["songs"] = [song for song in person["songs"] if song["key"] != song_key]
            if not song_key or not person["songs"]:
                del self.people[key]
            self.save()

    def of(self, name: str, library: dict) -> dict:
        """A person's songs, the most recent first, each with the library id it can be asked for by now."""
        with self.lock:
            person = self.people.get(person_key(name))
            songs = [dict(song) for song in (person["songs"] if person else [])]
        for song in songs:
            if song["songId"] not in library:
                # A link asked for before it was made: the library may hold it by now.
                song["songId"] = next((found for found in media_ids([song["input"] or ""]) if found in library), None)
                if song["songId"]:
                    song["title"] = library[song["songId"]]["title"]
        return {"name": person["name"] if person else name, "songs": songs}

    def names(self) -> list[dict]:
        with self.lock:
            people = sorted(self.people.values(), key=lambda person: person["last"], reverse=True)
            return [{"name": person["name"], "songs": len(person["songs"]),
                     "asked": sum(song["count"] for song in person["songs"]), "last": person["last"]} for person in people]

    def save(self) -> None:
        """Call with `lock` held."""
        if not self.path:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            scratch = self.path.with_name(self.path.name + ".tmp")
            scratch.write_text(json.dumps(self.people, ensure_ascii=False), encoding="utf-8")
            os.replace(scratch, self.path)
        except OSError as error:
            log(f"people: could not save: {error}")


class RoomError(Exception):
    """A request the room cannot take. The message is shown on the phone."""


def picture_type(picture: bytes) -> str:
    if picture[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if picture[:4] == b"RIFF" and picture[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def lan_address() -> str:
    """This machine's address on the local network, for the link a phone opens."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("10.255.255.255", 1))  # sends nothing; it only picks the outgoing interface
        return probe.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        probe.close()


def media_ids(texts: list[str]) -> list[str]:
    """Library ids named by file names ("... [id].wav") and links ("?v=id", "/video/BV...")."""
    found: list[str] = []
    for text in texts:
        found += MEDIA_ID.findall(Path(text).name)
        found += re.findall(r"(?:[?&]v=|youtu\.be/|/shorts/|/embed/|/live/)([A-Za-z0-9_-]{11})", text)
        found += re.findall(r"(BV[0-9A-Za-z]{10})", text)
    return found


LINK_TITLE_TIMEOUT = 6.0  # seconds for each request that asks a platform for a link's title
LINK_HEADERS = {
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://www.bilibili.com/",
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/124.0.0.0 Safari/537.36",
}


def link_video(link: str) -> tuple[str, str] | None:
    """The video a link names, from the address alone: ("bvid" | "aid" | "youtube" | "b23", id)."""
    try:
        parsed = urlparse(link.strip())
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https"):
        return None
    host = re.sub(r"^(www|m)\.", "", (parsed.hostname or "").lower())
    parts = [part for part in parsed.path.split("/") if part]
    query = parse_qs(parsed.query)
    if host == "youtu.be":
        found = parts[0] if parts else ""
        return ("youtube", found) if re.fullmatch(r"[A-Za-z0-9_-]{11}", found) else None
    if host == "youtube.com" or host.endswith(".youtube.com"):
        found = (query.get("v") or [""])[0]
        if not found:
            shaped = re.match(r"^/(?:shorts|embed|live|v)/([^/?#]+)", parsed.path)
            found = shaped.group(1) if shaped else ""
        return ("youtube", found) if re.fullmatch(r"[A-Za-z0-9_-]{11}", found) else None
    if host in ("b23.tv", "bili2233.cn"):
        code = parts[0] if parts else ""
        if re.fullmatch(r"BV[0-9A-Za-z]{10}", code):
            return ("bvid", code)
        return ("b23", code) if re.fullmatch(r"[0-9A-Za-z]{4,16}", code) else None
    if host == "bilibili.com" or host.endswith(".bilibili.com"):
        bvid = re.search(r"BV[0-9A-Za-z]{10}", parsed.path)
        if bvid:
            return ("bvid", bvid.group(0))
        aid = re.search(r"/video/av(\d+)", parsed.path, re.IGNORECASE)
        return ("aid", aid.group(1)) if aid else None
    return None


def link_placeholder(link: str) -> str:
    """
    What the request list shows for a link before its video's title is known: the BV id,
    "YouTube <id>", "b23.tv/<code>", or another site's host and path. Never the host alone.
    Studio's main/lib/linkTitle.ts says the same.
    """
    video = link_video(link)
    if video:
        kind, found = video
        return {"bvid": found, "aid": f"av{found}", "youtube": f"YouTube {found}", "b23": f"b23.tv/{found}"}[kind]
    try:
        parsed = urlparse(link.strip())
    except ValueError:
        return link.strip()
    where = re.sub(r"^www\.", "", parsed.hostname or "") + parsed.path.rstrip("/")
    return (where[:59] + "…" if len(where) > 60 else where) or link.strip()


def title_is_placeholder(title: str, link: str) -> bool:
    """A title that says no more than the link: empty, the link itself, its placeholder, or the bare host."""
    shown = (title or "").strip()
    if not shown or shown == link.strip() or shown == link_placeholder(link):
        return True
    try:
        host = urlparse(link.strip()).hostname or ""
    except ValueError:
        host = ""
    return bool(host) and shown in (host, re.sub(r"^www\.", "", host))


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003 - urllib's signature
        return None


def _json_from(url: str) -> dict | None:
    with urllib.request.urlopen(urllib.request.Request(url, headers=LINK_HEADERS), timeout=LINK_TITLE_TIMEOUT) as response:
        body = json.loads(response.read(1_000_000).decode("utf-8"))
    return body if isinstance(body, dict) else None


def _tidy_title(title: object) -> str | None:
    if not isinstance(title, str):
        return None
    one = " ".join(title.split())
    return one[:200] or None


def link_title(link: str) -> str | None:
    """
    The video's own title, asked of the platform: Bilibili's view API, YouTube's oEmbed, a b23.tv
    short link's redirect first (without loading the page it leads to). None when nobody says.
    """
    video = link_video(link)
    try:
        if video and video[0] == "b23":
            opener = urllib.request.build_opener(_NoRedirect)
            try:
                opener.open(urllib.request.Request(f"https://b23.tv/{video[1]}", headers=LINK_HEADERS),
                            timeout=LINK_TITLE_TIMEOUT).close()
                return None
            except urllib.error.HTTPError as answer:
                target = answer.headers.get("Location") if 300 <= answer.code < 400 else None
            video = link_video(urllib.parse.urljoin("https://b23.tv/", target)) if target else None
        if video and video[0] in ("bvid", "aid"):
            body = _json_from(f"https://api.bilibili.com/x/web-interface/view?{video[0]}={video[1]}")
            data = body.get("data") if body and body.get("code") == 0 else None
            return _tidy_title(data.get("title")) if isinstance(data, dict) else None
        if video and video[0] == "youtube":
            page = quote(f"https://www.youtube.com/watch?v={video[1]}", safe="")
            body = _json_from(f"https://www.youtube.com/oembed?format=json&url={page}")
            return _tidy_title(body.get("title")) if body else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    return None


def search_seconds(row: dict) -> int | None:
    """A search result's length in seconds, or None when it is not known."""
    seconds = row.get("durationSec")
    if isinstance(seconds, (int, float)) and not isinstance(seconds, bool) and seconds >= 0:
        return int(seconds)
    parts = str(row.get("durationLabel") or "").strip().split(":")
    if len(parts) not in (2, 3) or not all(part.isdigit() for part in parts):
        return None
    total = 0
    for part in parts:
        total = total * 60 + int(part)
    return total


def clean_sources(wanted: object) -> list[str]:
    """The known sites in `wanted`, in SEARCH_SOURCES' order."""
    return [site for site in SEARCH_SOURCES if isinstance(wanted, list) and site in wanted]


def song_version(title: str) -> str | None:
    """Which other version of a song a title names: live, cover, remix, instrumental, or None."""
    return next((name for name, words in VERSION_WORDS if words.search(title)), None)


def search_order(row: dict, query: str = "") -> int:
    """
    Where a search result belongs: what looks like one song (0), other short videos (2), unknown
    length (4); one more when the title names another version that the search text did not ask for.
    """
    seconds = search_seconds(row)
    title = str(row.get("title") or "")
    if not seconds:
        band = 2
    else:
        band = 0 if SONG_SECONDS[0] <= seconds <= SONG_SECONDS[1] and not NOT_A_SONG.search(title) else 1
    version = song_version(title)
    return band * 2 + (1 if version and song_version(query) != version else 0)


def rank_search(batches: list[list[dict]], query: str = "") -> list[dict]:
    """
    One list from each platform's results: joined turn by turn, nothing over ten minutes (unless
    there is nothing else), and what looks like one song before other short videos. A live, cover,
    remix or backing-only version comes after the others of its group, unless `query` asks for it.
    Within each group the platforms' own order is kept.
    """
    merged, seen = [], set()
    for index in range(max((len(batch) for batch in batches), default=0)):
        for batch in batches:
            if index < len(batch) and batch[index].get("url") and batch[index]["url"] not in seen:
                seen.add(batch[index]["url"])
                merged.append(batch[index])
    short = [row for row in merged if (search_seconds(row) or 0) <= SEARCH_MAX_SECONDS]
    return sorted(short or merged, key=lambda row: search_order(row, query))


def search_picture(row: dict) -> str | None:
    """
    The address of a result's picture as a phone can load it. Studio hands Bilibili's pictures
    out through its own loopback address, which no phone reaches; the real address is inside.
    """
    address = str(row.get("thumbnailUrl") or "")
    inner = parse_qs(urlparse(address).query).get("url") if "/api/thumbnail?" in address else None
    address = inner[0] if inner else address
    if address.startswith("//"):
        address = "https:" + address
    host = urlparse(address).hostname or ""
    if not re.match(r"https?://", address) or not host.endswith(("hdslb.com", "ytimg.com")):
        # Studio's YouTube search gives no picture; YouTube keeps one for every video at a fixed address.
        video = str(row.get("videoId") or "")
        youtube = (row.get("platform") or "youtube") == "youtube" and re.fullmatch(r"[A-Za-z0-9_-]{11}", video)
        return f"https://i.ytimg.com/vi/{video}/mqdefault.jpg" if youtube else None
    # Bilibili sends a small copy when asked; the full picture is several hundred kilobytes.
    if host.endswith("hdslb.com") and "@" not in address:
        address += "@320w_180h_1c.jpg"
    return "https://" + address.split("://", 1)[1]


class Room:
    """The living room's song queue, and the line between the phones and the TV.

    The server owns the queue. A phone opens the request page and asks for a song: one from the
    library is ready at once; a link or a search result is first made into a karaoke package by
    VocalFlow Studio on this machine, one at a time, over Studio's local API. The TV app sings
    the ready requests in order and reports what is on; a button pressed on a phone reaches it
    as a command. Phones and the TV wait on `changed`, so both see a change as it happens.

    A request's status is "queued", "running", "complete" (songId is set) or "failed".
    """

    def __init__(self, library: Library, port: int, studio: str = STUDIO_URL, prepare: bool = True,
                 host: str | None = None, videos: OnlineVideos | None = None, settings: Path | None = None,
                 open_studio: bool = False) -> None:
        # Where the room's few settings are kept between runs; None keeps them in memory only.
        self.settings = settings
        # The requests are kept beside the settings, so a restart of this server (or of the Mac)
        # does not empty the list.
        self.queue_file = settings.with_name("queue.json") if settings else None
        self.queue_saved = ""
        # What each name on the request page has asked for.
        self.people = People(settings.with_name("people.json") if settings else None)
        # Whether to open VocalFlow Studio when a new song waits and Studio is not running.
        self.open_studio = open_studio
        self.studio_opened_at = 0.0
        self.sources = self.load_sources()
        self.library = library
        self.videos = videos
        self.mv_text: MvText | None = None  # set by main(); whether a song's MV shows its own lyrics
        self.port = port
        self.host = host
        self.studio = studio.rstrip("/")
        self.changed = threading.Condition()
        # Both counters start from the clock, so a phone or TV that outlives a restart of this
        # server never holds a number the new server has yet to reach.
        self.version = int(time.time())
        self.seq = int(time.time())
        self.queue: list[dict] = self.load_queue()
        self.commands: list[tuple[int, str]] = []
        self.make_times: list[float] = []  # seconds each of the last few new songs took to make
        self.now: dict | None = None  # what the TV says it is singing
        self.now_at = 0.0
        self.tv_at = 0.0
        self.studio_ok = False
        self.last_started: dict | None = None
        self.no_cover: dict[str, float] = {}  # ids Studio had no picture for, and when it said so
        # Asks a platform for a pasted link's title; None in tests, which set their own.
        self.find_title = link_title if prepare else None
        if prepare:
            threading.Thread(target=self.work, daemon=True).start()
            self.retitle_kept()

    def retitle_kept(self) -> None:
        """Requests for links kept from an earlier run under the link itself get their video's title."""
        with self.changed:
            waiting = []
            for item in self.queue:
                link = item.get("input") or ""
                if link and not item.get("songId") and title_is_placeholder(item.get("title") or "", link):
                    item["title"] = link_placeholder(link)
                    waiting.append((item["id"], link, item.get("requestedBy") or ""))
            if waiting:
                self.bump()
        for args in waiting:
            if self.find_title:
                threading.Thread(target=self.title_from_link, args=args, daemon=True).start()

    def cover(self, media_id: str) -> bytes | None:
        """
        The picture of a song's video page, for the TV's pile of records. Studio fetches it
        (/api/cover); a copy is kept here, so the TV has its covers when Studio is closed.
        """
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", media_id):
            return None
        kept = self.library.cache_dir / "covers" / f"{media_id}.img"
        try:
            return kept.read_bytes()
        except OSError:
            pass
        with self.changed:
            if time.time() - self.no_cover.get(media_id, 0.0) < COVER_RETRY:
                return None
        picture = self.studio_cover(media_id)
        if not picture or len(picture) > 4 * 1024 * 1024:
            with self.changed:
                self.no_cover[media_id] = time.time()
            return None
        try:
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_bytes(picture)
        except OSError:
            pass
        return picture

    def studio_cover(self, media_id: str) -> bytes:
        try:
            request = urllib.request.Request(f"{self.studio}/api/cover?id={quote(media_id)}")
            with urllib.request.urlopen(request, timeout=12.0) as response:
                return response.read(4 * 1024 * 1024 + 1)
        except (OSError, ValueError):
            return b""

    def call(self, path: str, body: dict | None = None, timeout: float = 4.0):
        """One request to VocalFlow Studio's local API."""
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self.studio + path, data=data,
                                         headers={"Content-Type": "application/json"} if data else {})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8") or "null")

    # -- state, as phones and the TV read it ----------------------------------

    def bump(self) -> None:
        """Marks the state as changed and wakes everyone waiting. Call with `changed` held."""
        self.version += 1
        self.save_queue()
        self.changed.notify_all()

    def load_queue(self) -> list[dict]:
        """The requests as the last run left them. One that was being made waits its turn again."""
        try:
            rows = json.loads(self.queue_file.read_text(encoding="utf-8")) if self.queue_file else []
        except (OSError, ValueError):
            rows = []
        queue = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict) or not row.get("id") or row.get("status") not in ("queued", "running", "complete", "failed"):
                continue
            item = {key: row.get(key) for key in QUEUE_KEPT}
            item["jobId"] = None
            if item["status"] == "running":
                item["status"] = "queued"
            if item["status"] == "complete" and item["songId"] not in self.library.songs:
                continue  # the song left the library while this server was down
            queue.append(item)
        self.queue_saved = json.dumps([{key: item.get(key) for key in QUEUE_KEPT} for item in queue], ensure_ascii=False)
        if queue:
            log(f"queue: {len(queue)} requests kept from the last run")
        return queue[:200]

    def save_queue(self) -> None:
        """Writes the requests to disk when they differ from what is there. Call with `changed` held."""
        if not self.queue_file:
            return
        text = json.dumps([{key: item.get(key) for key in QUEUE_KEPT} for item in self.queue], ensure_ascii=False)
        if text == self.queue_saved:
            return
        try:
            self.queue_file.parent.mkdir(parents=True, exist_ok=True)
            scratch = self.queue_file.with_name(self.queue_file.name + ".tmp")
            scratch.write_text(text, encoding="utf-8")
            os.replace(scratch, self.queue_file)
            self.queue_saved = text
        except OSError as error:
            log(f"queue: could not be saved: {error}")

    def load_sources(self) -> list[str]:
        return clean_sources(read_settings(self.settings).get("sources")) or list(DEFAULT_SOURCES)

    def set_sources(self, wanted: object) -> dict:
        """Which video sites a search asks, for every phone: at least one of SEARCH_SOURCES."""
        sources = clean_sources(wanted)
        if not sources:
            raise RoomError("至少留一个搜索源")
        with self.changed:
            self.sources = sources
            write_setting(self.settings, "sources", sources)
            self.bump()
            return self.snapshot()

    def snapshot(self) -> dict:
        """Call with `changed` held."""
        now = time.time()
        return {
            "version": self.version,
            "sources": list(self.sources),
            "remoteUrl": f"http://{self.host or lan_address()}:{self.port}/",
            "studio": self.studio_ok,
            # Studio was not running when a new song was asked for, and has just been opened.
            "studioOpening": not self.studio_ok and now - self.studio_opened_at < STUDIO_OPEN_EVERY,
            "tv": now - self.tv_at < TV_GONE_AFTER,
            # Seconds since the TV last asked for anything; None when it has not since this server started.
            "tvSeen": round(now - self.tv_at) if self.tv_at else None,
            "nowPlaying": self.now if self.now and now - self.now_at < NOW_GONE_AFTER else None,
            "queue": [
                {
                    **{key: item.get(key) for key in PUBLIC_ITEM},
                    # How long the Mac has been making this one; None for a request that is not being made.
                    "runningFor": round(now - item["startedAt"]) if item["status"] == "running" and item.get("startedAt") else None,
                }
                for item in self.queue
            ],
            # How long making a new song usually takes here: the middle of the last few, or a guess.
            "makeSeconds": round(sorted(self.make_times)[len(self.make_times) // 2]) if self.make_times else MAKE_SECONDS,
        }

    def status(self) -> dict:
        with self.changed:
            return self.snapshot()

    def wait(self, version: int, seconds: float) -> dict:
        """The state, as soon as it is no longer `version`, or after `seconds`."""
        with self.changed:
            self.changed.wait_for(lambda: self.version != version, timeout=seconds)
            return self.snapshot()

    def tv_poll(self, version: int, after: int, seconds: float) -> dict:
        """What the TV app waits on: a changed state, or a command newer than `after`.

        A TV that has just started sends `after` -1 and gets the current number back at once,
        so it never acts on a button pressed before it was listening.
        """
        with self.changed:
            if time.time() - self.tv_at >= TV_GONE_AFTER:
                self.bump()  # phones learn that a TV is listening
            self.tv_at = time.time()
            if after > self.seq:
                after = -1
            if after >= 0:
                self.changed.wait_for(lambda: self.version != version or self.seq > after, timeout=seconds)
            self.tv_at = time.time()
            commands = [action for seq, action in self.commands if seq > after] if after >= 0 else []
            return {"room": self.snapshot(), "seq": self.seq, "commands": commands}

    def tv_state(self, body: dict) -> None:
        """The TV's report of what it is singing; an empty report means nothing."""
        song_id = str(body.get("songId") or "")
        with self.changed:
            stale = time.time() - self.now_at >= NOW_GONE_AFTER
            self.now_at = self.tv_at = time.time()
            now = None
            if song_id:
                started = self.last_started
                now = {
                    "songId": song_id,
                    "title": str(body.get("title") or "")[:200],
                    "playing": bool(body.get("playing")),
                    "role": "original" if body.get("role") == "original" else "backing",
                    "canSwap": bool(body.get("canSwap")),
                    "lyrics": body.get("lyrics") is not False,
                    "key": max(-6, min(6, body["key"])) if type(body.get("key")) is int else 0,
                    "intro": body.get("intro") is True,
                    "controls": tv_controls(body.get("controls")),
                    "requestedBy": started["requestedBy"] if started and started.get("songId") == song_id else "",
                }
            if now != self.now or (stale and now):
                self.now = now
                self.bump()

    def control(self, action: str) -> None:
        if action not in ACTIONS and not SET_ACTION.fullmatch(action):
            raise RoomError("电视不认识这个按钮")
        with self.changed:
            self.seq += 1
            self.commands = [*self.commands[-19:], (self.seq, action)]
            self.changed.notify_all()

    # -- requests ---------------------------------------------------------------

    def request(self, body: dict) -> dict:
        who = str(body.get("requestedBy") or "").strip()[:24]
        song_id = str(body.get("songId") or "")
        link = str(body.get("input") or "").strip()
        songs = self.library.current()
        if not song_id and link:
            song_id = next((found for found in media_ids([link]) if found in songs), "")
        item = {"id": uuid.uuid4().hex[:12], "requestedBy": who, "error": None, "jobId": None, "input": ""}
        if song_id:
            song = songs.get(song_id)
            if song is None:
                raise RoomError("曲库里没有这首歌了")
            item.update(title=song["title"], status="complete", songId=song_id)
            self.find_video(song)
        elif link:
            # Only links: a phone on the Wi-Fi must not be able to name a file on this machine.
            if len(link) > 500 or not re.match(r"https?://\S+$", link):
                raise RoomError("请贴一个完整的视频链接")
            given = str(body.get("title") or "").strip()[:200]
            # A pasted link shows its id until the video's own title comes (title_from_link).
            item.update(title=link_placeholder(link) if title_is_placeholder(given, link) else given,
                        status="queued", songId=None, input=link)
        else:
            raise RoomError("没有选歌")
        with self.changed:
            # The list holds what waits to be sung: the same song is not put on it twice. It can be
            # asked for again once it has started, and again after a request that failed.
            wanted = {song_id} if song_id else set(media_ids([link])) or {link}
            for waiting in self.queue:
                if waiting["status"] == "failed":
                    continue
                same = {waiting["songId"]} if waiting.get("songId") else set(media_ids([waiting["input"]])) or {waiting["input"]}
                if wanted & same:
                    raise RoomError("这首已经在已点里了")
            if len(self.queue) >= QUEUE_LIMIT:
                raise RoomError("已点的歌太多了，先唱掉几首")
            self.queue.append(item)
            self.bump()
            snapshot = self.snapshot()
        self.people.add(who, item["title"], song_id, link if not song_id else "")
        if not song_id and self.find_title and item["title"] == link_placeholder(link):
            threading.Thread(target=self.title_from_link, args=(item["id"], link, who), daemon=True).start()
        return snapshot

    def title_from_link(self, item_id: str, link: str, who: str = "") -> None:
        """Puts the video's own title on a request for a link, unless it was renamed or has gone."""
        title = self.find_title(link) if self.find_title else None
        if not title:
            return
        with self.changed:
            item = self.find(item_id)
            if item is None or not title_is_placeholder(item.get("title") or "", link):
                return
            item["title"] = title
            self.bump()
        self.people.retitle(who, People.song_key("", link), title)

    def find_video(self, song: dict | None) -> None:
        """Looks the MV up while the request waits its turn, so the picture is there when it starts."""
        if self.videos and song and song["video"] is None:
            self.videos.want(song["id"])
        if self.mv_text and song:
            self.mv_text.want(song)

    def find(self, item_id: str) -> dict | None:
        return next((item for item in self.queue if item["id"] == item_id), None)

    def remove(self, item_id: str, started: bool = False) -> dict:
        """Takes a request off the list: deleted from a phone, or `started` on the TV."""
        with self.changed:
            item = self.find(item_id)
            job = None
            if item is not None:
                self.queue.remove(item)
                if started:
                    self.last_started = item
                elif item["status"] == "running":
                    job = item["jobId"]
                self.bump()
            snapshot = self.snapshot()
        if job:
            try:
                self.call("/api/cancel-job", {"jobId": job})
            except (OSError, ValueError):
                pass  # the job runs to its end and the result is dropped
        return snapshot

    def top(self, item_id: str) -> dict:
        with self.changed:
            item = self.find(item_id)
            if item is not None and self.queue[0] is not item:
                self.queue.remove(item)
                self.queue.insert(0, item)
                self.bump()
            return self.snapshot()

    def move(self, item_id: str, by: int) -> dict:
        """Moves a request one place up (-1) or down (1) the queue."""
        with self.changed:
            item = self.find(item_id)
            if item is not None and by in (-1, 1):
                at = self.queue.index(item)
                to = at + by
                if 0 <= to < len(self.queue):
                    self.queue[at], self.queue[to] = self.queue[to], self.queue[at]
                    self.bump()
            return self.snapshot()

    def shuffle(self) -> dict:
        with self.changed:
            if len(self.queue) > 1:
                random.shuffle(self.queue)
                self.bump()
            return self.snapshot()

    def retry(self, item_id: str) -> dict:
        with self.changed:
            item = self.find(item_id)
            if item is not None and item["status"] == "failed":
                item.update(status="queued", error=None)
                self.bump()
            return self.snapshot()

    def search(self, query: str, page: int = 1) -> list[dict]:
        """
        A search through Studio, with what the library already has marked. It asks the sites
        chosen on the phone page (`sources`), not the ones chosen in Studio's own Settings.
        """
        sources = list(self.sources)
        if len(sources) == 1 and page == 1:
            # One site, first page: Studio's route for that site alone, which every Studio has
            # and which leaves the other site unasked.
            rows = self.search_sites(query, sources)
        else:
            try:
                # A Studio that knows `sources` asks only those; an older one asks the sites of
                # its own Settings, so what comes back is narrowed here as well.
                rows = self.call("/api/media-search", {"query": query, "page": page, "sources": sources}, timeout=70)
                rows = [row for row in rows or [] if isinstance(row, dict) and (row.get("platform") or "youtube") in sources]
                # A Studio from before the versions rule has them mixed in; the order it gave is kept otherwise.
                rows = sorted(rows, key=lambda row: search_order(row, query))
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
                # A Studio from before that route: ask the sites and rank here, first page only.
                rows = self.search_sites(query, sources) if page == 1 else []
        songs = self.library.current()
        return [{
            "title": str(row.get("title") or ""),
            "url": str(row.get("url")),
            "channel": str(row.get("channel") or ""),
            "durationLabel": str(row.get("durationLabel") or ""),
            "platform": row.get("platform") or "youtube",
            "videoId": str(row.get("videoId") or ""),
            "version": song_version(str(row.get("title") or "")),
            "picture": search_picture(row),
            "songId": row.get("videoId") if row.get("videoId") in songs else None,
        } for row in rows or [] if isinstance(row, dict) and row.get("url")]

    def search_sites(self, query: str, sources: list[str]) -> list[dict]:
        found: dict[str, list] = {}
        errors: list[Exception] = []

        def ask(platform: str) -> None:
            try:
                rows = self.call(f"/api/{platform}-search", {"query": query, "appendKaraoke": False}, timeout=45)
                found[platform] = [dict(row, platform=platform) for row in rows or [] if isinstance(row, dict)]
            except (OSError, ValueError) as error:
                errors.append(error)

        threads = [threading.Thread(target=ask, args=(platform,), daemon=True) for platform in sources]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        if not found and errors:
            raise errors[0]
        return rank_search([found.get(platform, []) for platform in ("youtube", "bilibili")], query)[:24]

    def artist(self, query: str) -> dict | None:
        """The songs of the artist the text names, from Studio, or None: the list is an extra."""
        try:
            found = self.call("/api/artist-songs", {"query": query}, timeout=15)
        except (OSError, ValueError):
            return None
        if not isinstance(found, dict) or not isinstance(found.get("songs"), list):
            return None
        return {"artist": str(found.get("artist") or ""), "songs": [str(song) for song in found["songs"]][:200]}

    # -- making requested songs ---------------------------------------------------

    def work(self) -> None:
        checked = 0.0
        while True:
            time.sleep(1.0)
            if time.time() - checked > 5:
                checked = time.time()
                self.check_studio()
            with self.changed:
                item = next((item for item in self.queue if item["status"] == "queued"), None)
            if item is None or self.already_made(item):
                continue
            if self.studio_ok:
                self.prepare(item)
            else:
                self.wake_studio()

    def wake_studio(self) -> None:
        """A new song waits and Studio is not running: open it, as a person at the Mac would."""
        if not self.open_studio or time.time() - self.studio_opened_at < STUDIO_OPEN_EVERY:
            return
        app = next((path for path in STUDIO_APPS if path.exists()), None)
        if app is None:
            return
        try:
            # -g: behind whatever is in front on the Mac.
            subprocess.Popen(["/usr/bin/open", "-g", str(app)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError as error:
            log(f"queue: could not open VocalFlow Studio: {error}")
            return
        log("queue: VocalFlow Studio was not running; opened it")
        with self.changed:
            self.studio_opened_at = time.time()
            self.bump()

    def check_studio(self) -> None:
        try:
            ok = bool((self.call("/api/health", timeout=2) or {}).get("ok"))
        except (OSError, ValueError):
            ok = False
        with self.changed:
            if ok != self.studio_ok:
                self.studio_ok = ok
                self.bump()

    def already_made(self, item: dict) -> bool:
        """A link to a song the library already holds needs no work."""
        songs = self.library.current()
        song_id = next((found for found in media_ids([item["input"]]) if found in songs), None)
        if song_id is None:
            return False
        with self.changed:
            if item["status"] == "queued":
                item.update(status="complete", songId=song_id)
                self.bump()
        return True

    @staticmethod
    def history_texts(entry: dict) -> list[str]:
        texts = [entry.get("primaryMedia") or "", *(entry.get("generatedFiles") or [])]
        texts += [asset.get("path") or "" for asset in entry.get("assets") or []]
        texts += [entry.get("sourceUrl") or "", entry.get("input") or ""]
        return texts

    def prepare(self, item: dict) -> None:
        job_id = str(uuid.uuid4())
        with self.changed:
            if self.find(item["id"]) is not item or item["status"] != "queued":
                return
            item.update(status="running", jobId=job_id, error=None, startedAt=time.time())
            self.bump()
        log(f"queue: preparing {item['title']!r}")
        song_id, failure, busy = None, None, False
        try:
            result = self.call("/api/run-job", {"jobId": job_id, "options": {**JOB_DEFAULTS, "input": item["input"]}},
                               timeout=3600) or {}
            entry = result.get("historyEntry")
            if result.get("exitCode") == 0 and entry:
                self.library.scan()
                texts = self.history_texts(entry) + [item["input"]]
                song_id = next((found for found in media_ids(texts) if found in self.library.songs), None)
                if song_id is None:
                    failure = "处理完了，但曲库里没找到这首歌"
            else:
                reason = result.get("errorReason")
                failure = failure_text(reason if isinstance(reason, str) else None, item["input"])
                log(f"queue: {item['title']!r}: Studio's reason: {reason}")
        except urllib.error.HTTPError as error:
            reason = error.read().decode("utf-8", "replace").strip() or str(error)
            # Studio makes one song at a time; this one waits for a song started at the Mac.
            busy = "Another song is being prepared" in reason
            failure = "没处理成功：" + reason[:160]
        except (OSError, ValueError) as error:
            failure = "和 VocalFlow Studio 的连接断了"
            log(f"queue: {item['title']!r}: {error}")
        with self.changed:
            if self.find(item["id"]) is not item:
                log(f"queue: {item['title']!r} was taken off the list while it was being made")
                return
            if busy:
                item.update(status="queued", jobId=None)
            elif song_id:
                self.make_times = [*self.make_times[-4:], time.time() - item.get("startedAt", time.time())]
                item.update(status="complete", songId=song_id, jobId=None)
                self.find_video(self.library.songs.get(song_id))
            else:
                item.update(status="failed", error=failure, jobId=None)
            self.bump()
        log(f"queue: {item['title']!r} " + ("waits, Studio is busy" if busy else "ready" if song_id else f"failed: {failure}"))
        if busy:
            time.sleep(15)


def log(message: str) -> None:
    sys.stderr.write(f"{time.strftime('%H:%M:%S')} {message}\n")


# --------------------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "VocalFlowTV/0.5"
    library: Library
    room: Room
    videos: OnlineVideos
    mv_text: "MvText | None" = None
    #: The TV's last report of its sound devices: {"at", "text"}.
    tv_diag: dict = {}

    def log_message(self, fmt: str, *args) -> None:  # one short line per request
        sys.stderr.write(f"{time.strftime('%H:%M:%S')} {self.client_address[0]} {fmt % args}\n")

    def handle(self) -> None:
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError, TimeoutError):
            pass  # the player dropped a connection it no longer needs

    def allowed(self) -> bool:
        try:
            address = ipaddress.ip_address(self.client_address[0].split("%")[0])
        except ValueError:
            return False
        mapped = getattr(address, "ipv4_mapped", None)
        address = mapped or address
        return address.is_loopback or address.is_private or address.is_link_local

    def from_this_computer(self) -> bool:
        try:
            address = ipaddress.ip_address(self.client_address[0].split("%")[0])
        except ValueError:
            return False
        return (getattr(address, "ipv4_mapped", None) or address).is_loopback

    def cache_use(self) -> dict:
        """What the server keeps on disk besides the library: saved MVs and H.264 copies."""
        return {"mv": self.videos.use(), "copies": {**folder_use(self.library.copies()), "limitMb": COPIES_KEEP >> 20}}

    def send_json(self, value, status: int = 200) -> None:
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error_json(self, status: int, message: str) -> None:
        self.send_json({"error": message}, status)

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        if not self.allowed():
            self.send_error_json(403, "local network only")
            return
        url = urlparse(self.path)
        parts = [unquote(p) for p in url.path.split("/") if p]
        query = parse_qs(url.query)
        try:
            if parts == ["api", "health"]:
                self.send_json({"ok": True, "name": "VocalFlow TV server", "library": self.library.root.name,
                                "songs": len(self.library.current())})
            elif parts == ["api", "tv", "diag"]:
                self.send_json(Handler.tv_diag)
            elif parts == ["api", "cache"]:
                self.send_json(self.cache_use())
            elif parts == ["api", "people"]:
                # One name's songs with ?name=, else every name the room knows.
                name = (query.get("name") or [""])[0].strip()[:24]
                if name:
                    self.send_json(self.room.people.of(name, self.library.current()))
                else:
                    self.send_json({"people": self.room.people.names()})
            elif parts == ["api", "songs"]:
                songs = self.library.public_list()
                for song in songs:
                    song["onlineVideo"] = not song["hasVideo"] and self.videos.offers(song["id"])
                    song["mvLyrics"] = self.mv_text.captions(song["id"]) if self.mv_text else None
                self.send_json({"songs": songs})
            elif len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "mv-lyrics":
                # Whether the song's MV shows its own lyrics: true, false, or null while not known.
                song = self.library.current().get(parts[2])
                if not song or not self.mv_text:
                    self.send_json({"captions": None, "checking": False})
                else:
                    self.send_json(self.mv_text.status(song, self.patience(query)))
            elif len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "mv":
                song = self.library.current().get(parts[2])
                if song and self.mv_text:
                    self.mv_text.want(song)
                if not song or song["video"] is not None:
                    self.send_json({"status": "none"})
                else:
                    self.send_json(self.videos.status(song["id"], self.patience(query)))
            elif len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "lyrics":
                song = self.library.current().get(parts[2])
                if not song:
                    self.send_error_json(404, "unknown song")
                else:
                    self.send_json(self.library.lyrics(song))
            elif parts in ([], ["remote"]):
                self.send_page()
            elif parts == ["api", "room"]:
                # With "since", the answer waits until the room is no longer at that version.
                since = self.number(query, "since")
                self.send_json(self.room.status() if since is None else self.room.wait(since, self.patience(query)))
            elif parts == ["api", "tv", "poll"]:
                after = self.number(query, "after")
                self.send_json(self.room.tv_poll(self.number(query, "version") or 0,
                                                 -1 if after is None else after, self.patience(query)))
            elif parts == ["api", "search"]:
                self.search(query)
            elif parts == ["api", "artist"]:
                self.send_json({"artist": self.room.artist((query.get("q") or [""])[0].strip()[:40])})
            elif len(parts) == 3 and parts[0] == "media":
                self.serve_media(parts[1], parts[2], query)
            else:
                self.send_error_json(404, "not found")
        except (BrokenPipeError, ConnectionResetError):
            pass

    @staticmethod
    def number(query: dict, name: str) -> int | None:
        try:
            return int(query[name][0])
        except (KeyError, ValueError):
            return None

    def patience(self, query: dict) -> float:
        """How long a waiting request may be held, in seconds."""
        asked = self.number(query, "wait")
        return float(min(max(25 if asked is None else asked, 0), 30))

    def send_page(self) -> None:
        try:
            body = REMOTE_PAGE.read_bytes()
        except OSError:
            self.send_error_json(404, "remote.html is missing next to the server")
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def search(self, query: dict) -> None:
        text = (query.get("q") or [""])[0].strip()[:80]
        if not text:
            self.send_error_json(400, "搜什么？")
            return
        try:
            page = min(max(int((query.get("page") or ["1"])[0]), 1), SEARCH_MAX_PAGE)
        except ValueError:
            page = 1
        try:
            self.send_json({"results": self.room.search(text, page), "page": page, "last": page >= SEARCH_MAX_PAGE})
        except urllib.error.HTTPError as error:
            log(f"search: {error.read().decode('utf-8', 'replace')[:300]}")
            self.send_error_json(502, "这次没搜成功，再试一次")
        except (OSError, ValueError):
            self.send_error_json(503, "找新歌要先打开 Mac 上的 VocalFlow Studio")

    def do_POST(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= 65536:
            self.close_connection = True
            self.send_error_json(413, "too large")
            return
        raw = self.rfile.read(length) if length else b""
        if not self.allowed():
            self.send_error_json(403, "local network only")
            return
        # JSON only: a page on some other site cannot post that from a browser without asking first.
        if "json" not in (self.headers.get("Content-Type") or "").lower():
            self.send_error_json(415, "send JSON")
            return
        route = urlparse(self.path).path.strip("/")
        try:
            body = json.loads(raw or b"{}")
            if not isinstance(body, dict):
                raise ValueError("an object is expected")
            item_id = str(body.get("itemId") or "")
            if route == "api/room/request":
                self.send_json(self.room.request(body))
            elif route == "api/people/forget":
                name = str(body.get("name") or "").strip()[:24]
                self.room.people.forget(name, str(body.get("key") or ""))
                self.send_json(self.room.people.of(name, self.library.current()))
            elif route == "api/room/remove":
                self.send_json(self.room.remove(item_id))
            elif route == "api/room/played":
                self.send_json(self.room.remove(item_id, started=True))
            elif route == "api/room/top":
                self.send_json(self.room.top(item_id))
            elif route == "api/room/move":
                self.send_json(self.room.move(item_id, body.get("by") if isinstance(body.get("by"), int) else 0))
            elif route == "api/room/shuffle":
                self.send_json(self.room.shuffle())
            elif route == "api/room/retry":
                self.send_json(self.room.retry(item_id))
            elif route == "api/control":
                self.room.control(str(body.get("action") or ""))
                self.send_json({"ok": True})
            elif route == "api/sources":
                self.send_json(self.room.set_sources(body.get("sources")))
            elif route in ("api/cache", "api/cache/clear") and not self.from_this_computer():
                # Phones on the Wi-Fi ask for songs; what this computer keeps on its disk is its own business.
                self.send_error_json(403, "this computer only")
            elif route == "api/cache":
                self.videos.set_limit(body.get("limitMb"))
                write_setting(self.room.settings, "mvCacheMb", self.videos.limit >> 20)
                self.send_json(self.cache_use())
            elif route == "api/cache/clear":
                what = str(body.get("what") or "all")
                if what in ("mv", "all"):
                    self.videos.clear()
                if what in ("copies", "all"):
                    self.library.clear_copies()
                log(f"cache: emptied ({what})")
                self.send_json(self.cache_use())
            elif route == "api/tv/state":
                self.room.tv_state(body)
                self.send_json({"ok": True})
            elif route == "api/tv/diag":
                # The TV's list of sound devices and what its microphone is doing: kept and logged,
                # because the TV has no other way of showing it to someone at the Mac.
                Handler.tv_diag = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "text": str(body.get("text") or "")[:8000]}
                for line in Handler.tv_diag["text"].splitlines():
                    log(f"tv devices: {line}")
                self.send_json({"ok": True})
            else:
                self.send_error_json(404, "not found")
        except RoomError as error:
            self.send_error_json(400, str(error))
        except ValueError as error:
            self.send_error_json(400, str(error)[:200])
        except (BrokenPipeError, ConnectionResetError):
            pass

    def serve_media(self, media_id: str, kind: str, query: dict) -> None:
        song = self.library.current().get(media_id)
        if song and kind == "mv":
            self.pass_on(media_id)
            return
        if song and kind == "cover":
            picture = self.room.cover(media_id)
            if picture is None:
                self.send_error_json(404, "no cover")
                return
            self.send_response(200)
            self.send_header("Content-Type", picture_type(picture))
            self.send_header("Content-Length", str(len(picture)))
            self.send_header("Cache-Control", "max-age=604800")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(picture)
            return
        if not song or kind not in ("original", "backing", "video"):
            self.send_error_json(404, "unknown media")
            return
        path: Path | None = song[kind]
        if path is None:
            self.send_error_json(404, f"this song has no {kind}")
            return
        if kind == "video" and query.get("codec") == ["h264"]:
            path = self.library.h264_copy(song)
            if path is None:
                self.send_error_json(503, "could not make an H.264 copy")
                return
            used_now(path)
            self.library.warm_up()
        self.send_file(path)

    def send_file(self, path: Path) -> None:
        try:
            size = path.stat().st_size
            handle = open(path, "rb")
        except OSError:
            self.send_error_json(404, "file is gone")
            return
        with handle:
            content_type = CONTENT_TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0]
            span = self.begin_bytes(size, content_type or "application/octet-stream")
            if span is None or self.command == "HEAD":
                return
            handle.seek(span[0])
            remaining = span[1] - span[0] + 1
            while remaining > 0:
                chunk = handle.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


    def begin_bytes(self, size: int, content_type: str) -> tuple[int, int] | None:
        """Answers the Range header and sends the headers. Returns the (first, last) bytes to send."""
        span = byte_range(self.headers.get("Range"), size)
        if span is None:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        start, end, partial = span
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        return start, end

    def pass_on(self, media_id: str) -> None:
        """Sends the bytes of a song's online MV, fetched from the platform a short range at a time."""
        entry = self.videos.ready(media_id)
        if entry is None:
            # A player that was already playing the MV only asks for more bytes, never for the MV again;
            # after a restart of this server it would get nothing for good. So a saved MV is played from
            # its file at once, and any other is looked up again for the player's next ask.
            wanted = self.videos.want(media_id)
            entry = wanted if wanted is not None and wanted["state"] == "ready" else None
        if entry is None:
            self.send_error_json(404, "no MV is ready for this song")
            return
        if "file" in entry:
            used_now(entry["file"])
            self.send_file(entry["file"])
            return
        span = byte_range(self.headers.get("Range"), entry["size"])
        source = None
        if span is not None and self.command != "HEAD":
            try:
                source = open_range(entry["url"], entry["headers"], span[0], min(span[0] + MV_CHUNK - 1, span[1]))
            except OSError as error:
                # Most often the address has run out. The TV asks for the MV again and gets a new one.
                log(f"mv: {media_id}: {error}")
                self.videos.forget(media_id, entry)
                self.send_error_json(502, "the platform did not send the MV")
                return
        if self.begin_bytes(entry["size"], "video/mp4") is None or source is None:
            return
        position, end = span[0], span[1]
        while position <= end:
            last = min(position + MV_CHUNK - 1, end)
            try:
                source = source or open_range(entry["url"], entry["headers"], position, last)
                with source:
                    while position <= last:
                        block = source.read(min(128 * 1024, last - position + 1))
                        if not block:
                            break
                        self.wfile.write(block)
                        position += len(block)
            except (urllib.error.URLError, TimeoutError, http.client.HTTPException) as error:
                log(f"mv: {media_id}: {error}")
            source = None
            if position <= last:
                # Fewer bytes than were promised: end the connection, and the player asks again from there.
                self.close_connection = True
                return


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def advertise(port: int) -> subprocess.Popen | None:
    """Announce the server over Bonjour so the TV app finds it without typing an address."""
    dns_sd = shutil.which("dns-sd")
    if not dns_sd:
        return None
    name = f"VocalFlow TV ({socket.gethostname().split('.')[0]})"
    try:
        return subprocess.Popen([dns_sd, "-R", name, SERVICE_TYPE, "local", str(port)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Serve a VocalFlow Studio output folder to the VocalFlow TV app.")
    parser.add_argument("--library", default=str(Path.home() / "Downloads" / "VocalFlow Studio"))
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument("--cache", default=str(Path.home() / "Library" / "Caches" / "vocalflow-tv"))
    parser.add_argument("--no-bonjour", action="store_true")
    parser.add_argument("--settings", default=str(Path.home() / "Library" / "Application Support" / "VocalFlow TV" / "settings.json"),
                        help="where the room's settings (the search sources) are kept; empty keeps them in memory")
    parser.add_argument("--studio", default=STUDIO_URL, help="VocalFlow Studio's local web API")
    parser.add_argument("--no-prepare", action="store_true",
                        help="take requests for songs in the library only; never ask Studio to make a new one")
    parser.add_argument("--no-online-mv", action="store_true",
                        help="never play a song's MV from the platform it came from")
    parser.add_argument("--no-open-studio", action="store_true",
                        help="do not open VocalFlow Studio when a new song waits and Studio is not running")
    parser.add_argument("--no-mv-lyrics", action="store_true",
                        help="never read an MV's pictures to see whether it shows the lyrics itself")
    args = parser.parse_args()

    root = Path(args.library).expanduser()
    if not root.is_dir():
        print(f"Library folder not found: {root}", file=sys.stderr)
        return 2
    library = Library(root, Path(args.cache).expanduser())
    library.scan()
    Handler.library = library
    settings = Path(args.settings).expanduser() if args.settings else None
    Handler.videos = OnlineVideos(None if args.no_online_mv else find_ytdlp(), cache_dir=library.cache_dir / "mv",
                                  limit_mb=read_settings(settings).get("mvCacheMb", MV_CACHE_MB))
    Handler.room = Room(library, args.port, args.studio, prepare=not args.no_prepare,
                        host=None if args.bind in ("0.0.0.0", "::") else args.bind, videos=Handler.videos,
                        settings=settings,
                        # Only the real Studio on this Mac: a test that names another address opens nothing.
                        open_studio=not args.no_open_studio and args.studio.rstrip("/") == STUDIO_URL)
    if not args.no_mv_lyrics:
        Handler.mv_text = Handler.room.mv_text = MvText(library.cache_dir, Handler.videos)
        threading.Thread(target=Handler.mv_text.sweep, args=(list(library.songs.values()),), daemon=True).start()
    server = Server((args.bind, args.port), Handler)
    bonjour = None if args.no_bonjour else advertise(args.port)
    print(f"VocalFlow TV server: {len(library.songs)} songs from {root}", file=sys.stderr)
    print(f"Listening on http://{args.bind}:{args.port} (ffprobe: {bool(FFPROBE)}, ffmpeg: {bool(FFMPEG)}, "
          f"online MVs: {Handler.videos.enabled})", file=sys.stderr)
    print(f"Phones ask for songs at {Handler.room.status()['remoteUrl']}", file=sys.stderr)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if bonjour:
            bonjour.terminate()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
