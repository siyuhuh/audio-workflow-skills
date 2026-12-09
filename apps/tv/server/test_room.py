"""Tests for the song queue of vocalflow_tv_server.py. Run: python3 -m unittest test_room.py"""
import tempfile
import threading
import time
import unittest
from pathlib import Path

import vocalflow_tv_server as server


def make_room(root: Path, songs: list[str]) -> server.Room:
    for song_id in songs:
        (root / f"Song {song_id} [{song_id}].wav").write_bytes(b"RIFF")
    library = server.Library(root, root / ".cache")
    library.scan()
    # prepare=False: nothing here talks to VocalFlow Studio.
    return server.Room(library, 8770, prepare=False, host="192.0.2.1")


class RoomTest(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.room = make_room(Path(self.folder.name), ["aaaaaaaaaaa", "bbbbbbbbbbb"])

    def titles(self) -> list[str]:
        return [item["title"] for item in self.room.status()["queue"]]

    def test_a_library_song_is_ready_at_once(self) -> None:
        state = self.room.request({"songId": "aaaaaaaaaaa", "requestedBy": "  Ann  "})
        item = state["queue"][0]
        self.assertEqual((item["status"], item["songId"], item["requestedBy"]), ("complete", "aaaaaaaaaaa", "Ann"))
        self.assertEqual(state["remoteUrl"], "http://192.0.2.1:8770/")

    def test_a_link_to_a_library_song_needs_no_work(self) -> None:
        state = self.room.request({"input": "https://www.youtube.com/watch?v=bbbbbbbbbbb"})
        self.assertEqual(state["queue"][0]["songId"], "bbbbbbbbbbb")

    def test_a_new_link_waits_to_be_made(self) -> None:
        state = self.room.request({"input": "https://example.com/watch?v=ccccccccccc", "title": "New"})
        self.assertEqual((state["queue"][0]["status"], state["queue"][0]["songId"]), ("queued", None))

    def test_a_song_that_waits_is_not_added_twice(self) -> None:
        self.room.request({"songId": "aaaaaaaaaaa"})
        with self.assertRaises(server.RoomError):
            self.room.request({"songId": "aaaaaaaaaaa"})
        with self.assertRaises(server.RoomError):
            self.room.request({"input": "https://youtu.be/aaaaaaaaaaa"})
        self.room.request({"input": "https://example.com/watch?v=ccccccccccc", "title": "New"})
        with self.assertRaises(server.RoomError):
            self.room.request({"input": "https://www.youtube.com/watch?v=ccccccccccc&t=10", "title": "Same"})
        self.assertEqual(len(self.room.status()["queue"]), 2)
        # Once the TV has started it, it can be asked for again.
        first = self.room.status()["queue"][0]["id"]
        self.room.remove(first, started=True)
        self.room.request({"songId": "aaaaaaaaaaa"})
        self.assertEqual(len(self.room.status()["queue"]), 2)

    def test_search_asks_studio_for_the_page_and_marks_library_songs(self) -> None:
        asked = []

        def studio(path, body=None, timeout=4.0):
            asked.append((path, body))
            return [
                {"videoId": "aaaaaaaaaaa", "title": "Have", "url": "https://youtu.be/aaaaaaaaaaa", "platform": "youtube"},
                {"videoId": "BV1xx411c7mD", "title": "New", "url": "https://www.bilibili.com/video/BV1xx411c7mD", "platform": "bilibili"},
                {"title": "no link"},
            ]

        self.room.call = studio
        rows = self.room.search("song", 2)
        self.assertEqual(asked, [("/api/media-search", {"query": "song", "page": 2})])
        self.assertEqual([(row["songId"], row["platform"]) for row in rows], [("aaaaaaaaaaa", "youtube"), (None, "bilibili")])

    def test_search_with_an_older_studio_asks_both_platforms(self) -> None:
        asked = []

        def studio(path, body=None, timeout=4.0):
            asked.append(path)
            if path == "/api/media-search":
                raise server.urllib.error.HTTPError(path, 404, "Not found", None, None)
            return [{"videoId": "x", "title": "Song", "url": path, "durationSec": 200}]

        self.room.call = studio
        self.assertEqual(len(self.room.search("song")), 2)
        self.assertEqual(self.room.search("song", 2), [])
        self.assertEqual(sorted(set(asked)), ["/api/bilibili-search", "/api/media-search", "/api/youtube-search"])

    def test_a_cover_is_asked_for_once_and_kept(self) -> None:
        asked = []

        def studio(media_id: str) -> bytes:
            asked.append(media_id)
            return b"\xff\xd8picture" if media_id == "aaaaaaaaaaa" else b""

        self.room.studio_cover = studio
        self.assertEqual(self.room.cover("aaaaaaaaaaa"), b"\xff\xd8picture")
        self.assertEqual(self.room.cover("aaaaaaaaaaa"), b"\xff\xd8picture")
        # A song Studio has no picture for is not asked about again right away.
        self.assertIsNone(self.room.cover("bbbbbbbbbbb"))
        self.assertIsNone(self.room.cover("bbbbbbbbbbb"))
        self.assertEqual(asked, ["aaaaaaaaaaa", "bbbbbbbbbbb"])
        # An id is never part of a path it could climb out of.
        self.assertIsNone(self.room.cover("../../etc"))
        self.assertEqual(server.picture_type(b"\x89PNG\r\n\x1a\n...."), "image/png")

    def test_an_artist_list_is_an_extra(self) -> None:
        self.room.call = lambda path, body=None, timeout=4.0: {"artist": "A", "songs": ["one", "two"]}
        self.assertEqual(self.room.artist("A"), {"artist": "A", "songs": ["one", "two"]})
        self.room.call = lambda path, body=None, timeout=4.0: None
        self.assertIsNone(self.room.artist("A"))

        def gone(path, body=None, timeout=4.0):
            raise OSError("Studio is not running")

        self.room.call = gone
        self.assertIsNone(self.room.artist("A"))

    def test_only_links_and_known_songs_are_taken(self) -> None:
        for body in ({"input": "/etc/passwd"}, {"input": "file:///etc/passwd"}, {"songId": "nope"}, {}):
            with self.assertRaises(server.RoomError):
                self.room.request(body)
        self.assertEqual(self.room.status()["queue"], [])

    def test_top_remove_and_started(self) -> None:
        self.room.request({"songId": "aaaaaaaaaaa"})
        second = self.room.request({"songId": "bbbbbbbbbbb", "requestedBy": "Bo"})["queue"][1]["id"]
        self.room.top(second)
        self.assertEqual(self.titles(), ["Song bbbbbbbbbbb", "Song aaaaaaaaaaa"])
        self.room.remove(second, started=True)
        self.assertEqual(self.titles(), ["Song aaaaaaaaaaa"])
        # The TV's report of that song carries the name of who asked for it.
        self.room.tv_state({"songId": "bbbbbbbbbbb", "title": "B", "playing": True, "canSwap": True})
        now = self.room.status()["nowPlaying"]
        self.assertEqual((now["requestedBy"], now["playing"], now["role"]), ("Bo", True, "backing"))
        self.room.tv_state({})
        self.assertIsNone(self.room.status()["nowPlaying"])

    def test_the_key_and_the_intro_reach_the_phones(self) -> None:
        self.room.tv_state({"songId": "aaaaaaaaaaa", "key": -2, "intro": True})
        now = self.room.status()["nowPlaying"]
        self.assertEqual((now["key"], now["intro"]), (-2, True))
        self.room.tv_state({"songId": "aaaaaaaaaaa", "key": "high", "intro": "yes"})
        now = self.room.status()["nowPlaying"]
        self.assertEqual((now["key"], now["intro"]), (0, False))
        for action in ("keyup", "keydown", "keyreset", "intro"):
            self.assertIn(action, server.ACTIONS)

    def test_retry_puts_a_failed_request_back(self) -> None:
        item_id = self.room.request({"input": "https://example.com/x"})["queue"][0]["id"]
        self.room.find(item_id).update(status="failed", error="no")
        self.assertEqual(self.room.retry(item_id)["queue"][0]["status"], "queued")

    def test_a_waiting_phone_hears_of_a_change(self) -> None:
        version = self.room.status()["version"]
        threading.Timer(0.2, lambda: self.room.request({"songId": "aaaaaaaaaaa"})).start()
        started = time.time()
        state = self.room.wait(version, 5)
        self.assertLess(time.time() - started, 3)
        self.assertEqual(len(state["queue"]), 1)

    def test_the_tv_gets_each_button_once_and_none_from_before_it_listened(self) -> None:
        self.room.control("role")
        first = self.room.tv_poll(0, -1, 5)
        self.assertEqual(first["commands"], [])
        self.assertTrue(first["room"]["tv"])
        threading.Timer(0.2, lambda: self.room.control("next")).start()
        second = self.room.tv_poll(first["room"]["version"], first["seq"], 5)
        self.assertEqual(second["commands"], ["next"])
        third = self.room.tv_poll(second["room"]["version"], second["seq"], 0)
        self.assertEqual(third["commands"], [])
        with self.assertRaises(server.RoomError):
            self.room.control("shutdown")

    def test_media_ids(self) -> None:
        found = server.media_ids(["/x/Title [abc_DEF-123].wav", "https://youtu.be/ZZZZZZZZZZZ",
                                  "https://www.bilibili.com/video/BV1L1qzYKEJm/"])
        self.assertEqual(found, ["abc_DEF-123", "ZZZZZZZZZZZ", "BV1L1qzYKEJm"])


    def test_moving_and_shuffling_keep_every_request(self) -> None:
        links = [f"https://example.com/watch?v={letter * 11}" for letter in "xyz"]
        ids = [self.room.request({"input": link, "title": link})["queue"][-1]["id"] for link in links]
        order = lambda: [item["id"] for item in self.room.status()["queue"]]
        self.room.move(ids[2], -1)
        self.assertEqual(order(), [ids[0], ids[2], ids[1]])
        self.room.move(ids[0], 1)
        self.assertEqual(order(), [ids[2], ids[0], ids[1]])
        self.room.move(ids[2], -1)  # already first
        self.room.move(ids[1], 1)   # already last
        self.room.move(ids[1], 5)   # not a step
        self.assertEqual(order(), [ids[2], ids[0], ids[1]])
        self.room.shuffle()
        self.assertEqual(sorted(order()), sorted(ids))

class SearchOrder(unittest.TestCase):
    def test_songs_first_and_nothing_over_ten_minutes(self):
        youtube = [
            {"url": "y1", "title": "一首歌 演唱会全场", "durationSec": 7200},
            {"url": "y2", "title": "一首歌 Reaction", "durationSec": 300},
            {"url": "y3", "title": "一首歌 Official MV", "durationSec": 245},
            {"url": "y4", "title": "一首歌 片段", "durationLabel": "0:40"},
        ]
        bilibili = [
            {"url": "b1", "title": "一首歌 现场", "durationLabel": "4:30"},
            {"url": "b2", "title": "一首歌 一小时循环", "durationLabel": "1:00:00"},
            {"url": "b3", "title": "一首歌", "durationLabel": ""},
            {"url": "y3", "title": "again", "durationSec": 245},
        ]
        order = [row["url"] for row in server.rank_search([youtube, bilibili])]
        self.assertEqual(order, ["b1", "y3", "y2", "y4", "b3"])

    def test_long_results_are_shown_when_there_is_nothing_else(self):
        rows = [{"url": "a", "title": "演唱会", "durationSec": 5400}]
        self.assertEqual(server.rank_search([rows, []]), rows)


if __name__ == "__main__":
    unittest.main()
