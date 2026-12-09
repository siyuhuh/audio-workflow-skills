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
import hashlib
import http.client
import ipaddress
import json
import mimetypes
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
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
REMOTE_PAGE = Path(__file__).with_name("remote.html")
# The options Studio's own "process this request" button runs a queued song with.
JOB_DEFAULTS = {
    "workflowMode": "karaoke", "outputDir": "", "subtitleSource": "auto", "localFallback": True,
    "separate": True, "saveAudio": False, "keepPlatformSubs": False, "simplifiedChinese": True,
    "model": "small", "language": "", "subLangs": "", "browser": "", "cookies": "", "formats": ["lrc"],
}
MAX_DEPTH = 3
# Search results: the same rule as Studio's (rankMediaSearchResults in
# apps/desktop/src/renderer/lib/captureInput.ts); change both together.
SEARCH_MAX_SECONDS = 10 * 60
SEARCH_MAX_PAGE = 5  # Studio stops at this page of a search
SONG_SECONDS = (90, 7 * 60 + 30)
NOT_A_SONG = re.compile(
    r"reaction|tutorial|lesson|how to|interview|podcast|vlog|trailer|teaser|behind the scenes|full album|playlist"
    r"|compilation|non[- ]?stop|\b\d+\s*(hours?|小时|小時)|反应|反應|教学|教學|教程|解析|解说|解說|讲解|講解|乐评|樂評"
    r"|采访|採訪|访谈|訪談|预告|預告|花絮|合集|串烧|串燒|歌单|歌單|循环|循環|盘点|盤點|排行", re.I)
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


def parse_lrc_lyrics(path: Path) -> dict | None:
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None
    entries = []
    for raw in text.splitlines():
        stamps = LRC_LINE.findall(raw)
        body = LRC_LINE.sub("", raw).strip()
        if not stamps or not body:
            continue
        for minutes, seconds in stamps:
            entries.append((int(minutes) * 60 + float(seconds.replace(":", ".")), body))
    entries.sort()
    lines = []
    for i, (start, body) in enumerate(entries):
        following = entries[i + 1][0] if i + 1 < len(entries) else start + 6
        lines.append({"start": start, "end": min(following, start + 12), "text": body})
    return {"lines": lines, "wordTimed": False} if lines else None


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
                "modified": newest,
            }
        self.save_probe_cache()
        with self.lock:
            self.songs = songs
            self.scanned_at = time.time()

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
                    return target
            partial.unlink(missing_ok=True)
            return None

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
    cannot send the headers the platform asks for, still plays it. Nothing is written to disk.
    An address lasts a few hours and is looked up again after that.

    A song's entry is "pending" while it is looked up, then "ready" or "none".
    """

    def __init__(self, ytdlp: list[str] | None, look_up=None) -> None:
        self.ytdlp = ytdlp
        self.look_up = look_up or self.ask_ytdlp
        self.enabled = bool(ytdlp or look_up)
        self.changed = threading.Condition()
        self.entries: dict[str, dict] = {}
        self.slots = threading.Semaphore(2)
        self.resting: dict[str, float] = {}  # platform host -> when lookups there may start again

    def offers(self, media_id: str) -> bool:
        return self.enabled and source_url(media_id) is not None

    def want(self, media_id: str) -> dict | None:
        """The song's entry, starting a lookup when there is none that still holds."""
        if not self.offers(media_id):
            return None
        with self.changed:
            entry = self.entries.get(media_id)
            if entry and (entry["state"] == "pending" or time.time() < entry["until"]):
                return entry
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


# --------------------------------------------------------------------------- song queue

QUEUE_LIMIT = 60
TV_GONE_AFTER = 45.0   # seconds without a poll before the TV counts as away
NOW_GONE_AFTER = 25.0  # seconds without a report before "now playing" is dropped
ACTIONS = {"toggle", "role", "restart", "next", "lyrics", "rewind", "forward", "keyup", "keydown", "keyreset", "intro"}  # what a phone may ask the TV to do
PUBLIC_ITEM = ("id", "title", "requestedBy", "status", "songId", "error")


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


