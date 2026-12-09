"""Tests for the online MV: python3 -m unittest test_online_mv.py"""
import json
import tempfile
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


if __name__ == "__main__":
    unittest.main()
