"""Offline tests for sung-language detection and mixed-language word joining."""
from __future__ import annotations

import importlib.util
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

import generate_subtitles as pipeline


def probabilities(**values: float) -> list[tuple[str, float]]:
    return sorted(values.items(), key=lambda item: item[1], reverse=True)


def word(text: str, start: float, end: float, probability: float = 0.9) -> SimpleNamespace:
    return SimpleNamespace(word=text, start=start, end=end, probability=probability)


class TitleHintTests(unittest.TestCase):
    def test_script_of_the_title(self):
        cases = {
            "圣诞结 陈奕迅 (歌词版) [AlOPEe2Q-q4]": "zh",
            "【4K修復】 陶喆 《二十二》 華語R&B神級現場 （Soul Power） [xFtScbZwRHk]": "zh",
            "周杰倫・告白氣球": "zh",
            "残酷な天使のテーゼ": "ja",
            "아이유 좋은 날": "ko",
            "Twenty-Two [2G_Pnakzdc0]": None,
            "": None,
        }
        for title, expected in cases.items():
            with self.subTest(title=title):
                self.assertEqual(pipeline.title_language_hint(title), expected)


class ChooseLanguageTests(unittest.TestCase):
    def test_title_overrides_an_unsure_unrelated_language(self):
        windows = [probabilities(cy=0.6, la=0.17, en=0.13), probabilities(cy=0.55, zh=0.2, en=0.1)]
        language, _, detail = pipeline.choose_song_language(windows, "zh")
        self.assertEqual(language, "zh")
        self.assertEqual(detail["chosen_by"], "title")

    def test_clear_audio_beats_the_title(self):
        windows = [probabilities(en=0.96, zh=0.02)] * 3
        language, probability, detail = pipeline.choose_song_language(windows, "zh")
        self.assertEqual(language, "en")
        self.assertAlmostEqual(probability, 0.96)
        self.assertEqual(detail["chosen_by"], "audio")

    def test_kanji_title_does_not_override_japanese(self):
        windows = [probabilities(ja=0.55, zh=0.35)]
        self.assertEqual(pipeline.choose_song_language(windows, "zh")[0], "ja")

    def test_windows_are_averaged_without_a_hint(self):
        windows = [probabilities(zh=0.9, en=0.1), probabilities(cy=0.7, zh=0.3), probabilities(zh=0.95, en=0.05)]
        language, probability, detail = pipeline.choose_song_language(windows, None)
        self.assertEqual(language, "zh")
        self.assertAlmostEqual(probability, (0.9 + 0.3 + 0.95) / 3)
        self.assertEqual(detail["windows"], 3)
        self.assertEqual(detail["top"][0][0], "zh")


@unittest.skipUnless(importlib.util.find_spec("numpy"), "numpy is not installed")
class DetectLanguageTests(unittest.TestCase):
    def test_windows_spread_over_the_sung_parts(self):
        import numpy as np

        rate = pipeline.LANGUAGE_SAMPLE_RATE
        audio = np.zeros(400 * rate, dtype=np.float32)
        audio[60 * rate:260 * rate] = 1.0  # 200 s of singing after a 60 s intro

        def speech_chunks(samples, _options):
            return [{"start": 60 * rate, "end": 260 * rate}]

        def collect(samples, chunks):
            return [samples[chunk["start"]:chunk["end"]] for chunk in chunks], []

        vad = ModuleType("faster_whisper.vad")
        vad.VadOptions = lambda: None
        vad.get_speech_timestamps = speech_chunks
        vad.collect_chunks = collect
        seen = []

        def detect_language(audio):
            seen.append((len(audio), float(audio.min())))
            return "zh", 0.99, probabilities(zh=0.99, en=0.01)

        model = SimpleNamespace(model=SimpleNamespace(is_multilingual=True), detect_language=detect_language)
        package = sys.modules.get("faster_whisper") or ModuleType("faster_whisper")
        with patch.dict(sys.modules, {"faster_whisper": package, "faster_whisper.vad": vad}):
            language, _, detail = pipeline.detect_song_language(model, audio, "圣诞结")
        self.assertEqual(language, "zh")
        self.assertEqual(detail["windows"], pipeline.LANGUAGE_MAX_WINDOWS)
        # Every window is 30 s of singing; none falls in the intro.
        self.assertTrue(all(length == 30 * rate and minimum == 1.0 for length, minimum in seen))

    def test_english_only_models_skip_detection(self):
        model = SimpleNamespace(model=SimpleNamespace(is_multilingual=False))
        self.assertIsNone(pipeline.detect_song_language(model, [], "圣诞结"))


