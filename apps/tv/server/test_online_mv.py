"""Tests for the online MV: python3 -m unittest test_online_mv.py"""
from __future__ import annotations

import json
import os
import tempfile
import time
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import vocalflow_tv_server as tv

PICTURE = bytes(range(256)) * 400  # 102,400 bytes standing in for a video stream
YOUTUBE = "abcdefghijk"


class Platform(BaseHTTPRequestHandler):
    """Stands in for the platform: serves PICTURE with Range, and refuses when `closed`."""
    closed = False
    asked: list[str] = []

    def log_message(self, *args) -> None:
        pass

    def do_GET(self) -> None:
        span = tv.byte_range(self.headers.get("Range"), len(PICTURE))
        Platform.asked.append(self.headers.get("Range") or "")
        if Platform.closed or span is None or self.headers.get("Referer") != "https://example.test/":
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        start, end, _ = span
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {start}-{end}/{len(PICTURE)}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self.wfile.write(PICTURE[start:end + 1])


def serve(handler) -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


class OnlineMvTest(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        root = Path(self.folder.name)
        (root / f"A song [{YOUTUBE}].wav").write_bytes(b"RIFF")
        (root / "A local song [local-file-1].wav").write_bytes(b"RIFF")
        Platform.closed, Platform.asked = False, []
        self.platform, self.platform_url = serve(Platform)
        self.lookups = 0

        def look_up(page: str) -> dict | None:
            self.lookups += 1
            self.assertEqual(page, f"https://www.youtube.com/watch?v={YOUTUBE}")
            return {"url": self.platform_url + "/v", "headers": {"Referer": "https://example.test/"},
                    "size": len(PICTURE), "height": 720}

        library = tv.Library(root, root / "cache")
        library.scan()
        tv.Handler.library = library
        tv.Handler.videos = tv.OnlineVideos(None, look_up)
        tv.Handler.room = tv.Room(library, 0, prepare=False, videos=tv.Handler.videos)
        self.server, self.url = serve(tv.Handler)
        self.chunk = tv.MV_CHUNK
        tv.MV_CHUNK = 30_000  # several fetches per answer

    def tearDown(self) -> None:
        tv.MV_CHUNK = self.chunk
        for server in (self.server, self.platform):
            server.shutdown()
            server.server_close()
        self.folder.cleanup()

    def get(self, path: str, span: str | None = None):
        return urllib.request.urlopen(urllib.request.Request(self.url + path, headers={"Range": span} if span else {}))

    def json(self, path: str) -> dict:
        with self.get(path) as answer:
            return json.loads(answer.read())

    def test_a_page_for_each_kind_of_id(self) -> None:
        self.assertEqual(tv.source_url("BV1Zh411k72Q"), "https://www.bilibili.com/video/BV1Zh411k72Q")
        self.assertEqual(tv.source_url("jFKXaWFw8FU"), "https://www.youtube.com/watch?v=jFKXaWFw8FU")
        self.assertIsNone(tv.source_url("local-file-1"))

    def test_ranges(self) -> None:
        self.assertEqual(tv.byte_range(None, 100), (0, 99, False))
        self.assertEqual(tv.byte_range("bytes=10-", 100), (10, 99, True))
        self.assertEqual(tv.byte_range("bytes=10-500", 100), (10, 99, True))
        self.assertEqual(tv.byte_range("bytes=-20", 100), (80, 99, True))
        self.assertIsNone(tv.byte_range("bytes=100-", 100))

    def test_the_list_says_which_songs_have_an_online_mv(self) -> None:
        songs = {song["id"]: song["onlineVideo"] for song in self.json("/api/songs")["songs"]}
        self.assertEqual(songs, {YOUTUBE: True, "local-file-1": False})
        self.assertEqual(self.json("/api/songs/local-file-1/mv?wait=1"), {"status": "none"})

    def test_the_mv_arrives_whole_and_in_parts(self) -> None:
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5"),
                         {"status": "ready", "url": f"/media/{YOUTUBE}/mv", "height": 720})
        with self.get(f"/media/{YOUTUBE}/mv") as answer:
            self.assertEqual(answer.status, 200)
            self.assertEqual(answer.read(), PICTURE)
        # The platform was asked in short ranges, never for the whole stream at once.
        self.assertEqual(Platform.asked[:2], ["bytes=0-29999", "bytes=30000-59999"])
        with self.get(f"/media/{YOUTUBE}/mv", "bytes=50000-") as answer:
            self.assertEqual(answer.status, 206)
            self.assertEqual(answer.headers["Content-Range"], f"bytes 50000-{len(PICTURE) - 1}/{len(PICTURE)}")
            self.assertEqual(answer.read(), PICTURE[50000:])
        with self.get(f"/media/{YOUTUBE}/mv", "bytes=1000-1999") as answer:
            self.assertEqual(answer.read(), PICTURE[1000:2000])
        self.assertEqual(self.lookups, 1)  # one lookup served all of it

    def test_an_address_that_ran_out_is_looked_up_again(self) -> None:
        self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")
        Platform.closed = True
        with self.assertRaises(urllib.error.HTTPError) as refused:
            self.get(f"/media/{YOUTUBE}/mv")
        self.assertEqual(refused.exception.code, 502)
        Platform.closed = False
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        self.assertEqual(self.lookups, 2)

    def test_a_forgotten_mv_is_looked_up_when_its_bytes_are_asked_for(self) -> None:
        # As after a restart: the player asks for bytes of an MV the server has no address for. The
        # first ask starts a lookup (and gets 404 unless it has already ended); a later ask gets the bytes.
        deadline = time.time() + 5
        while True:
            try:
                with self.get(f"/media/{YOUTUBE}/mv", "bytes=1000-1999") as answer:
                    self.assertEqual(answer.read(), PICTURE[1000:2000])
                break
            except urllib.error.HTTPError:
                self.assertLess(time.time(), deadline)
                time.sleep(0.05)
        self.assertEqual(self.lookups, 1)

    def test_a_song_without_an_mv_is_not_asked_about_again_at_once(self) -> None:
        tv.Handler.videos.look_up = lambda page: None
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5"), {"status": "none"})
        tv.Handler.videos.look_up = lambda page: self.fail("looked up again")
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5"), {"status": "none"})

    def test_a_platform_that_has_had_too_many_is_left_alone_for_a_while(self) -> None:
        videos = tv.OnlineVideos(["yt-dlp"])
        asked = []

        def refuse(command, **kwargs):
            asked.append(command[-1])
            return tv.subprocess.CompletedProcess(command, 1, "", "ERROR: HTTP Error 429: Too Many Requests")

        run, tv.subprocess.run = tv.subprocess.run, refuse
        try:
            self.assertEqual(videos.status(YOUTUBE, 5), {"status": "none"})
            self.assertEqual(videos.status("lmnopqrstuv", 5), {"status": "none"})  # another song, same platform
            self.assertEqual(len(asked), 1)
            videos.status("BV1xx411c7mD", 5)  # another platform is still asked
            self.assertEqual(len(asked), 2)
        finally:
            tv.subprocess.run = run

    def test_a_request_looks_the_mv_up_before_its_turn(self) -> None:
        tv.Handler.room.request({"songId": YOUTUBE})
        self.assertEqual(tv.Handler.videos.status(YOUTUBE, 5)["status"], "ready")
        self.assertEqual(self.lookups, 1)


