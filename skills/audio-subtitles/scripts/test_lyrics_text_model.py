"""Offline tests for laying a second recogniser's text over Whisper's word times (no MLX needed)."""
from __future__ import annotations

import unittest

import lyrics_text_model as text_model

SONG = "我踩着梦的阶梯，走进了一座迷雾森林。谁的心事被天使窃听，泛起涟漪。时间它帮我设计，下一秒谁是神秘嘉宾？"
OTHER = "爱一个人不需要慷慨，若只想要被爱，最后没有了对白。必须有你我的情真，不求七分的平等，总有幸福又心疼。"


def heard(text: str, start: float = 10.0, step: float = 0.4, drop: set[int] = frozenset()) -> list[tuple[float, float, str]]:
    """Whisper's words: one Chinese character each, sung one after another; some misheard (dropped)."""
    words = [char for char in text if "一" <= char <= "鿿"]
    return [(start + i * step, start + i * step + step * 0.8, char) for i, char in enumerate(words) if i not in drop]


class LinesTest(unittest.TestCase):
    def test_a_sound_said_over_and_over_is_kept_three_times(self):
        looped = "I don't even know. " + "Oh, " * 200 + "You flow like a feather. Running, running, running."
        self.assertEqual(text_model.lines_of(looped),
                         ["I don't even know", "Oh", "Oh", "Oh", "You flow like a feather", "Running", "running", "running"])

    def test_lines_follow_the_punctuation(self):
        self.assertEqual(text_model.lines_of("Free as a bird. It's the next best thing, to be free!"),
                         ["Free as a bird", "It's the next best thing", "to be free"])
        self.assertEqual(text_model.lines_of(SONG)[:3], ["我踩着梦的阶梯", "走进了一座迷雾森林", "谁的心事被天使窃听"])

    def test_a_long_line_is_cut_near_its_middle(self):
        long_line = " ".join(["word"] * 20)
        lines = text_model.lines_of(long_line)
        self.assertEqual([len(line.split()) for line in lines], [10, 10])
        lines = text_model.lines_of("一" * 30)
        self.assertEqual([len(line) for line in lines], [15, 15])

    def test_the_model_is_named_by_its_repository(self):
        folder = "/x/hf-cache/hub/models--mlx-community--Qwen3-ASR-1.7B-8bit/snapshots/a8379a2e"
        self.assertEqual(text_model.model_name(folder), "mlx-community/Qwen3-ASR-1.7B-8bit")
        self.assertEqual(text_model.model_name("mlx-community/Qwen3-ASR-0.6B-8bit"), "mlx-community/Qwen3-ASR-0.6B-8bit")


class ReadOverTest(unittest.TestCase):
    def test_the_lines_land_where_whisper_heard_them(self):
        # Whisper misheard every fifth character; the text model has them all.
        observed = heard(SONG, drop={i for i in range(60) if i % 5 == 4})
        placed, info = text_model.read_over(observed, SONG, lambda text: text, None)
        self.assertEqual([text for _, _, text in placed][:2], ["我踩着梦的阶梯", "走进了一座迷雾森林"])
        self.assertAlmostEqual(placed[0][0], 10.0, delta=0.5)
        self.assertAlmostEqual(placed[1][0], 10.0 + 6 * 0.4, delta=0.5)
        self.assertGreaterEqual(info["heard_found"], 0.9)

    def test_text_of_another_song_is_not_used(self):
        self.assertIsNone(text_model.read_over(heard(SONG), OTHER, lambda text: text, None))

    def test_nothing_heard_keeps_whisper(self):
        self.assertIsNone(text_model.read_over([], SONG, lambda text: text, None))
        self.assertIsNone(text_model.read_over(heard(SONG), "", lambda text: text, None))


if __name__ == "__main__":
    unittest.main()