class WordJoiningTests(unittest.TestCase):
    def cue_texts(self, words):
        return [cue.text for cue in pipeline.cues_from_words(words, 40, 12, 1.0)]

    def test_token_pieces_in_chinese_mode_form_english_words(self):
        words = [word(" M", 0.0, 0.2), word("erry", 0.2, 0.5), word(" Merry", 0.5, 0.9),
                 word(" Christmas", 0.9, 1.4), word(" L", 1.4, 1.5, 0.6), word("on", 1.5, 1.6),
                 word("ely", 1.6, 1.9), word("想", 2.0, 2.2), word("祝", 2.2, 2.4)]
        cues = pipeline.cues_from_words(words, 40, 12, 1.0)
        self.assertEqual([cue.text for cue in cues], ["Merry Merry Christmas Lonely想祝"])
        lonely = cues[0].words[3]
        self.assertEqual((lonely.text, lonely.start, lonely.end, lonely.confidence), ("Lonely", 1.4, 1.9, 0.6))

    def test_spaced_words_and_chinese_are_unchanged(self):
        self.assertEqual(self.cue_texts([word(" Hello", 0, 0.4), word(" world.", 0.4, 0.9)]), ["Hello world."])
        self.assertEqual(self.cue_texts([word("我", 0, 0.2), word("住", 0.2, 0.4), word("的", 0.4, 0.6)]), ["我住的"])

    def test_contractions_join(self):
        self.assertEqual(self.cue_texts([word(" don", 0, 0.2), word("'t", 0.2, 0.3), word(" go", 0.3, 0.6)]),
                         ["don't go"])



class NotSungTests(unittest.TestCase):
    """Lines Whisper makes up over silence are left out; sung lines that look a little like them stay."""

    def segment(self, text: str, start: float = 0.0) -> SimpleNamespace:
        return SimpleNamespace(text=text, start=start, end=start + 2, words=None)

    def test_made_up_lines_are_left_out(self):
        made_up = [
            "字幕by索兰娅", "中文字幕志愿者李宗盛", "字幕志愿者 杨茜茜", "优优独播剧场—— YoYo Television Series Exclusive",
            "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目", "感谢观看", "Thank you for watching!", "作词：李宗盛 作曲：李宗盛",
        ]
        for text in made_up:
            self.assertTrue(pipeline.not_sung(text), text)

    def test_sung_lines_stay(self):
        sung = ["谢谢你的爱", "谢谢", "我们是对方特别的人", "Thank you for the music", "Exclusive love", "消失在这茫茫的天际", ""]
        for text in sung:
            self.assertFalse(pipeline.not_sung(text), text)

    def test_cues_are_made_without_them(self):
        args = SimpleNamespace(max_line_chars=24, max_line_words=8, line_gap=1.0)
        segments = [self.segment("消失在这茫茫的天际", 10.0), self.segment("字幕by索兰娅", 120.0)]
        self.assertEqual([cue.text for cue in pipeline.cues_from_segments(segments, args)], ["消失在这茫茫的天际"])


class WordTimingTests(unittest.TestCase):
    def test_catalogue_lines_are_timed_by_what_was_heard(self):
        heard = [(10.2, 10.6, "你"), (10.6, 11.0, "是"), (11.0, 11.8, "我"), (11.8, 12.3, "最")]
        cues, metadata = pipeline.with_word_times([pipeline.Cue(10.0, 16.0, "你是我最")], heard, {})
        self.assertEqual([(word.text, word.start) for word in cues[0].words],
                         [("你", 10.2), ("是", 10.6), ("我", 11.0), ("最", 11.8)])
        self.assertEqual(metadata["timing_precision"], "word")
        self.assertEqual(metadata["word_timing"], {"lines": 1, "of": 1})
        self.assertEqual(pipeline.render_lrc(cues),
                         "[00:10.00]<00:10.20>你<00:10.60>是<00:11.00>我<00:11.80>最<00:12.30>\n")

    def test_without_heard_words_nothing_changes(self):
        cues = [pipeline.Cue(1.0, 2.0, "一句")]
        self.assertEqual(pipeline.with_word_times(cues, None, {}), (cues, {}))
        self.assertEqual(pipeline.render_lrc(cues), "[00:01.00] 一句\n")

    def test_a_line_simplified_apart_from_its_words_is_cut_again(self):
        words = [pipeline.TimedWord("乾", 1.0, 1.5), pipeline.TimedWord("隆", 1.5, 2.0)]
        cue = pipeline.Cue(1.0, 3.0, "乾隆", words)
        self.assertEqual(pipeline.lrc_words(pipeline.Cue(1.0, 3.0, "干隆", words)), [(1.0, 1.5, "干"), (1.5, 2.0, "隆")])
        self.assertEqual(pipeline.lrc_words(cue), [(1.0, 1.5, "乾"), (1.5, 2.0, "隆")])
        self.assertIsNone(pipeline.lrc_words(pipeline.Cue(1.0, 3.0, "三个字", words)))


if __name__ == "__main__":
    unittest.main()