class KeptMvTest(unittest.TestCase):
    """An MV that was found is saved, played from the file afterwards, and deleted when room runs out."""

    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        root = Path(self.folder.name)
        (root / f"A song [{YOUTUBE}].wav").write_bytes(b"RIFF")
        Platform.closed, Platform.asked = False, []
        self.platform, self.platform_url = serve(Platform)
        self.lookups = 0

        def look_up(page: str) -> dict | None:
            self.lookups += 1
            return {"url": self.platform_url + "/v", "headers": {"Referer": "https://example.test/"},
                    "size": len(PICTURE), "height": 720}

        self.look_up = look_up
        self.library = tv.Library(root, root / "cache")
        self.library.scan()
        self.settings = root / "settings.json"
        self.start(limit_mb=1)

    def start(self, limit_mb: int) -> None:
        tv.Handler.library = self.library
        tv.Handler.videos = tv.OnlineVideos(None, self.look_up, cache_dir=self.library.cache_dir / "mv",
                                            limit_mb=limit_mb)
        tv.Handler.room = tv.Room(self.library, 0, prepare=False, videos=tv.Handler.videos, settings=self.settings)
        self.server, self.url = serve(tv.Handler)

    def tearDown(self) -> None:
        for server in (self.server, self.platform):
            server.shutdown()
            server.server_close()
        self.folder.cleanup()

    def json(self, path: str, body: dict | None = None) -> dict:
        request = urllib.request.Request(self.url + path)
        if body is not None:
            request = urllib.request.Request(self.url + path, json.dumps(body).encode(),
                                             {"Content-Type": "application/json"})
        with urllib.request.urlopen(request) as answer:
            return json.loads(answer.read())

    def kept(self) -> Path:
        return self.library.cache_dir / "mv" / f"{YOUTUBE}.mp4"

    def wait_for_the_file(self) -> None:
        deadline = time.time() + 5
        while not self.kept().is_file() and time.time() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.kept().read_bytes(), PICTURE)

    def test_a_found_mv_is_kept_and_then_played_from_the_file(self) -> None:
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        self.wait_for_the_file()
        self.assertEqual(self.json("/api/cache")["mv"], {"bytes": len(PICTURE), "files": 1, "limitMb": 1})
        # The platform now turns everyone away, and the server starts again: the MV still plays, with no lookup.
        Platform.closed = True
        self.server.shutdown()
        self.server.server_close()
        self.lookups = 0
        self.start(limit_mb=1)
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=1")["status"], "ready")
        with urllib.request.urlopen(urllib.request.Request(self.url + f"/media/{YOUTUBE}/mv",
                                                           headers={"Range": "bytes=50000-50009"})) as answer:
            self.assertEqual(answer.status, 206)
            self.assertEqual(answer.read(), PICTURE[50000:50010])
        self.assertEqual(self.lookups, 0)

    def test_a_saved_mv_plays_after_a_restart_without_being_asked_for_first(self) -> None:
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        self.wait_for_the_file()
        self.server.shutdown()
        self.server.server_close()
        self.lookups = 0
        self.start(limit_mb=1)
        # The Room's or the TV's player goes on with the next range, straight from the file.
        with urllib.request.urlopen(urllib.request.Request(self.url + f"/media/{YOUTUBE}/mv",
                                                           headers={"Range": "bytes=60000-60009"})) as answer:
            self.assertEqual(answer.status, 206)
            self.assertEqual(answer.read(), PICTURE[60000:60010])
        self.assertEqual(self.lookups, 0)

    def test_nothing_is_kept_with_a_limit_of_zero_or_when_the_mv_is_larger(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.start(limit_mb=0)
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        time.sleep(0.3)
        self.assertFalse(self.kept().exists())
        self.assertEqual(self.json("/api/cache")["mv"]["files"], 0)

    def test_the_least_recently_played_go_first(self) -> None:
        folder = self.library.cache_dir / "mv"
        folder.mkdir(parents=True)
        for age, name in enumerate(("newest", "middle", "oldest")):
            path = folder / f"{name}.mp4"
            path.write_bytes(b"x" * 400_000)
            os.utime(path, (time.time() - age * 100, time.time() - age * 100))
        self.assertEqual(tv.trim_files(tv.Handler.videos.kept_files(), 900_000, keep=folder / "oldest.mp4"), 1)
        self.assertEqual(sorted(path.name for path in folder.iterdir()), ["newest.mp4", "oldest.mp4"])

    def test_the_limit_is_set_and_the_cache_emptied_from_this_computer(self) -> None:
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        self.wait_for_the_file()
        copy = self.library.cache_dir / "abc-0123456789abcdef-h264.mp4"
        copy.write_bytes(b"y" * 1000)
        self.assertEqual(self.json("/api/cache")["copies"]["bytes"], 1000)
        self.assertEqual(self.json("/api/cache", {"limitMb": 300})["mv"]["limitMb"], 300)
        self.assertEqual(json.loads(self.settings.read_text())["mvCacheMb"], 300)
        after = self.json("/api/cache/clear", {"what": "all"})
        self.assertEqual((after["mv"]["files"], after["copies"]["files"]), (0, 0))
        self.assertFalse(self.kept().exists())
        # The song's MV is looked up again when it is next wanted.
        self.assertEqual(self.json(f"/api/songs/{YOUTUBE}/mv?wait=5")["status"], "ready")
        self.assertEqual(self.lookups, 2)
        # Changing the search sources keeps the limit in the settings file.
        self.json("/api/sources", {"sources": ["youtube"]})
        self.assertEqual(json.loads(self.settings.read_text()), {"mvCacheMb": 300, "sources": ["youtube"]})


if __name__ == "__main__":
    unittest.main()
