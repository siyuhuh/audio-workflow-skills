"""Tests for the check of whether an MV shows its own lyrics. Run: python3 -m unittest test_mv_text.py"""
import json
import tempfile
import time
import unittest
from pathlib import Path

import vocalflow_tv_server as server

LYRICS = ["让我爱上了你", "你是否也能感受", "分不清眼泪和雨滴", "掩饰不住的委屈", "天边的云彩", "带走我的思念"] * 2


def frames(lines, mark=None):
    """Fourteen pictures; the n-th shows lines[n] (if any) near the bottom and `mark` in a corner."""
    pictures = []
    for index in range(server.TEXT_FRAMES):
        found = [{"text": mark, "y": 0.05}] if mark else []
        if index < len(lines) and lines[index]:
            found.append({"text": lines[index], "y": 0.88})
        pictures.append(found)
    return pictures


class JudgeTest(unittest.TestCase):
    def test_the_songs_own_lines_count_even_with_wrong_words(self) -> None:
        seen = ["让我爱上了你", "", "你是否也能感爱", "", "分不清眼泪和雨", "掩饰不住委屈"]
        result = server.judge_mv_text(frames(seen), LYRICS)
        self.assertTrue(result["captions"], result)
        self.assertEqual(result["hits"], 4)

    def test_a_mark_that_never_changes_is_not_lyrics(self) -> None:
        result = server.judge_mv_text(frames([], mark="陶喆 你好吗首重"), LYRICS)
        self.assertFalse(result["captions"], result)
        # Not even when it happens to contain words of the song.
        self.assertFalse(server.judge_mv_text(frames([], mark="天边的云彩 MV"), LYRICS)["captions"])

    def test_changing_lines_count_when_the_songs_lyrics_are_poor(self) -> None:
        other = ["为何流浪心碎海洋", "看见雾看见云", "他走了带不走天堂", "你可以把爱留下", "幸福不在远方",
                 "生命总不会只充满悲伤", "风干后会留下彩虹泪光", "总会有个地方等爱飞"]
        result = server.judge_mv_text(frames(other, mark="QQ音乐"), ["完全不同的识别结果"])
        self.assertTrue(result["captions"], result)

    def test_a_few_lines_are_not_enough(self) -> None:
        self.assertFalse(server.judge_mv_text(frames(["让我爱上了你", "", "", "花花街世界"]), LYRICS)["captions"])

    def test_too_few_pictures_tell_nothing(self) -> None:
        self.assertIsNone(server.judge_mv_text(frames(LYRICS)[:5], LYRICS)["captions"])

    def test_latin_words(self) -> None:
        english = ["Lydia, where did you go", "the rain falls on my face", "I can see the rainbow now",
                   "nobody knows the way", "hold on to the light", "and we fly away"]
        seen = ["LYDIA WHERE DID YOU GO", "the rain falls on my", "", "nobody knows the way", "", "hold on to the light"]
        self.assertTrue(server.judge_mv_text(frames(seen), english)["captions"])


class Videos:
    """Stands in for OnlineVideos: no MV on the platform, nothing saved."""

    def offers(self, media_id):
        return False

    def kept(self, media_id):
        return None


class CheckTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = Path(folder.name)
        self.reads = []

        def read(source, headers, duration):
            self.reads.append(source)
            return frames(LYRICS)

        self.check = server.MvText(self.cache, Videos(), read=read)
        self.check.plain = lambda lines: lines  # no Swift tool in a test
        self.song = {"id": "aaaaaaaaaaa", "video": self.cache / "clip.mp4", "duration": 200.0,
                     "lyrics": {"lines": [{"text": text} for text in LYRICS]}}

    def test_an_answer_is_found_once_and_kept(self) -> None:
        self.assertEqual(self.check.status(self.song, wait=5.0), {"captions": True, "checking": False})
        self.assertEqual(self.reads, [str(self.cache / "clip.mp4")])
        self.check.want(self.song)
        self.assertEqual(len(self.reads), 1)
        kept = json.loads((self.cache / "mv-text.json").read_text(encoding="utf-8"))
        self.assertTrue(kept["aaaaaaaaaaa"]["captions"])
        # A new server reads the answer back without looking at the MV again.
        again = server.MvText(self.cache, Videos(), read=lambda *args: self.fail("read again"))
        self.assertTrue(again.captions("aaaaaaaaaaa"))

    def test_a_song_without_an_mv_or_lyrics_is_not_checked(self) -> None:
        self.check.want(dict(self.song, video=None))
        self.check.want(dict(self.song, lyrics=None))
        time.sleep(0.1)
        self.assertEqual(self.reads, [])
        self.assertIsNone(self.check.captions("aaaaaaaaaaa"))

    def test_an_mv_that_cannot_be_read_is_tried_again_later(self) -> None:
        check = server.MvText(self.cache, Videos(), read=lambda *args: None)
        self.assertEqual(check.status(self.song, wait=5.0), {"captions": None, "checking": False})
        self.assertGreater(check.tried["aaaaaaaaaaa"], time.time() + 60)


if __name__ == "__main__":
    unittest.main()