def rank_search(batches: list[list[dict]]) -> list[dict]:
    """
    One list from each platform's results: joined turn by turn, nothing over ten minutes (unless
    there is nothing else), and what looks like one song before other short videos. Within each
    group the platforms' own order is kept.
    """
    merged, seen = [], set()
    for index in range(max((len(batch) for batch in batches), default=0)):
        for batch in batches:
            if index < len(batch) and batch[index].get("url") and batch[index]["url"] not in seen:
                seen.add(batch[index]["url"])
                merged.append(batch[index])
    short = [row for row in merged if (search_seconds(row) or 0) <= SEARCH_MAX_SECONDS]

    def band(row: dict) -> int:
        seconds = search_seconds(row)
        if not seconds:
            return 2
        song = SONG_SECONDS[0] <= seconds <= SONG_SECONDS[1] and not NOT_A_SONG.search(str(row.get("title") or ""))
        return 0 if song else 1

    return sorted(short or merged, key=band)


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
                 host: str | None = None, videos: OnlineVideos | None = None) -> None:
        self.library = library
        self.videos = videos
        self.port = port
        self.host = host
        self.studio = studio.rstrip("/")
        self.changed = threading.Condition()
        # Both counters start from the clock, so a phone or TV that outlives a restart of this
        # server never holds a number the new server has yet to reach.
        self.version = int(time.time())
        self.seq = int(time.time())
        self.queue: list[dict] = []
        self.commands: list[tuple[int, str]] = []
        self.now: dict | None = None  # what the TV says it is singing
        self.now_at = 0.0
        self.tv_at = 0.0
        self.studio_ok = False
        self.last_started: dict | None = None
        self.no_cover: dict[str, float] = {}  # ids Studio had no picture for, and when it said so
        if prepare:
            threading.Thread(target=self.work, daemon=True).start()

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
        self.changed.notify_all()

    def snapshot(self) -> dict:
        """Call with `changed` held."""
        now = time.time()
        return {
            "version": self.version,
            "remoteUrl": f"http://{self.host or lan_address()}:{self.port}/",
            "studio": self.studio_ok,
            "tv": now - self.tv_at < TV_GONE_AFTER,
            "nowPlaying": self.now if self.now and now - self.now_at < NOW_GONE_AFTER else None,
            "queue": [{key: item.get(key) for key in PUBLIC_ITEM} for item in self.queue],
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
                    "requestedBy": started["requestedBy"] if started and started.get("songId") == song_id else "",
                }
            if now != self.now or (stale and now):
                self.now = now
                self.bump()

    def control(self, action: str) -> None:
        if action not in ACTIONS:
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
            item.update(title=str(body.get("title") or "").strip()[:200] or link, status="queued", songId=None, input=link)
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
            return self.snapshot()

    def find_video(self, song: dict | None) -> None:
        """Looks the MV up while the request waits its turn, so the picture is there when it starts."""
        if self.videos and song and song["video"] is None:
            self.videos.want(song["id"])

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
        Studio's search, with what the library already has marked. Studio asks the search sources
        chosen in its Settings, ranks the results and gives the next ones for a later page.
        """
        try:
            rows = self.call("/api/media-search", {"query": query, "page": page}, timeout=70)
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            # A Studio from before that route: ask both platforms and rank here, first page only.
            rows = self.search_both(query) if page == 1 else []
        songs = self.library.current()
        return [{
            "title": str(row.get("title") or ""),
            "url": str(row.get("url")),
            "channel": str(row.get("channel") or ""),
            "durationLabel": str(row.get("durationLabel") or ""),
            "platform": row.get("platform") or "youtube",
            "songId": row.get("videoId") if row.get("videoId") in songs else None,
        } for row in rows or [] if isinstance(row, dict) and row.get("url")]

    def search_both(self, query: str) -> list[dict]:
        found: dict[str, list] = {}
        errors: list[Exception] = []

        def ask(platform: str) -> None:
            try:
                rows = self.call(f"/api/{platform}-search", {"query": query, "appendKaraoke": False}, timeout=45)
                found[platform] = [dict(row, platform=platform) for row in rows or [] if isinstance(row, dict)]
            except (OSError, ValueError) as error:
                errors.append(error)

        threads = [threading.Thread(target=ask, args=(platform,), daemon=True) for platform in ("youtube", "bilibili")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        if not found and errors:
            raise errors[0]
        return rank_search([found.get("youtube", []), found.get("bilibili", [])])[:24]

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
            item.update(status="running", jobId=job_id, error=None)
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
                failure = "这首歌没处理成功，原因可以在 Mac 的 VocalFlow Studio 里看"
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
            elif parts == ["api", "songs"]:
                songs = self.library.public_list()
                for song in songs:
                    song["onlineVideo"] = not song["hasVideo"] and self.videos.offers(song["id"])
                self.send_json({"songs": songs})
            elif len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "mv":
                song = self.library.current().get(parts[2])
                if not song or song["video"] is not None:
                    self.send_json({"status": "none"})
                else:
                    self.send_json(self.videos.status(song["id"], self.patience(query)))
            elif len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "lyrics":
                song = self.library.current().get(parts[2])
                if not song:
                    self.send_error_json(404, "unknown song")
                else:
                    self.send_json(song["lyrics"] or {"lines": [], "wordTimed": False})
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
            elif route == "api/tv/state":
                self.room.tv_state(body)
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
            self.send_error_json(404, "no MV is ready for this song")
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
    parser.add_argument("--studio", default=STUDIO_URL, help="VocalFlow Studio's local web API")
    parser.add_argument("--no-prepare", action="store_true",
                        help="take requests for songs in the library only; never ask Studio to make a new one")
    parser.add_argument("--no-online-mv", action="store_true",
                        help="never play a song's MV from the platform it came from")
    args = parser.parse_args()

    root = Path(args.library).expanduser()
    if not root.is_dir():
        print(f"Library folder not found: {root}", file=sys.stderr)
        return 2
    library = Library(root, Path(args.cache).expanduser())
    library.scan()
    Handler.library = library
    Handler.videos = OnlineVideos(None if args.no_online_mv else find_ytdlp())
    Handler.room = Room(library, args.port, args.studio, prepare=not args.no_prepare,
                        host=None if args.bind in ("0.0.0.0", "::") else args.bind, videos=Handler.videos)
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
