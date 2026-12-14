"""Tests for the song queue of vocalflow_tv_server.py. Run: python3 -m unittest test_room.py"""
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import quote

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

    def test_a_pasted_link_shows_its_id_then_its_title(self) -> None:
        # What the address says, never the site's host or the whole link.
        for link, shown in [
            ("https://www.bilibili.com/video/BV1QfsN6eEBW/?trackid=web_peg", "BV1QfsN6eEBW"),
            ("https://m.bilibili.com/video/av170001", "av170001"),
            ("https://b23.tv/BV13E4m1d7g2", "BV13E4m1d7g2"),
            ("https://b23.tv/aBc1234", "b23.tv/aBc1234"),
            ("https://youtu.be/ccccccccccc?si=x", "YouTube ccccccccccc"),
            ("https://www.youtube.com/shorts/ccccccccccc", "YouTube ccccccccccc"),
            ("https://example.com/v/1/", "example.com/v/1"),
        ]:
            self.assertEqual(server.link_placeholder(link), shown, link)
        link = "https://www.bilibili.com/video/BV1QfsN6eEBW/?trackid=web_peg"
        for title in ["", link, "BV1QfsN6eEBW", "www.bilibili.com"]:
            self.assertTrue(server.title_is_placeholder(title, link), title)
        self.assertFalse(server.title_is_placeholder("大同广仲", link))
        # The request goes on the list under the id; a title given with it is kept.
        item = self.room.request({"input": link, "requestedBy": "小满"})["queue"][0]
        self.assertEqual(item["title"], "BV1QfsN6eEBW")
        given = self.room.request({"input": "https://youtu.be/ccccccccccc", "title": "Some song"})["queue"][1]
        self.assertEqual(given["title"], "Some song")
        # The platform's answer replaces the id, also on the person's list.
        self.room.find_title = lambda asked: "心情不好就听大同广仲" if asked == link else None
        version = self.room.version
        self.room.title_from_link(item["id"], link, "小满")
        self.assertEqual(self.titles(), ["心情不好就听大同广仲", "Some song"])
        self.assertGreater(self.room.version, version)
        self.assertEqual(self.room.people.of("小满", {})["songs"][0]["title"], "心情不好就听大同广仲")
        # Renamed meanwhile, or no answer: left alone.
        self.room.find_title = lambda asked: "Other"
        self.room.title_from_link(given["id"], "https://youtu.be/ccccccccccc")
        self.assertEqual(self.titles()[1], "Some song")
        self.room.find_title = lambda asked: None
        self.room.title_from_link("gone", link)

    def test_a_link_title_is_asked_of_the_platform(self) -> None:
        from unittest import mock
        asked = []

        class Answer:
            def __init__(self, body):
                self.body = body

            def read(self, *_):
                return self.body.encode("utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        def urlopen(request, timeout=None):
            asked.append(request.full_url)
            if "view?bvid=BV13E4m1d7g2" in request.full_url:
                return Answer('{"code": 0, "data": {"title": " 至少还有你\\n Hi-res "}}')
            if "view?aid=" in request.full_url:
                return Answer('{"code": -404, "message": "啥都木有"}')
            if "oembed" in request.full_url:
                return Answer('{"title": "Me at the zoo"}')
            raise OSError("offline")

        class Opener:
            def open(self, request, timeout=None):
                asked.append(request.full_url)
                raise server.urllib.error.HTTPError(request.full_url, 302, "Found",
                                                    {"Location": "https://www.bilibili.com/video/BV13E4m1d7g2?share=1"}, None)

        with mock.patch.object(server.urllib.request, "urlopen", urlopen), \
                mock.patch.object(server.urllib.request, "build_opener", lambda *_: Opener()):
            self.assertEqual(server.link_title("https://www.bilibili.com/video/BV13E4m1d7g2"), "至少还有你 Hi-res")
            self.assertEqual(server.link_title("https://b23.tv/aBc1234"), "至少还有你 Hi-res")
            self.assertEqual(asked[1:], ["https://b23.tv/aBc1234",
                                         "https://api.bilibili.com/x/web-interface/view?bvid=BV13E4m1d7g2"])
            self.assertIsNone(server.link_title("https://www.bilibili.com/video/av1"))
            self.assertEqual(server.link_title("https://youtu.be/jNQXAC9IVRw"), "Me at the zoo")
            self.assertIn("url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw", asked[-1])
            self.assertIsNone(server.link_title("https://example.com/v/1"))
        with mock.patch.object(server.urllib.request, "urlopen", mock.Mock(side_effect=OSError("offline"))):
            self.assertIsNone(server.link_title("https://www.bilibili.com/video/BV13E4m1d7g2"))

    def test_kept_requests_from_links_get_their_titles(self) -> None:
        kept = Path(self.folder.name) / "settings" / "room.json"
        room = server.Room(self.room.library, 8770, prepare=False, settings=kept)
        room.request({"input": "https://www.bilibili.com/video/BV1QfsN6eEBW", "title": "www.bilibili.com"})
        again = server.Room(room.library, 8770, prepare=False, settings=kept)
        again.find_title = lambda link: "大同广仲"
        again.retitle_kept()
        for _ in range(100):
            if again.queue[0]["title"] != "BV1QfsN6eEBW":
                break
            time.sleep(0.02)
        with again.changed:  # the title is set and written in one hold of the lock
            self.assertEqual(again.queue[0]["title"], "大同广仲")
        # And it is written down, so the next run has it.
        self.assertEqual(server.Room(room.library, 8770, prepare=False, settings=kept).queue[0]["title"], "大同广仲")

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
        self.room.set_sources(["youtube", "bilibili"])
        rows = self.room.search("song", 2)
        self.assertEqual(asked, [("/api/media-search", {"query": "song", "page": 2, "sources": ["bilibili", "youtube"]})])
        self.assertEqual([(row["songId"], row["platform"]) for row in rows], [("aaaaaaaaaaa", "youtube"), (None, "bilibili")])
        # With Bilibili alone, what an older Studio adds from YouTube is left out.
        self.room.set_sources(["bilibili"])
        self.assertEqual([row["platform"] for row in self.room.search("song", 2)], ["bilibili"])

    def test_a_room_starts_with_bilibili_alone_and_keeps_the_choice(self) -> None:
        asked = []

        def studio(path, body=None, timeout=4.0):
            asked.append(path)
            return [{"videoId": "BV1xx411c7mD", "title": "Song", "url": "https://www.bilibili.com/video/BV1xx411c7mD",
                     "durationSec": 200}]

        self.room.call = studio
        self.assertEqual(self.room.status()["sources"], ["bilibili"])
        self.assertEqual([row["platform"] for row in self.room.search("song")], ["bilibili"])
        self.assertEqual(asked, ["/api/bilibili-search"])
        with self.assertRaises(server.RoomError):
            self.room.set_sources([])
        with self.assertRaises(server.RoomError):
            self.room.set_sources(["somewhere"])
        # Kept in a file, the choice is there for the next run.
        kept = Path(self.folder.name) / "settings" / "room.json"
        self.room.settings = kept
        self.assertEqual(self.room.set_sources(["youtube", "bilibili"])["sources"], ["bilibili", "youtube"])
        again = server.Room(self.room.library, 8770, prepare=False, settings=kept)
        self.assertEqual(again.sources, ["bilibili", "youtube"])

    def test_search_with_an_older_studio_asks_both_platforms(self) -> None:
        asked = []

        def studio(path, body=None, timeout=4.0):
            asked.append(path)
            if path == "/api/media-search":
                raise server.urllib.error.HTTPError(path, 404, "Not found", None, None)
            return [{"videoId": "x", "title": "Song", "url": path, "durationSec": 200}]

        self.room.call = studio
        self.room.set_sources(["youtube", "bilibili"])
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

    def test_volumes_and_settings_go_to_the_phones_and_steps_come_back(self) -> None:
        room = self.room
        room.tv_state({"songId": "a1", "title": "x", "controls": [
            {"id": "song", "label": "伴奏音量", "value": "原始", "group": "音量"},
            {"id": "Bad Name", "label": "x", "value": "y", "group": "z"},
            "nonsense",
        ]})
        self.assertEqual(
            room.snapshot()["nowPlaying"]["controls"],
            [{"id": "song", "label": "伴奏音量", "value": "原始", "group": "音量"}],
        )
        seq = room.tv_poll(0, -1, 0)["seq"]
        room.control("set:song:1")
        room.control("set:song:-1")
        self.assertEqual(room.tv_poll(0, seq, 0)["commands"], ["set:song:1", "set:song:-1"])
        for bad in ("set:song:5", "set:song", "set::1", "set:SONG:1", "set:song:1:extra"):
            with self.assertRaises(server.RoomError):
                room.control(bad)

    def test_how_long_a_new_song_takes_is_told(self) -> None:
        room = self.room
        self.assertEqual(room.status()["makeSeconds"], server.MAKE_SECONDS)
        room.make_times = [40.0, 200.0, 80.2]
        self.assertEqual(room.status()["makeSeconds"], 80)
        item_id = room.request({"input": "https://example.com/x"})["queue"][0]["id"]
        self.assertIsNone(room.status()["queue"][0]["runningFor"])
        room.find(item_id).update(status="running", startedAt=server.time.time() - 30)
        self.assertIn(room.status()["queue"][0]["runningFor"], (30, 31))

    def test_the_requests_outlive_a_restart(self) -> None:
        kept = Path(self.folder.name) / "settings" / "room.json"
        room = server.Room(self.room.library, 8770, prepare=False, settings=kept)
        room.request({"songId": "aaaaaaaaaaa", "requestedBy": "小满"})
        making = room.request({"input": "https://example.com/new", "title": "新歌"})["queue"][1]["id"]
        failed = room.request({"input": "https://example.com/bad"})["queue"][2]["id"]
        gone = room.request({"songId": "bbbbbbbbbbb"})["queue"][3]["id"]
        with room.changed:
            room.find(making).update(status="running", jobId="job", startedAt=1.0)
            room.find(failed).update(status="failed", error="没处理成功")
            room.bump()
        # The Mac restarts; meanwhile one song has left the library.
        del room.library.songs["bbbbbbbbbbb"]
        again = server.Room(room.library, 8770, prepare=False, settings=kept)
        self.assertEqual(
            [(item["title"], item["status"], item["requestedBy"]) for item in again.queue],
            [("Song aaaaaaaaaaa", "complete", "小满"), ("新歌", "queued", ""), ("example.com/bad", "failed", "")],
        )
        self.assertNotIn(gone, [item["id"] for item in again.queue])
        self.assertEqual(again.queue[1]["input"], "https://example.com/new")
        self.assertIsNone(again.queue[1]["jobId"])
        # Taken off the list, it is off the disk as well.
        again.remove(again.queue[0]["id"])
        self.assertEqual(len(server.Room(room.library, 8770, prepare=False, settings=kept).queue), 2)
        # A file that is not a list of requests is an empty list.
        kept.with_name("queue.json").write_text("{nonsense", encoding="utf-8")
        self.assertEqual(server.Room(room.library, 8770, prepare=False, settings=kept).queue, [])

    def test_a_failure_is_said_in_words(self) -> None:
        youtube, bilibili = "https://www.youtube.com/watch?v=abcdefghijk", "https://www.bilibili.com/video/BV1xx411c7mD"
        self.assertIn("二十分钟", server.failure_text("rate_limited", bilibili))
        self.assertNotIn("B 站", server.failure_text("rate_limited", bilibili))
        self.assertIn("B 站", server.failure_text("rate_limited", youtube))
        self.assertIn("硬盘满了", server.failure_text("disk_full", youtube))
        self.assertNotIn("B 站", server.failure_text("disk_full", youtube))
        self.assertIn("缺东西", server.failure_text("model_missing", bilibili))
        self.assertIn("登录一次 YouTube", server.failure_text("auth_required", youtube))
        self.assertNotIn("YouTube", server.failure_text("auth_required", bilibili))
        # An older Studio gives no reason, and some failures have none it can name.
        self.assertIn("YouTube", server.failure_text(None, youtube))
        self.assertIn("YouTube", server.failure_text("unknown", youtube))
        self.assertIn("Studio 里看", server.failure_text(None, bilibili))

    def test_studio_is_opened_when_a_new_song_waits(self) -> None:
        opened = []
        room = self.room
        app = Path(self.folder.name) / "VocalFlow Studio.app"
        app.mkdir()
        old_apps, old_popen = server.STUDIO_APPS, server.subprocess.Popen
        server.STUDIO_APPS = (app,)
        server.subprocess.Popen = lambda command, **kw: opened.append(command)
        self.addCleanup(lambda: (setattr(server, "STUDIO_APPS", old_apps), setattr(server.subprocess, "Popen", old_popen)))
        room.wake_studio()                       # not asked to: tests and stand-ins open nothing
        self.assertEqual(opened, [])
        room.open_studio = True
        room.wake_studio()
        room.wake_studio()                       # once, then it is given time to come up
        self.assertEqual(opened, [["/usr/bin/open", "-g", str(app)]])
        self.assertTrue(room.status()["studioOpening"])
        room.studio_ok = True
        self.assertFalse(room.status()["studioOpening"])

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
        self.assertEqual(order, ["y3", "b1", "y2", "y4", "b3"])

    def test_other_versions_come_after_unless_asked_for(self):
        rows = [
            {"url": "live", "title": "陈奕迅《圣诞结》DUO演唱会 Live", "durationSec": 280},
            {"url": "cover", "title": "圣诞结（翻唱）", "durationSec": 270},
            {"url": "mv", "title": "陈奕迅 - 圣诞结 MV", "durationSec": 275},
            {"url": "dj", "title": "圣诞结 DJ版", "durationSec": 200},
            {"url": "plain", "title": "Olive 的圣诞结 Discover", "durationSec": 260},
            {"url": "talk", "title": "圣诞结 现场 乐评", "durationSec": 300},
        ]
        order = [row["url"] for row in server.rank_search([rows], "陈奕迅 圣诞结")]
        self.assertEqual(order, ["mv", "plain", "live", "cover", "dj", "talk"])
        # Someone who types 现场 wants the concert: it keeps its place, the others still go back.
        order = [row["url"] for row in server.rank_search([rows], "圣诞结 现场")]
        self.assertEqual(order, ["live", "mv", "plain", "cover", "dj", "talk"])
        self.assertEqual([server.song_version(row["title"]) for row in rows],
                         ["live", "cover", None, "remix", None, "live"])

    def test_a_picture_address_a_phone_can_load(self):
        wrapped = "http://127.0.0.1:5175/api/thumbnail?url=" + quote("//i0.hdslb.com/bfs/archive/a.jpg", safe="")
        self.assertEqual(server.search_picture({"thumbnailUrl": wrapped}),
                         "https://i0.hdslb.com/bfs/archive/a.jpg@320w_180h_1c.jpg")
        self.assertEqual(server.search_picture({"thumbnailUrl": "https://i.ytimg.com/vi/x/hq720.jpg"}),
                         "https://i.ytimg.com/vi/x/hq720.jpg")
        self.assertIsNone(server.search_picture({"thumbnailUrl": "http://192.168.1.1/admin.jpg"}))
        self.assertIsNone(server.search_picture({}))
        # A YouTube result without a picture gets the one YouTube keeps for the video; a Bilibili one gets none.
        self.assertEqual(server.search_picture({"videoId": "jFKXaWFw8FU", "platform": "youtube"}),
                         "https://i.ytimg.com/vi/jFKXaWFw8FU/mqdefault.jpg")
        self.assertIsNone(server.search_picture({"videoId": "BV1Zh411k72Q", "platform": "bilibili"}))

    def test_long_results_are_shown_when_there_is_nothing_else(self):
        rows = [{"url": "a", "title": "演唱会", "durationSec": 5400}]
        self.assertEqual(server.rank_search([rows, []]), rows)


class LrcWords(unittest.TestCase):
    def parse(self, text):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "song [abc12345678].lrc"
            path.write_text(text, encoding="utf-8")
            return server.parse_lrc_lyrics(path)

    def test_words_are_read_from_enhanced_lrc(self):
        found = self.parse("[00:01.00]<00:01.10>泣 <00:01.50><00:02.00>不<00:02.40>让<00:03.00>\n[00:05.00] 下一句\n")
        self.assertTrue(found["wordTimed"])
        first, second = found["lines"]
        self.assertEqual(first["text"], "泣 不让")
        self.assertEqual(first["words"], [
            {"start": 1.1, "end": 1.5, "text": "泣"},
            {"start": 2.0, "end": 2.4, "text": "不"},
            {"start": 2.4, "end": 3.0, "text": "让"},
        ])
        self.assertEqual((second["text"], "words" in second), ("下一句", False))

    def test_a_last_word_without_an_end_ends_with_the_line(self):
        found = self.parse("[00:01.00]<00:01.10>Merry <00:01.60>Christmas\n[00:04.00]x\n")
        self.assertEqual(found["lines"][0]["words"][-1], {"start": 1.6, "end": 4.0, "text": "Christmas"})

    def test_plain_lrc_has_no_words(self):
        found = self.parse("[00:01.00]一句\n[00:03.00]两句\n")
        self.assertFalse(found["wordTimed"])
        self.assertEqual([line["text"] for line in found["lines"]], ["一句", "两句"])


if __name__ == "__main__":
    unittest.main()
