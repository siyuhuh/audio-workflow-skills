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


if __name__ == "__main__":
    unittest.main()
