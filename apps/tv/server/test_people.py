"""Tests for what each name has asked for (People in vocalflow_tv_server.py). Run: python3 -m unittest test_people.py"""
import tempfile
import unittest
from pathlib import Path

import vocalflow_tv_server as server
from test_room import make_room


class PeopleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.room = make_room(self.root, ["aaaaaaaaaaa", "bbbbbbbbbbb"])

    def songs_of(self, name: str) -> list[dict]:
        return self.room.people.of(name, self.room.library.current())["songs"]

    def test_each_name_keeps_its_own_songs_newest_first(self) -> None:
        self.room.request({"songId": "aaaaaaaaaaa", "requestedBy": "小满"})
        self.room.request({"songId": "bbbbbbbbbbb", "requestedBy": "阿杰"})
        self.room.remove(self.room.queue[0]["id"], started=True)
        self.room.request({"songId": "aaaaaaaaaaa", "requestedBy": " 小满 "})
        self.room.request({"input": "https://www.bilibili.com/video/BV1xx411c7mD", "title": "新歌", "requestedBy": "小满"})
        mine = self.songs_of("小满")
        self.assertEqual([song["title"] for song in mine], ["新歌", "Song aaaaaaaaaaa"])
        self.assertEqual(mine[1]["count"], 2)
        self.assertIsNone(mine[0]["songId"])
        self.assertEqual([song["songId"] for song in self.songs_of("阿杰")], ["bbbbbbbbbbb"])
        self.assertEqual([person["name"] for person in self.room.people.names()], ["小满", "阿杰"])

    def test_a_request_without_a_name_is_not_kept(self) -> None:
        self.room.request({"songId": "aaaaaaaaaaa", "requestedBy": ""})
        self.assertEqual(self.room.people.names(), [])

    def test_a_link_finds_its_song_once_it_is_made(self) -> None:
        self.room.request({"input": "https://www.youtube.com/watch?v=ccccccccccc", "title": "还没做", "requestedBy": "小满"})
        (self.root / "Made [ccccccccccc].wav").write_bytes(b"RIFF")
        self.room.library.scan()
        song = self.songs_of("小满")[0]
        self.assertEqual(song["songId"], "ccccccccccc")
        self.assertEqual(song["title"], "Made")

    def test_the_lists_outlive_a_restart_and_can_be_forgotten(self) -> None:
        kept = self.root / "state" / "settings.json"
        room = server.Room(self.room.library, 8770, prepare=False, settings=kept)
        room.request({"songId": "aaaaaaaaaaa", "requestedBy": "小满"})
        room.request({"songId": "bbbbbbbbbbb", "requestedBy": "小满"})
        again = server.Room(self.room.library, 8770, prepare=False, settings=kept)
        library = self.room.library.current()
        self.assertEqual(len(again.people.of("小满", library)["songs"]), 2)
        again.people.forget("小满", "aaaaaaaaaaa")
        self.assertEqual([song["key"] for song in again.people.of("小满", library)["songs"]], ["bbbbbbbbbbb"])
        again.people.forget("小满", "")
        self.assertEqual(again.people.names(), [])


if __name__ == "__main__":
    unittest.main()
